import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import AdmZip from 'adm-zip';
import { curseForge, toModVersion, type CfFile } from '../src/core/curseforge';
import { installMod, listMods, updateMods } from '../src/core/mods';
import type { ModsDeps } from '../src/core/modrinth';
import type { InstanceConfig } from '../src/core/types';

const cfFile = (over: Partial<CfFile> = {}): CfFile => ({
  id: 10, modId: 1, fileName: 'a.jar', displayName: 'a 1.0', releaseType: 1, fileDate: '2026-01-01',
  fileLength: 1, downloadUrl: null, hashes: [{ value: 'md5', algo: 2 }, { value: 'sha', algo: 1 }],
  dependencies: [{ modId: 2, relationType: 3 }, { modId: 3, relationType: 2 }], ...over,
});

test('toModVersion: sha1과 필수 의존성만 변환', () => {
  const v = toModVersion(cfFile());
  assert.equal(v.files[0].hashes.sha1, 'sha');
  assert.deepEqual(v.dependencies.map((d) => d.project_id), ['2']);
});

test('curseForge: API 키 헤더와 검색 조건', async () => {
  let seen = '';
  const fake = (async (url: string, init: RequestInit) => {
    seen = `${url} ${(init.headers as Record<string, string>)['x-api-key']}`;
    return new Response(JSON.stringify({ data: [], pagination: { totalCount: 0 } }));
  }) as typeof fetch;
  await curseForge('KEY', fake).search({ query: 'x', mcVersion: '1.21.1', offset: 0 });
  assert.match(seen, /gameId=432.*modLoaderType=4.*gameVersion=1\.21\.1.* KEY$/);
  await assert.rejects(curseForge('', fake).search({ query: '', mcVersion: '1.21.1', offset: 0 }), /API 키/);
});

test('installMod/updateMods: 배포 차단, 사이트 간 중복, 업데이트', async (t) => {
  const zip = new AdmZip();
  zip.addFile('fabric.mod.json', Buffer.from('{"id":"same"}'));
  const jar = zip.toBuffer();
  const server = createServer((_q, res) => res.end(jar));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const root = await mkdtemp(join(tmpdir(), 'star-'));
  t.after(async () => { server.close(); await rm(root, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const inst: InstanceConfig = { id: 'i', name: 'i', mcVersion: '1.21.1', memoryMb: 1024, loader: 'fabric', createdAt: '' };
  await mkdir(join(root, 'instances', 'i'), { recursive: true });

  const deps = (id: number, filename: string, url = base + filename): ModsDeps => ({
    getVersions: async () => [toModVersion(cfFile({ id, fileName: filename, downloadUrl: url, fileLength: jar.length, hashes: [], dependencies: [] }))],
    getVersion: async () => { throw new Error('unused'); },
    getTitles: async () => ({}),
  });
  const opts = { urlPrefix: base };
  await assert.rejects(installMod(root, inst, '1', { ...opts, source: 'curseforge', deps: deps(1, 'x.jar', '') }), /허용하지 않은/);
  await installMod(root, inst, '1', { ...opts, deps: deps(10, 'a.jar') });
  await assert.rejects(installMod(root, inst, '1', { ...opts, source: 'curseforge', deps: deps(10, 'b.jar') }), /이미 설치/);

  const r = await updateMods(root, inst, () => deps(11, 'a2.jar'), opts);
  assert.equal(r.updated.length, 1);
  assert.equal((await listMods(root, 'i'))[0].versionId, '11');
  assert.deepEqual(await readdir(join(root, 'instances', 'i', 'game', 'mods')), ['a2.jar']);
});
