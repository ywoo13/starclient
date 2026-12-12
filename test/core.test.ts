import assert from 'node:assert/strict';
import test from 'node:test';
import { buildJavaArgs, expandArgs, substitute } from '../src/core/args';
import { offlineUuid, validateUsername } from '../src/core/auth';
import { mavenPath, resolveLibraries } from '../src/core/libraries';
import { parseJavaVersion, pickJava } from '../src/core/java';
import type { Env } from '../src/core/platform';
import { rulesAllow } from '../src/core/rules';
import type { Library, VersionJson } from '../src/core/types';

const win: Env = { os: 'windows', arch: 'x86_64', osVersion: '10.0.19045', features: {} };
const linux: Env = { os: 'linux', arch: 'x86_64', osVersion: '6.1.0', features: {} };
const mac: Env = { os: 'osx', arch: 'arm64', osVersion: '23.1.0', features: {} };

const art = (path: string) => ({ path, url: `https://libraries.minecraft.net/${path}`, sha1: 'x', size: 1 });

// 실제 버전 JSON의 "구조"를 본뜬 합성 데이터 (실제 Mojang 데이터가 아님)
const libs: Library[] = [
  { name: 'com.mojang:logging:1.1.1', downloads: { artifact: art('com/mojang/logging/1.1.1/logging-1.1.1.jar') } },
  { name: 'org.lwjgl:lwjgl:3.3.1:natives-windows',
    rules: [{ action: 'allow', os: { name: 'windows' } }],
    downloads: { artifact: art('org/lwjgl/lwjgl/3.3.1/lwjgl-3.3.1-natives-windows.jar') } },
  { name: 'org.lwjgl:lwjgl:3.3.1:natives-windows-x86',
    rules: [{ action: 'allow', os: { name: 'windows', arch: 'x86' } }],
    downloads: { artifact: art('org/lwjgl/lwjgl/3.3.1/lwjgl-3.3.1-natives-windows-x86.jar') } },
  { name: 'org.lwjgl:lwjgl:3.3.1:natives-linux',
    rules: [{ action: 'allow', os: { name: 'linux' } }],
    downloads: { artifact: art('org/lwjgl/lwjgl/3.3.1/lwjgl-3.3.1-natives-linux.jar') } },
  { name: 'org.lwjgl.lwjgl:lwjgl-platform:2.9.4',
    natives: { windows: 'natives-windows', linux: 'natives-linux' },
    extract: { exclude: ['META-INF/'] },
    downloads: {
      artifact: art('org/lwjgl/lwjgl/lwjgl-platform/2.9.4/lwjgl-platform-2.9.4.jar'),
      classifiers: {
        'natives-windows': art('org/lwjgl/lwjgl/lwjgl-platform/2.9.4/lwjgl-platform-2.9.4-natives-windows.jar'),
        'natives-linux': art('org/lwjgl/lwjgl/lwjgl-platform/2.9.4/lwjgl-platform-2.9.4-natives-linux.jar'),
      },
    } },
  { name: 'net.fabricmc:fabric-loader:0.15.11', url: 'https://maven.fabricmc.net/' },
];

test('rulesAllow: 규칙 없음 / os / arch / 마지막 일치 규칙', () => {
  assert.equal(rulesAllow(undefined, win), true);
  assert.equal(rulesAllow([{ action: 'allow', os: { name: 'osx' } }], win), false);
  assert.equal(rulesAllow([{ action: 'allow' }, { action: 'disallow', os: { name: 'osx' } }], mac), false);
  assert.equal(rulesAllow([{ action: 'allow' }, { action: 'disallow', os: { name: 'osx' } }], win), true);
  assert.equal(rulesAllow([{ action: 'allow', os: { name: 'windows', arch: 'x86' } }], win), false);
});

test('rulesAllow: features 는 기본 false', () => {
  const demo = [{ action: 'allow' as const, features: { is_demo_user: true } }];
  assert.equal(rulesAllow(demo, win), false);
  assert.equal(rulesAllow(demo, { ...win, features: { is_demo_user: true } }), true);
});

test('mavenPath', () => {
  assert.equal(mavenPath('net.fabricmc:fabric-loader:0.15.11'), 'net/fabricmc/fabric-loader/0.15.11/fabric-loader-0.15.11.jar');
  assert.equal(mavenPath('org.lwjgl:lwjgl:3.3.1:natives-linux'), 'org/lwjgl/lwjgl/3.3.1/lwjgl-3.3.1-natives-linux.jar');
  assert.equal(mavenPath('a.b:c:1.0@zip'), 'a/b/c/1.0/c-1.0.zip');
});

test('resolveLibraries: Windows x64', () => {
  const r = resolveLibraries(libs, win);
  const names = r.classpath.map((l) => l.path);
  assert.ok(names.some((p) => p.endsWith('lwjgl-3.3.1-natives-windows.jar')));
  assert.ok(!names.some((p) => p.includes('natives-windows-x86')), '32비트 네이티브는 제외');
  assert.ok(!names.some((p) => p.includes('natives-linux')));
  assert.ok(names.includes('net/fabricmc/fabric-loader/0.15.11/fabric-loader-0.15.11.jar'));
  assert.equal(r.classpath.find((l) => l.path.includes('fabric-loader'))?.url,
    'https://maven.fabricmc.net/net/fabricmc/fabric-loader/0.15.11/fabric-loader-0.15.11.jar');
  assert.equal(r.natives.length, 1);
  assert.deepEqual(r.natives[0].exclude, ['META-INF/']);
});

test('resolveLibraries: Linux 는 linux 네이티브만', () => {
  const r = resolveLibraries(libs, linux);
  assert.ok(r.classpath.some((l) => l.path.includes('natives-linux')));
  assert.ok(!r.classpath.some((l) => l.path.includes('natives-windows')));
  assert.ok(r.natives[0].path.endsWith('natives-linux.jar'));
});

const version: VersionJson = {
  id: '1.20.1', type: 'release', mainClass: 'net.minecraft.client.main.Main',
  assetIndex: { id: '5', url: 'u', sha1: 's', size: 1 },
  downloads: { client: { url: 'u', sha1: 's', size: 1 } },
  libraries: [],
  arguments: {
    game: [
      '--username', '${auth_player_name}', '--version', '${version_name}',
      { rules: [{ action: 'allow', features: { is_demo_user: true } }], value: '--demo' },
      { rules: [{ action: 'allow', features: { has_custom_resolution: true } }], value: ['--width', '${resolution_width}'] },
    ],
    jvm: [
      { rules: [{ action: 'allow', os: { name: 'osx' } }], value: ['-XstartOnFirstThread'] },
      { rules: [{ action: 'allow', os: { name: 'windows', version: '^10\\.' } }], value: '-Dos.name=Windows 10' },
      '-Djava.library.path=${natives_directory}', '-cp', '${classpath}',
    ],
  },
  logging: { client: { argument: '-Dlog4j.configurationFile=${path}', file: { id: 'client-1.12.xml', url: 'u', sha1: 's', size: 1 } } },
};

test('expandArgs: OS/feature 규칙 적용', () => {
  const jvmWin = expandArgs(version.arguments!.jvm, win);
  assert.ok(jvmWin.includes('-Dos.name=Windows 10'));
  assert.ok(!jvmWin.includes('-XstartOnFirstThread'));
  assert.ok(expandArgs(version.arguments!.jvm, mac).includes('-XstartOnFirstThread'));
  const game = expandArgs(version.arguments!.game, win);
  assert.ok(!game.includes('--demo') && !game.includes('--width'));
});

test('buildJavaArgs: 순서와 치환', () => {
  const args = buildJavaArgs({
    version, env: linux, memoryMb: 2048, loggingPath: '/a/log.xml',
    values: { auth_player_name: 'Steve', version_name: '1.20.1', natives_directory: '/n', classpath: '/c.jar' },
  });
  assert.equal(args[0], '-Xmx2048M');
  const mainIdx = args.indexOf('net.minecraft.client.main.Main');
  assert.ok(mainIdx > args.indexOf('-cp'), 'JVM 인자가 mainClass 앞');
  assert.deepEqual(args.slice(mainIdx + 1, mainIdx + 5), ['--username', 'Steve', '--version', '1.20.1']);
  assert.ok(args.includes('-Djava.library.path=/n'));
  assert.ok(args.includes('-Dlog4j.configurationFile=/a/log.xml'));
});

test('구형 minecraftArguments 형식', () => {
  const old: VersionJson = { ...version, arguments: undefined, logging: undefined,
    minecraftArguments: '--username ${auth_player_name} --gameDir ${game_directory}' };
  const args = buildJavaArgs({ version: old, env: linux, memoryMb: 1024,
    values: { auth_player_name: 'A_B', game_directory: '/g', natives_directory: '/n', classpath: '/c', launcher_name: 'x', launcher_version: '1' } });
  assert.ok(args.includes('-Djava.library.path=/n'));
  assert.deepEqual(args.slice(-4), ['--username', 'A_B', '--gameDir', '/g']);
});

test('substitute: 모르는 키는 그대로', () => {
  assert.equal(substitute('${a}-${b}', { a: '1' }), '1-${b}');
});

test('offlineUuid / validateUsername', () => {
  const u = offlineUuid('Notch');
  assert.match(u, /^[0-9a-f]{8}-[0-9a-f]{4}-3[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(u, offlineUuid('Notch'));
  assert.notEqual(u, offlineUuid('notch'));
  assert.equal(validateUsername('Steve_1'), true);
  assert.equal(validateUsername('ab'), false);
  assert.equal(validateUsername('한글닉네임'), false);
});

test('parseJavaVersion / pickJava', () => {
  assert.deepEqual(parseJavaVersion('openjdk version "17.0.9" 2023-10-17'), { major: 17, version: '17.0.9' });
  assert.deepEqual(parseJavaVersion('java version "1.8.0_361"'), { major: 8, version: '1.8.0_361' });
  assert.equal(parseJavaVersion('nothing'), null);
  const js = [{ path: 'a', major: 8, version: '8' }, { path: 'b', major: 21, version: '21' }, { path: 'c', major: 17, version: '17' }];
  assert.equal(pickJava(js, 17)?.path, 'c');
  assert.equal(pickJava(js, 18)?.path, 'b');
  assert.equal(pickJava(js, 25), undefined);
});
