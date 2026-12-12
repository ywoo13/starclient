import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mergeVersions } from '../src/core/fabric';
import { createInstance } from '../src/core/instances';
import { layout } from '../src/core/paths';
import { isSafeFile, installMod, listMods, removeMod } from '../src/core/mods';
import { pickFile, pickVersion, planInstall, type ModVersion, type ModsDeps } from '../src/core/modrinth';
import type { VersionJson } from '../src/core/types';

const sha1 = (b: Buffer) => createHash('sha1').update(b).digest('hex');

const ver = (p: Partial<ModVersion> & { id: string; project_id: string }): ModVersion => ({
  version_number: '1.0.0', version_type: 'release', files: [], dependencies: [], ...p,
});
const file = (filename: string, url = `https://cdn.modrinth.com/data/x/${filename}`, primary = true) =>
  ({ url, filename, primary, size: 4, hashes: { sha1: 'aa' } });

function fakeDeps(table: Record<string, ModVersion[]>, byId: Record<string, ModVersion> = {}): ModsDeps {
  return {
    getVersions: async (pid) => table[pid] ?? [],
    getVersion: async (id) => { const v = byId[id]; if (!v) throw new Error('404'); return v; },
    getTitles: async (ids) => Object.fromEntries(ids.map((i) => [i, `T-${i}`])),
  };
}

test('pickVersion / pickFile', () => {
  const list = [ver({ id: 'a', project_id: 'p', version_type: 'beta' }), ver({ id: 'b', project_id: 'p' })];
  assert.equal(pickVersion(list)?.id, 'b', '정식 버전 우선');
  assert.equal(pickVersion([list[0]])?.id, 'a');
  assert.equal(pickVersion([]), undefined);
  const v = ver({ id: 'v', project_id: 'p', files: [file('a-sources.jar', undefined, false), file('a.jar'), file('a.zip')] });
  assert.equal(pickFile(v)?.filename, 'a.jar', 'primary 우선, jar만');
});

test('planInstall: 필수 의존성 재귀, 선택/중복/설치됨 처리', async () => {
  const deps = fakeDeps({
    mod: [ver({ id: 'v1', project_id: 'mod', files: [file('mod.jar')], dependencies: [
      { project_id: 'fabric-api', version_id: null, dependency_type: 'required' },
      { project_id: 'opt', version_id: null, dependency_type: 'optional' },
      { project_id: 'lib', version_id: null, dependency_type: 'required' },
    ] })],
    'fabric-api': [ver({ id: 'f1', project_id: 'fabric-api', files: [file('fabric-api.jar')] })],
    lib: [ver({ id: 'l1', project_id: 'lib', files: [file('lib.jar')], dependencies: [
      { project_id: 'fabric-api', version_id: null, dependency_type: 'required' }, // 중복
      { project_id: 'mod', version_id: null, dependency_type: 'required' },        // 순환
    ] })],
  });
  const plan = await planInstall('mod', '1.20.1', deps, new Set());
  assert.deepEqual(plan.map((p) => p.projectId), ['mod', 'fabric-api', 'lib']);
  assert.deepEqual(plan.map((p) => p.dependency), [false, true, true]);

  const plan2 = await planInstall('mod', '1.20.1', deps, new Set(['fabric-api', 'mod']));
  assert.deepEqual(plan2.map((p) => p.projectId), ['mod', 'lib'], '설치된 의존성은 건너뛰고 요청 대상은 갱신');
});

test('planInstall: version_id 지정 / 호환 버전 없음 오류', async () => {
  const pinned = ver({ id: 'pin', project_id: 'dep', files: [file('dep-pinned.jar')] });
  const deps = fakeDeps({
    m: [ver({ id: 'v', project_id: 'm', files: [file('m.jar')], dependencies: [{ project_id: 'dep', version_id: 'pin', dependency_type: 'required' }] })],
    none: [],
    m2: [ver({ id: 'v2', project_id: 'm2', files: [file('m2.jar')], dependencies: [{ project_id: 'gone', version_id: null, dependency_type: 'required' }] })],
  }, { pin: pinned });
  assert.equal((await planInstall('m', '1.20.1', deps, new Set()))[1].filename, 'dep-pinned.jar');
  await assert.rejects(planInstall('none', '1.20.1', deps, new Set()), /호환되는 버전이 없습니다/);
  await assert.rejects(planInstall('m2', '1.20.1', deps, new Set()), /필수 의존성\(gone\)/);
});

test('isSafeFile: 경로 이탈/비 jar/외부 주소 거부', () => {
  const ok = { filename: 'sodium-0.5.jar', url: 'https://cdn.modrinth.com/data/a/b.jar' };
  assert.equal(isSafeFile(ok), true);
  assert.equal(isSafeFile({ ...ok, filename: '../evil.jar' }), false);
  assert.equal(isSafeFile({ ...ok, filename: 'a\\b.jar' }), false);
  assert.equal(isSafeFile({ ...ok, filename: '.hidden.jar' }), false);
  assert.equal(isSafeFile({ ...ok, filename: 'run.exe' }), false);
  assert.equal(isSafeFile({ ...ok, url: 'https://evil.example/a.jar' }), false);
});

test('installMod / removeMod: 설치·기록·갱신·삭제 (로컬 서버)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sl-'));
  const inst = await createInstance(root, { name: 'm', mcVersion: '1.20.1', memoryMb: 2048, loader: 'fabric', loaderVersion: '0.15.11' });
  const bodies: Record<string, Buffer> = { '/mod.jar': Buffer.from('MODDATA'), '/api.jar': Buffer.from('APIDATA'), '/mod2.jar': Buffer.from('MOD-V2') };
  const srv = createServer((req, res) => { const b = bodies[req.url ?? '']; if (!b) { res.statusCode = 404; res.end(); } else res.end(b); }).listen(0);
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const f = (name: string, path: string) => ({ url: `${base}${path}`, filename: name, primary: true, size: bodies[path].length, hashes: { sha1: sha1(bodies[path]) } });

  try {
    const deps = fakeDeps({
      mod: [ver({ id: 'v1', project_id: 'mod', files: [f('mod-1.jar', '/mod.jar')], dependencies: [{ project_id: 'api', version_id: null, dependency_type: 'required' }] })],
      api: [ver({ id: 'a1', project_id: 'api', files: [f('api-1.jar', '/api.jar')] })],
    });
    const added = await installMod(root, inst, 'mod', { deps, urlPrefix: base });
    assert.deepEqual(added.map((a) => [a.projectId, a.dependency, a.title]), [['mod', false, 'T-mod'], ['api', true, 'T-api']]);
    const mods = join(layout(root).instances, inst.id, 'game', 'mods');
    assert.equal((await readFile(join(mods, 'mod-1.jar'))).toString(), 'MODDATA');
    assert.equal((await listMods(root, inst.id)).length, 2);

    // 갱신: 파일명이 바뀌면 옛 파일 삭제, 의존성은 재설치하지 않음
    deps.getVersions = async (pid) => pid === 'mod'
      ? [ver({ id: 'v2', project_id: 'mod', files: [f('mod-2.jar', '/mod2.jar')], dependencies: [{ project_id: 'api', version_id: null, dependency_type: 'required' }] })]
      : [];
    await installMod(root, inst, 'mod', { deps, urlPrefix: base });
    await assert.rejects(stat(join(mods, 'mod-1.jar')), '옛 파일 제거');
    assert.equal((await readFile(join(mods, 'mod-2.jar'))).toString(), 'MOD-V2');
    assert.equal((await listMods(root, inst.id)).length, 2);

    const rest = await removeMod(root, inst.id, 'mod');
    assert.deepEqual(rest.map((r) => r.projectId), ['api']);
    await assert.rejects(stat(join(mods, 'mod-2.jar')));

    // 비 Fabric 인스턴스 / 잘못된 ID
    const vanilla = await createInstance(root, { name: 'v', mcVersion: '1.20.1', memoryMb: 2048 });
    await assert.rejects(installMod(root, vanilla, 'mod', { deps }), /모드 로더/);
    await assert.rejects(installMod(root, inst, '../x', { deps }), /잘못된 모드 ID/);
  } finally { srv.close(); }
});

test('mergeVersions: Fabric 프로필 병합', () => {
  const parent = {
    id: '1.20.1', type: 'release', mainClass: 'net.minecraft.client.main.Main',
    assetIndex: { id: '5', url: '', sha1: '', size: 0 }, downloads: { client: { url: '', sha1: '', size: 0 } },
    javaVersion: { component: 'java-runtime-gamma', majorVersion: 17 },
    libraries: [{ name: 'org.ow2.asm:asm:9.3' }, { name: 'com.mojang:logging:1.1.1' }],
    arguments: { game: ['--username', '${auth_player_name}'], jvm: ['-cp', '${classpath}'] },
  } as VersionJson;
  const child = {
    id: 'fabric-loader-0.15.11-1.20.1', inheritsFrom: '1.20.1', mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient',
    libraries: [{ name: 'org.ow2.asm:asm:9.6', url: 'https://maven.fabricmc.net/' }, { name: 'net.fabricmc:fabric-loader:0.15.11', url: 'https://maven.fabricmc.net/' }],
    arguments: { game: [], jvm: ['-DFabricMcEmu= net.minecraft.client.main.Main '] },
  };
  const m = mergeVersions(parent, child);
  assert.equal(m.id, child.id);
  assert.equal(m.jar, '1.20.1', '클라이언트 jar는 바닐라 것');
  assert.equal(m.mainClass, child.mainClass);
  assert.equal(m.assetIndex.id, '5');
  assert.equal(m.javaVersion?.majorVersion, 17);
  assert.deepEqual(m.libraries.map((l) => l.name), ['org.ow2.asm:asm:9.6', 'net.fabricmc:fabric-loader:0.15.11', 'com.mojang:logging:1.1.1']);
  assert.deepEqual(m.arguments?.jvm, ['-cp', '${classpath}', '-DFabricMcEmu= net.minecraft.client.main.Main ']);
  assert.deepEqual(m.arguments?.game, ['--username', '${auth_player_name}']);
});
