import AdmZip from 'adm-zip';
import { copyFile, mkdir, readFile, rm } from 'node:fs/promises';
import { delimiter, dirname, join, resolve, sep } from 'node:path';
import { buildJavaArgs } from './args';
import { resolveLibraries } from './libraries';
import { layout } from './paths';
import { currentEnv } from './platform';
import type { Account, InstanceConfig, VersionJson } from './types';

export const LAUNCHER_NAME = 'StarLauncher';
export const LAUNCHER_VERSION = '0.4.1';

export interface LaunchCommand { command: string; args: string[]; cwd: string }

function extractNatives(zipPath: string, dir: string, exclude: string[] = []): void {
  const zip = new AdmZip(zipPath);
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    if (exclude.some((x) => entry.entryName.startsWith(x))) continue;
    zip.extractEntryTo(entry, dir, false, true);
  }
}

interface LegacyIndex {
  virtual?: boolean;
  map_to_resources?: boolean;
  objects: Record<string, { hash: string }>;
}

/** 1.7.2 이하는 해시 저장소가 아니라 원래 파일 이름의 에셋을 읽으므로 복사해 준다. */
async function prepareAssets(assets: string, indexId: string, gameDir: string): Promise<string> {
  let index: LegacyIndex;
  try {
    index = JSON.parse(await readFile(join(assets, 'indexes', `${indexId}.json`), 'utf8')) as LegacyIndex;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return assets;
    throw e;
  }
  if (!index.virtual && !index.map_to_resources) return assets;

  const target = resolve(index.map_to_resources ? join(gameDir, 'resources') : join(assets, 'virtual', indexId));
  for (const [name, { hash }] of Object.entries(index.objects)) {
    const dest = resolve(target, name);
    if (!dest.startsWith(target + sep)) throw new Error(`잘못된 에셋 경로: ${name}`);
    await mkdir(dirname(dest), { recursive: true });
    await copyFile(join(assets, 'objects', hash.slice(0, 2), hash), dest);
  }
  return target;
}

export async function prepareLaunch(o: {
  root: string;
  instance: InstanceConfig;
  version: VersionJson;
  account: Account;
  javaPath: string;
}): Promise<LaunchCommand> {
  const { version, instance, account } = o;
  const L = layout(o.root);
  const env = currentEnv();

  const instDir = join(L.instances, instance.id);
  const gameDir = join(instDir, 'game');
  const nativesDir = join(instDir, 'natives');
  await mkdir(gameDir, { recursive: true });
  await rm(nativesDir, { recursive: true, force: true });
  await mkdir(nativesDir, { recursive: true });

  const libs = resolveLibraries(version.libraries, env);
  for (const n of libs.natives) extractNatives(join(L.libraries, n.path), nativesDir, n.exclude);

  const jarId = version.jar ?? version.id;
  const classpath = [
    ...libs.classpath.map((l) => join(L.libraries, l.path)),
    join(L.versions, jarId, `${jarId}.jar`),
  ].join(delimiter);

  const logId = version.logging?.client?.file.id;
  const loggingPath = logId ? join(L.assets, 'log_configs', logId) : undefined;

  const gameAssets = await prepareAssets(L.assets, version.assetIndex.id, gameDir);

  const values: Record<string, string> = {
    auth_player_name: account.name,
    auth_uuid: account.uuid,
    auth_access_token: account.accessToken,
    auth_session: account.accessToken,
    user_type: account.userType,
    clientid: '',
    auth_xuid: '',
    user_properties: '{}',
    version_name: version.id,
    version_type: version.type,
    game_directory: gameDir,
    assets_root: L.assets,
    game_assets: gameAssets,
    assets_index_name: version.assetIndex.id,
    natives_directory: nativesDir,
    library_directory: L.libraries,
    classpath,
    classpath_separator: delimiter,
    launcher_name: LAUNCHER_NAME,
    launcher_version: LAUNCHER_VERSION,
  };

  const args = buildJavaArgs({ version, env, values, memoryMb: instance.memoryMb, loggingPath });
  return { command: o.javaPath, args, cwd: gameDir };
}
