import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { downloadAll, downloadFile } from './download';
import { resolveLibraries } from './libraries';
import { layout } from './paths';
import { currentEnv } from './platform';
import type { Library, Progress, VersionJson } from './types';

const META = 'https://meta.fabricmc.net/v2';

export const fabricProfileId = (mc: string, loader: string) => `fabric-loader-${loader}-${mc}`;

/** 가장 최신 안정(stable) Fabric Loader 버전 */
export async function fetchLatestFabricLoader(): Promise<string> {
  const res = await fetch(`${META}/versions/loader`);
  if (!res.ok) throw new Error(`Fabric 버전 목록을 불러오지 못했습니다 (HTTP ${res.status})`);
  const list = (await res.json()) as { version: string; stable: boolean }[];
  const pick = list.find((l) => l.stable) ?? list[0];
  if (!pick) throw new Error('사용 가능한 Fabric Loader가 없습니다.');
  return pick.version;
}

/** "group:artifact[:version][:classifier][@ext]" 에서 버전을 뺀 비교 키 */
function libKey(name: string): string {
  const [g, a, , c] = name.split('@')[0].split(':');
  return `${g}:${a}${c ? ':' + c : ''}`;
}

/** 로더 프로필(child)을 바닐라(parent) 위에 합친다. 같은 라이브러리는 child 버전이 우선. */
export function mergeVersions(parent: VersionJson, child: Partial<VersionJson> & { id: string }): VersionJson {
  const childLibs: Library[] = child.libraries ?? [];
  const childKeys = new Set(childLibs.map((l) => libKey(l.name)));
  const libraries = [...childLibs, ...parent.libraries.filter((l) => !childKeys.has(libKey(l.name)))];

  const merged: VersionJson = { ...parent, ...child, libraries, id: child.id, jar: parent.jar ?? parent.id };
  if (parent.arguments || child.arguments) {
    merged.arguments = {
      game: [...(parent.arguments?.game ?? []), ...(child.arguments?.game ?? [])],
      jvm: [...(parent.arguments?.jvm ?? []), ...(child.arguments?.jvm ?? [])],
    };
  }
  merged.minecraftArguments = child.minecraftArguments ?? parent.minecraftArguments;
  return merged;
}

/** Fabric 프로필을 받아(이미 있으면 재사용 → 오프라인 가능) 바닐라와 병합하고 필요한 라이브러리를 확보한다. */
export async function ensureFabric(
  root: string,
  vanilla: VersionJson,
  loaderVersion: string,
  onProgress?: (p: Progress) => void,
): Promise<VersionJson> {
  const L = layout(root);
  const fid = fabricProfileId(vanilla.id, loaderVersion);
  const path = join(L.versions, fid, `${fid}.json`);
  onProgress?.({ phase: 'Fabric 프로필 확인', done: 0, total: 1 });
  await downloadFile({
    url: `${META}/versions/loader/${encodeURIComponent(vanilla.id)}/${encodeURIComponent(loaderVersion)}/profile/json`,
    dest: path,
  });
  const child = JSON.parse(await readFile(path, 'utf8')) as Partial<VersionJson> & { id: string };
  const merged = mergeVersions(vanilla, child);

  const libs = resolveLibraries(merged.libraries, currentEnv());
  await downloadAll(
    libs.classpath.map((l) => ({ url: l.url, dest: join(L.libraries, l.path), sha1: l.sha1, size: l.size })),
    (done, total) => onProgress?.({ phase: 'Fabric 라이브러리', done, total }),
  );
  return merged;
}
