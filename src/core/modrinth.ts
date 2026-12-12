// Modrinth API v2 클라이언트 + 설치 계획(의존성 해석). 네트워크 부분은 ModsDeps로 주입 가능해 테스트할 수 있다.

import type { Loader } from './types';

const API = 'https://api.modrinth.com/v2';
// Modrinth는 앱을 식별할 수 있는 User-Agent를 요구한다. 배포 전에 실제 프로젝트 주소/연락처로 바꾸세요.
const USER_AGENT = 'StarLauncher/0.4.1 (Minecraft launcher; set-your-contact-here)';

export interface ModFile {
  url: string;
  filename: string;
  primary: boolean;
  size: number;
  hashes: { sha1?: string; sha512?: string };
}
export interface ModDependency {
  version_id: string | null;
  project_id: string | null;
  dependency_type: 'required' | 'optional' | 'incompatible' | 'embedded';
}
export interface ModVersion {
  id: string;
  project_id: string;
  name?: string;
  version_number: string;
  version_type: 'release' | 'beta' | 'alpha';
  files: ModFile[];
  dependencies: ModDependency[];
}
export interface ModHit {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  iconUrl: string | null;
  downloads: number;
  author: string;
}
export interface PlanItem {
  projectId: string;
  versionId: string;
  versionNumber: string;
  filename: string;
  url: string;
  sha1?: string;
  size: number;
  dependency: boolean;
}
export interface ModsDeps {
  getVersions(projectId: string, mcVersion: string): Promise<ModVersion[]>;
  getVersion(versionId: string): Promise<ModVersion>;
  getTitles(projectIds: string[]): Promise<Record<string, string>>;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(API + path, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
  if (res.status === 429) throw new Error('Modrinth 요청 한도를 초과했습니다. 잠시 후 다시 시도하세요.');
  if (res.status === 404) throw new Error('Modrinth에서 찾을 수 없습니다.');
  if (!res.ok) throw new Error(`Modrinth 오류 (HTTP ${res.status})`);
  return (await res.json()) as T;
}

export async function searchMods(o: {
  query: string; mcVersion: string; loader?: Loader; offset?: number; limit?: number;
}): Promise<{ hits: ModHit[]; total: number }> {
  const facets = JSON.stringify([['project_type:mod'], [`categories:${o.loader ?? 'fabric'}`], [`versions:${o.mcVersion}`]]);
  const qs = new URLSearchParams({
    query: o.query,
    facets,
    index: o.query.trim() ? 'relevance' : 'downloads',
    limit: String(Math.min(o.limit ?? 20, 50)),
    offset: String(o.offset ?? 0),
  });
  const r = await getJson<{
    total_hits: number;
    hits: { project_id: string; slug: string; title: string; description: string; icon_url: string | null; downloads: number; author: string }[];
  }>(`/search?${qs}`);
  return {
    total: r.total_hits,
    hits: r.hits.map((h) => ({
      projectId: h.project_id, slug: h.slug, title: h.title, description: h.description,
      iconUrl: h.icon_url, downloads: h.downloads, author: h.author,
    })),
  };
}

export const modrinthFor = (loader: Loader): ModsDeps => ({
  getVersions: (projectId, mcVersion) => {
    const qs = new URLSearchParams({
      loaders: JSON.stringify([loader]),
      game_versions: JSON.stringify([mcVersion]),
    });
    return getJson<ModVersion[]>(`/project/${encodeURIComponent(projectId)}/version?${qs}`);
  },
  getVersion: (versionId) => getJson<ModVersion>(`/version/${encodeURIComponent(versionId)}`),
  async getTitles(ids) {
    if (ids.length === 0) return {};
    const list = await getJson<{ id: string; title: string }[]>(`/projects?ids=${encodeURIComponent(JSON.stringify(ids))}`);
    return Object.fromEntries(list.map((p) => [p.id, p.title]));
  },
});

export const modrinthDeps = modrinthFor('fabric');

/** 목록은 최신순. 정식(release) > 베타 > 그 외 순으로 우선한다. */
export function pickVersion(list: ModVersion[]): ModVersion | undefined {
  return list.find((v) => v.version_type === 'release') ?? list.find((v) => v.version_type === 'beta') ?? list[0];
}

export function pickFile(v: ModVersion): ModFile | undefined {
  const jars = v.files.filter((f) => f.filename.toLowerCase().endsWith('.jar'));
  return jars.find((f) => f.primary) ?? jars[0];
}

/**
 * 설치 계획: 요청한 모드 + 필수 의존성(재귀). 이미 설치된 프로젝트는 건너뛴다(요청 대상은 갱신을 위해 항상 포함).
 */
export async function planInstall(
  projectId: string,
  mcVersion: string,
  deps: ModsDeps,
  installed: ReadonlySet<string>,
): Promise<PlanItem[]> {
  const plan: PlanItem[] = [];
  const seen = new Set(installed);
  seen.delete(projectId);
  const queue: { projectId: string; versionId?: string | null; dependency: boolean }[] = [
    { projectId, dependency: false },
  ];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (seen.has(cur.projectId)) continue;
    seen.add(cur.projectId);

    const version = cur.versionId
      ? await deps.getVersion(cur.versionId)
      : pickVersion(await deps.getVersions(cur.projectId, mcVersion));
    const file = version && pickFile(version);
    if (!version || !file) {
      throw new Error(cur.dependency
        ? `필수 의존성(${cur.projectId})의 Minecraft ${mcVersion}용 호환 버전을 찾지 못했습니다.`
        : `Minecraft ${mcVersion}과 현재 모드 로더에 호환되는 버전이 없습니다.`);
    }
    plan.push({
      projectId: cur.projectId, versionId: version.id, versionNumber: version.version_number,
      filename: file.filename, url: file.url, sha1: file.hashes.sha1, size: file.size, dependency: cur.dependency,
    });
    for (const d of version.dependencies) {
      if (d.dependency_type === 'required' && d.project_id) {
        queue.push({ projectId: d.project_id, versionId: d.version_id, dependency: true });
      }
    }
  }
  return plan;
}
