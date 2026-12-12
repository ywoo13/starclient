import AdmZip from 'adm-zip';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { downloadAll, downloadFile } from '../src/core/download';
import { createInstance, deleteInstance, listInstances } from '../src/core/instances';
import { prepareLaunch } from '../src/core/launch';
import { layout } from '../src/core/paths';
import { offlineAccount } from '../src/core/auth';
import type { VersionJson } from '../src/core/types';

const sha1 = (b: Buffer) => createHash('sha1').update(b).digest('hex');

async function withServer(files: Record<string, Buffer>, fn: (base: string, hits: () => number) => Promise<void>) {
  let hits = 0;
  const srv = createServer((req, res) => {
    hits++;
    const f = files[req.url ?? ''];
    if (!f) { res.statusCode = 404; res.end(); return; }
    res.end(f);
  }).listen(0);
  try { await fn(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`, () => hits); }
  finally { srv.close(); }
}

test('download: 받기 / 재사용 / sha1 불일치 거부 / 404', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sl-'));
  const data = Buffer.from('hello launcher');
  await withServer({ '/a': data }, async (base, hits) => {
    const dest = join(dir, 'x', 'a.bin');
    await downloadFile({ url: `${base}/a`, dest, sha1: sha1(data), size: data.length });
    assert.equal((await readFile(dest)).toString(), 'hello launcher');
    const n = hits();
    await downloadFile({ url: `${base}/a`, dest, sha1: sha1(data), size: data.length });
    assert.equal(hits(), n, '이미 있으면 다시 받지 않음');

    await assert.rejects(downloadFile({ url: `${base}/a`, dest: join(dir, 'bad.bin'), sha1: 'deadbeef' }, 1), /SHA1/);
    await assert.rejects(stat(join(dir, 'bad.bin')), '검증 실패 파일이 남지 않음');
    await assert.rejects(downloadFile({ url: `${base}/nope`, dest: join(dir, 'n.bin') }, 1), /404/);

    let last = 0;
    await downloadAll(
      [1, 2, 3].map((i) => ({ url: `${base}/a`, dest: join(dir, `m${i}.bin`), sha1: sha1(data) })),
      (d) => { last = d; }, 2);
    assert.equal(last, 3);
  });
});

test('instances: 생성/목록/삭제', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sl-'));
  const a = await createInstance(root, { name: '내 서버', mcVersion: '1.20.1', memoryMb: 4096 });
  const b = await createInstance(root, { name: 'Test One', mcVersion: '1.21.1', memoryMb: 100 });
  assert.match(a.id, /^instance-[0-9a-f]{6}$/);
  assert.match(b.id, /^test-one-[0-9a-f]{6}$/);
  assert.equal(b.memoryMb, 512, '메모리 하한');
  assert.equal((await listInstances(root)).length, 2);
  await assert.rejects(deleteInstance(root, '../x'), /ID/);
  await deleteInstance(root, a.id);
  assert.equal((await listInstances(root)).length, 1);
});

test('prepareLaunch: 네이티브 압축 해제 + 클래스패스/인자 구성', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sl-'));
  const L = layout(root);
  const inst = await createInstance(root, { name: 'n', mcVersion: '1.20.1', memoryMb: 2048 });

  const zip = new AdmZip();
  zip.addFile('liblwjgl.so', Buffer.from('x'));
  zip.addFile('liblwjgl.dll', Buffer.from('x'));
  zip.addFile('META-INF/MANIFEST.MF', Buffer.from('x'));
  const nativePath = 'org/lwjgl/lwjgl-platform-natives.jar';
  const full = join(L.libraries, nativePath);
  const { mkdir } = await import('node:fs/promises');
  await mkdir(join(full, '..'), { recursive: true });
  zip.writeZip(full);

  const plat = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'osx' : 'linux';
  const version: VersionJson = {
    id: '1.20.1', type: 'release', mainClass: 'Main',
    assetIndex: { id: '5', url: '', sha1: '', size: 0 },
    downloads: { client: { url: '', sha1: '', size: 0 } },
    libraries: [{
      name: 'org.lwjgl:lwjgl-platform:2.9.4',
      natives: { [plat]: 'natives' }, extract: { exclude: ['META-INF/'] },
      downloads: { classifiers: { natives: { path: nativePath, url: '' } } },
    }, { name: 'a:b:1', downloads: { artifact: { path: 'a/b/1/b-1.jar', url: '' } } }],
    arguments: { game: ['--username', '${auth_player_name}', '--gameDir', '${game_directory}'],
      jvm: ['-Djava.library.path=${natives_directory}', '-cp', '${classpath}'] },
  };
  const cmd = await prepareLaunch({ root, instance: inst, version, account: offlineAccount('Steve'), javaPath: 'java' });

  const natives = (await readdir(join(L.instances, inst.id, 'natives'))).sort();
  assert.deepEqual(natives, ['liblwjgl.dll', 'liblwjgl.so']);
  assert.equal(cmd.command, 'java');
  const cpArg = cmd.args[cmd.args.indexOf('-cp') + 1];
  assert.ok(cpArg.includes(join(L.libraries, 'a/b/1/b-1.jar')));
  assert.ok(cpArg.endsWith(join(L.versions, '1.20.1', '1.20.1.jar')));
  assert.deepEqual(cmd.args.slice(-4), ['--username', 'Steve', '--gameDir', join(L.instances, inst.id, 'game')]);
  assert.equal(cmd.cwd, join(L.instances, inst.id, 'game'));
});
