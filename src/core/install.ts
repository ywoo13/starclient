import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { downloadAll, downloadFile, type DownloadTask } from './download';
import { resolveLibraries } from './libraries';
import { currentEnv } from './platform';
import { layout } from './paths';
import type { ManifestVersion, Progress, VersionJson } from './types';

const MANIFEST_URLS = [
  'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
  'https://launchermeta.mojang.com/mc/game/version_manifest_v2.json',
];
const RESOURCES_URL = 'https://resources.download.minecraft.net';

export async function fetchManifest(): Promise<ManifestVersion[]> {
  let lastErr: unknown;
  for (const url of MANIFEST_URLS) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`);
      const json = (await res.json()) as { versions: ManifestVersion[] };
      return json.versions;
    } catch (e) { lastErr = e; }
  }
  throw new Error(`버전 목록을 불러오지 못했습니다: ${(lastErr as Error)?.message ?? lastErr}`);
}

const versionJsonPath = (root: string, id: string) =>
  join(layout(root).versions, id, `${id}.json`);

/** 버전 JSON 확보: 로컬에 있으면 네트워크 없이 사용(오프라인 실행 가능), 없으면 매니페스트에서 받는다. */
async function loadVersionJson(root: string, mcVersion: string): Promise<VersionJson> {
  const path = versionJsonPath(root, mcVersion);
  try {
    return JSON.parse(await readFile(path, 'utf8')) as VersionJson;
  } catch { /* 없음 → 다운로드 */ }

  const entry = (await fetchManifest()).find((v) => v.id === mcVersion);
  if (!entry) throw new Error(`알 수 없는 마인크래프트 버전: ${mcVersion}`);
  await downloadFile({ url: entry.url, dest: path, sha1: entry.sha1 });
  return JSON.parse(await readFile(path, 'utf8')) as VersionJson;
}

interface AssetIndex { objects: Record<string, { hash: string; size: number }> }

/** 해당 버전 실행에 필요한 파일(클라이언트 jar, 라이브러리, 에셋, 로그 설정)을 모두 확보한다. */
export async function ensureInstalled(
  root: string,
  mcVersion: string,
  onProgress?: (p: Progress) => void,
): Promise<VersionJson> {
  const L = layout(root);
  onProgress?.({ phase: '버전 정보 확인', done: 0, total: 1 });
  const version = await loadVersionJson(root, mcVersion);
  const env = currentEnv();

  const core: DownloadTask[] = [];
  core.push({
    url: version.downloads.client.url,
    dest: join(L.versions, version.id, `${version.id}.jar`),
    sha1: version.downloads.client.sha1,
    size: version.downloads.client.size,
  });

  const libs = resolveLibraries(version.libraries, env);
  for (const l of [...libs.classpath, ...libs.natives]) {
    core.push({ url: l.url, dest: join(L.libraries, l.path), sha1: l.sha1, size: l.size });
  }

  const log = version.logging?.client?.file;
  if (log) {
    core.push({ url: log.url, dest: join(L.assets, 'log_configs', log.id), sha1: log.sha1, size: log.size });
  }

  const idx = version.assetIndex;
  const indexPath = join(L.assets, 'indexes', `${idx.id}.json`);
  core.push({ url: idx.url, dest: indexPath, sha1: idx.sha1, size: idx.size });

  await downloadAll(core, (done, total) => onProgress?.({ phase: '라이브러리 다운로드', done, total }));

  const index = JSON.parse(await readFile(indexPath, 'utf8')) as AssetIndex;
  const assets: DownloadTask[] = Object.values(index.objects).map((o) => ({
    url: `${RESOURCES_URL}/${o.hash.slice(0, 2)}/${o.hash}`,
    dest: join(L.assets, 'objects', o.hash.slice(0, 2), o.hash),
    sha1: o.hash,
    size: o.size,
  }));
  await downloadAll(assets, (done, total) => onProgress?.({ phase: '에셋 다운로드', done, total }), 16);

  return version;
}

export async function saveJson(path: string, data: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(data, null, 2), 'utf8');
}
