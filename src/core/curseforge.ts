// CurseForge Core API v1 클라이언트. 설치 계획은 modrinth.ts의 planInstall을 함께 쓰도록 같은 모양(ModsDeps)으로 변환한다.
import type { Loader } from './types';
import type { ModHit, ModsDeps, ModVersion } from './modrinth';

const API = 'https://api.curseforge.com/v1';
const MINECRAFT = '432';
const MODS_CLASS = '6';
const LOADER_TYPE: Record<Loader, string> = { forge: '1', fabric: '4', neoforge: '6' };
const REQUIRED_DEPENDENCY = 3;

export const CURSEFORGE_CDN = ['https://edge.forgecdn.net/', 'https://mediafilez.forgecdn.net/'];

interface CfMod {
  id: number; slug: string; name: string; summary: string; downloadCount: number;
  logo?: { thumbnailUrl?: string } | null; authors: { name: string }[];
}
export interface CfFile {
  id: number; modId: number; fileName: string; displayName: string; releaseType: number; fileDate: string;
  fileLength: number; downloadUrl: string | null;
  hashes: { value: string; algo: number }[];
  dependencies: { modId: number; relationType: number }[];
}

export function toModVersion(f: CfFile): ModVersion {
  return {
    id: String(f.id),
    project_id: String(f.modId),
    version_number: f.displayName,
    version_type: f.releaseType === 1 ? 'release' : f.releaseType === 2 ? 'beta' : 'alpha',
    files: [{
      url: f.downloadUrl ?? '', filename: f.fileName, primary: true, size: f.fileLength,
      hashes: { sha1: f.hashes.find((h) => h.algo === 1)?.value },
    }],
    dependencies: f.dependencies
      .filter((d) => d.relationType === REQUIRED_DEPENDENCY)
      .map((d) => ({ project_id: String(d.modId), version_id: null, dependency_type: 'required' as const })),
  };
}

export function curseForge(apiKey: string, fetcher: typeof fetch = fetch, loader: Loader = 'fabric') {
  const loaderType = LOADER_TYPE[loader];
  async function call<T>(path: string, body?: unknown): Promise<T> {
    if (!apiKey) throw new Error('CurseForge API 키가 필요합니다. 모드 탭에서 입력하세요.');
    const res = await fetcher(API + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-api-key': apiKey, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401 || res.status === 403) throw new Error('CurseForge API 키가 올바르지 않거나 권한이 없습니다.');
    if (res.status === 429) throw new Error('CurseForge 요청 한도를 초과했습니다. 잠시 후 다시 시도하세요.');
    if (!res.ok) throw new Error(`CurseForge 오류 (HTTP ${res.status})`);
    return (await res.json()) as T;
  }

  const deps: ModsDeps = {
    async getVersions(projectId, mcVersion) {
      const qs = new URLSearchParams({ gameVersion: mcVersion, modLoaderType: loaderType, pageSize: '50' });
      const r = await call<{ data: CfFile[] }>(`/mods/${encodeURIComponent(projectId)}/files?${qs}`);
      return [...r.data].sort((a, b) => b.fileDate.localeCompare(a.fileDate)).map(toModVersion);
    },
    getVersion: async () => { throw new Error('CurseForge 의존성은 버전을 지정하지 않습니다.'); },
    async getTitles(ids) {
      if (ids.length === 0) return {};
      const r = await call<{ data: CfMod[] }>('/mods', { modIds: ids.map(Number) });
      return Object.fromEntries(r.data.map((m) => [String(m.id), m.name]));
    },
  };

  async function search(o: { query: string; mcVersion: string; offset: number }): Promise<{ hits: ModHit[]; total: number }> {
    const qs = new URLSearchParams({
      gameId: MINECRAFT, classId: MODS_CLASS, modLoaderType: loaderType, gameVersion: o.mcVersion,
      searchFilter: o.query, sortField: '2', sortOrder: 'desc', index: String(o.offset), pageSize: '20',
    });
    const r = await call<{ data: CfMod[]; pagination: { totalCount: number } }>(`/mods/search?${qs}`);
    return {
      total: Math.min(r.pagination.totalCount, 10000), // API가 조회할 수 있는 최대 범위
      hits: r.data.map((m) => ({
        projectId: String(m.id), slug: m.slug, title: m.name, description: m.summary,
        iconUrl: m.logo?.thumbnailUrl ?? null, downloads: m.downloadCount, author: m.authors[0]?.name ?? '',
      })),
    };
  }

  return { deps, search };
}
