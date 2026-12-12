import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pickJava } from '../src/core/java';
import { prepareLaunch } from '../src/core/launch';
import type { VersionJson } from '../src/core/types';

test('pickJava: Java 8 요구는 상위 버전으로 대체하지 않는다', () => {
  const j17 = { path: 'j', major: 17, version: '17' };
  assert.equal(pickJava([j17], 8), undefined);
  assert.equal(pickJava([j17], 16), j17);
});

test('prepareLaunch: 구버전 에셋을 원래 이름으로 복사', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'star-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets', 'indexes'), { recursive: true });
  await mkdir(join(root, 'assets', 'objects', 'ab'), { recursive: true });
  await writeFile(join(root, 'assets', 'objects', 'ab', 'abcd'), 'sound');
  await writeFile(join(root, 'assets', 'indexes', 'legacy.json'),
    JSON.stringify({ virtual: true, objects: { 'sound/a.ogg': { hash: 'abcd' } } }));
  const version = {
    id: '1.6.4', type: 'release', mainClass: 'Main', libraries: [],
    assetIndex: { id: 'legacy' }, minecraftArguments: '--assetsDir ${game_assets}',
  } as unknown as VersionJson;
  const cmd = await prepareLaunch({
    root, version, javaPath: 'java',
    instance: { id: 'a', name: 'a', mcVersion: '1.6.4', memoryMb: 1024, createdAt: '' },
    account: { name: 'abc', uuid: 'u', accessToken: '0', userType: 'legacy', offline: true },
  });
  const dir = cmd.args[cmd.args.indexOf('--assetsDir') + 1];
  assert.equal(await readFile(join(dir, 'sound', 'a.ogg'), 'utf8'), 'sound');
});
