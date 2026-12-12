import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import AdmZip from 'adm-zip';
import { ensureForgeLike, installerUrl, neoForgeMc, pickForgeVersion, pickNeoForgeVersion, type RunInstaller } from '../src/core/forge';
import { installMod } from '../src/core/mods';
import type { ModsDeps } from '../src/core/modrinth';
import type { VersionJson } from '../src/core/types';

test('Forge/NeoForge 버전 선택', () => {
  assert.equal(pickForgeVersion({ '1.20.1-latest': '47.4', '1.20.1-recommended': '47.2' }, '1.20.1'), '47.2');
  assert.equal(pickForgeVersion({ '26.1-latest': '62.0.9' }, '26.1'), undefined);
  assert.equal(pickForgeVersion({ '26.1-latest': '62.0.9' }, '26.1', true), '62.0.9');
  assert.equal(neoForgeMc('21.1.10'), '1.21.1');
  assert.equal(neoForgeMc('21.0.5'), '1.21');
  assert.equal(neoForgeMc('26.1.0.5'), '26.1');
  assert.equal(neoForgeMc('26.1.0.5-beta'), undefined);
  const all = ['21.0.5', '21.1.2', '21.1.10', '21.1.11-beta', '26.1.0.5-beta', '26.1.2.3'];
  assert.equal(pickNeoForgeVersion(all, '1.21.1'), '21.1.10');
  assert.equal(pickNeoForgeVersion(all, '1.21'), '21.0.5');
  assert.equal(pickNeoForgeVersion(all, '26.1'), undefined);
  assert.equal(pickNeoForgeVersion(all, '26.1', true), '26.1.0.5-beta');
  assert.equal(pickNeoForgeVersion(all, '1.20.1'), undefined);
  assert.match(installerUrl('forge', '1.20.1', '47.2'), /forge-1\.20\.1-47\.2-installer\.jar$/);
});

test('ensureForgeLike: 설치기 실행, 병합, 재실행 시 건너뜀', async (t) => {
  const zip = new AdmZip();
  zip.addFile('version.json', Buffer.from('{"id":"neoforge-21.1.1"}'));
  const jar = zip.toBuffer();
  const server = createServer((q, res) => res.end(q.url!.endsWith('.sha1') ? createHash('sha1').update(jar).digest('hex') : jar));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const root = await mkdtemp(join(tmpdir(), 'star-'));
  t.after(async () => { server.close(); await rm(root, { recursive: true, force: true }); });
  await mkdir(join(root, 'versions', '1.21.1'), { recursive: true });
  await writeFile(join(root, 'versions', '1.21.1', '1.21.1.jar'), 'vanilla');

  let runs = 0;
  const run: RunInstaller = async () => {
    runs++;
    const dir = join(root, 'versions', 'neoforge-21.1.1');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'neoforge-21.1.1.json'), JSON.stringify({ id: 'neoforge-21.1.1', mainClass: 'Neo', libraries: [] }));
  };
  const o = {
    root, loader: 'neoforge' as const, loaderVersion: '21.1.1', javaPath: 'java', run,
    installerSource: `http://127.0.0.1:${(server.address() as AddressInfo).port}/i.jar`,
    vanilla: { id: '1.21.1', mainClass: 'Main', libraries: [] } as unknown as VersionJson,
  };
  const v = await ensureForgeLike(o);
  await ensureForgeLike(o);
  assert.equal(runs, 1);
  assert.equal(v.mainClass, 'Neo');
  assert.equal(v.jar, 'neoforge-21.1.1');
  assert.equal(await readFile(join(root, 'versions', v.id, `${v.id}.jar`), 'utf8'), 'vanilla');
});

test('installMod: NeoForge 모드도 사이트 간 중복을 감지', async (t) => {
  const zip = new AdmZip();
  zip.addFile('META-INF/neoforge.mods.toml', Buffer.from('license="MIT"\n[[mods]]\nmodId="jei"\n[[dependencies.jei]]\nmodId="neoforge"\n'));
  const jar = zip.toBuffer();
  const server = createServer((_q, res) => res.end(jar));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const root = await mkdtemp(join(tmpdir(), 'star-'));
  t.after(async () => { server.close(); await rm(root, { recursive: true, force: true }); });
  await mkdir(join(root, 'instances', 'i'), { recursive: true });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const inst = { id: 'i', name: 'i', mcVersion: '1.21.1', memoryMb: 1024, loader: 'neoforge' as const, createdAt: '' };
  const deps = (filename: string): ModsDeps => ({
    getVersions: async () => [{
      id: filename, project_id: '1', version_number: '1', version_type: 'release', dependencies: [],
      files: [{ url: base + filename, filename, primary: true, size: jar.length, hashes: {} }],
    }],
    getVersion: async () => { throw new Error('unused'); },
    getTitles: async () => ({}),
  });
  const [first] = await installMod(root, inst, '1', { urlPrefix: base, deps: deps('a.jar') });
  assert.equal(first.modId, 'jei');
  await assert.rejects(installMod(root, inst, '1', { urlPrefix: base, source: 'curseforge', deps: deps('b.jar') }), /이미 설치/);
});
