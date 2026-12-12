import AdmZip from 'adm-zip';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { downloadFile } from './download';
import { layout } from './paths';
import { modrinthFor, pickVersion, planInstall, type ModsDeps, type PlanItem } from './modrinth';
import type { InstanceConfig, Loader, ModRecord, ModSource } from './types';
import { CURSEFORGE_CDN } from './curseforge';

const CDN_PREFIX = 'https://cdn.modrinth.com/';
const PROJECT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const modsDir = (root: string, id: string) => join(layout(root).instances, id, 'game', 'mods');
const recordsPath = (root: string, id: string) => join(layout(root).instances, id, 'mods.json');

/** API 응답을 믿지 않는다: 경로 이탈 파일명, jar 아닌 파일, 공식 CDN이 아닌 주소는 거부. */
export function isSafeFile(item: { filename: string; url: string }, urlPrefix: string | string[] = CDN_PREFIX): boolean {
  return /^[^/\\:*?"<>|]+\.jar$/i.test(item.filename) && !item.filename.startsWith('.') && [urlPrefix].flat().some((p) => item.url.startsWith(p));
}

export async function listMods(root: string, instanceId: string): Promise<ModRecord[]> {
  try {
    return JSON.parse(await readFile(recordsPath(root, instanceId), 'utf8')) as ModRecord[];
  } catch {
    return [];
  }
}

export const sourceOf = (r: ModRecord): ModSource => r.source ?? 'modrinth';

function readModId(path: string, loader: Loader): string | undefined {
  try {
    const zip = new AdmZip(path);
    if (loader === 'fabric') return (JSON.parse(zip.readAsText('fabric.mod.json')) as { id?: string }).id;
    const names = loader === 'neoforge' ? ['META-INF/neoforge.mods.toml', 'META-INF/mods.toml'] : ['META-INF/mods.toml'];
    const toml = names.map((n) => (zip.getEntry(n) ? zip.readAsText(n) : '')).find(Boolean) ?? '';
    return /^\s*\[\[mods\]\][^[]*?^\s*modId\s*=\s*["']([^"']+)["']/m.exec(toml)?.[1];
  } catch {
    return undefined; // 읽을 수 없으면 중복 검사를 건너뛴다
  }
}

async function saveRecords(root: string, instanceId: string, records: ModRecord[]): Promise<void> {
  await writeFile(recordsPath(root, instanceId), JSON.stringify(records, null, 2), 'utf8');
}

export async function installMod(
  root: string,
  instance: InstanceConfig,
  projectId: string,
  opts: { source?: ModSource; deps?: ModsDeps; urlPrefix?: string; onProgress?: (text: string) => void } = {},
): Promise<ModRecord[]> {
  const loader = instance.loader;
  if (!loader) throw new Error('모드 로더가 설치된 인스턴스에서만 모드를 설치할 수 있습니다.');
  if (!PROJECT_ID_RE.test(projectId)) throw new Error('잘못된 모드 ID');
  const source = opts.source ?? 'modrinth';
  if (source === 'curseforge' && !opts.deps) throw new Error('CurseForge API 설정이 없습니다.');
  const deps = opts.deps ?? modrinthFor(loader);
  const urlPrefix = opts.urlPrefix ?? (source === 'curseforge' ? CURSEFORGE_CDN : CDN_PREFIX);
  const same = (r: ModRecord, id: string) => sourceOf(r) === source && r.projectId === id;

  let records = await listMods(root, instance.id);
  opts.onProgress?.('호환 버전과 의존성 확인 중…');
  const plan = await planInstall(projectId, instance.mcVersion, deps, new Set(records.filter((r) => sourceOf(r) === source).map((r) => r.projectId)));

  const blocked = plan.find((p) => !p.url);
  if (blocked) throw new Error(`제작자가 외부 런처 다운로드를 허용하지 않은 모드입니다: ${blocked.filename}. CurseForge에서 직접 받거나 Modrinth에서 찾아보세요.`);

  const unsafe = plan.find((p) => !isSafeFile(p, urlPrefix));
  if (unsafe) throw new Error(`안전하지 않은 파일이라 설치를 중단했습니다: ${unsafe.filename}`);

  let titles: Record<string, string> = {};
  try { titles = await deps.getTitles(plan.map((p) => p.projectId)); } catch { /* 제목은 선택 정보 */ }

  const dir = modsDir(root, instance.id);
  await mkdir(dir, { recursive: true });

  const installed: ModRecord[] = [];
  for (const [i, item] of plan.entries()) {
    opts.onProgress?.(`다운로드 (${i + 1}/${plan.length}): ${item.filename}`);
    const dest = join(dir, item.filename);
    const previous = records.find((r) => same(r, item.projectId));
    const owner = records.find((r) => r.filename === item.filename && !same(r, item.projectId));
    if (owner) {
      if (item.dependency) continue; // 같은 파일이 이미 있으면 그것을 사용
      throw new Error(`이미 설치된 모드입니다: ${owner.title}`);
    }
    await downloadFile({ url: item.url, dest, sha1: item.sha1, size: item.size });

    const modId = readModId(dest, loader);
    const twin = modId && records.find((r) => !same(r, item.projectId)
      && (r.modId ?? readModId(join(dir, r.filename), loader)) === modId);
    if (twin) {
      await rm(dest, { force: true }); // 같은 모드가 두 개면 게임이 실행되지 않는다
      if (item.dependency) continue;
      throw new Error(`같은 모드가 이미 설치되어 있습니다: ${twin.title}`);
    }
    if (previous && previous.filename !== item.filename) {
      await rm(join(dir, previous.filename), { force: true }); // 갱신 시 옛 파일 제거
    }
    const record: ModRecord = { ...toRecord(item, titles[item.projectId]), source, modId };
    if (previous && !item.dependency) record.dependency = previous.dependency; // 이미 직접 설치한 모드는 그대로 유지
    records = [...records.filter((r) => !same(r, item.projectId)), record];
    installed.push(record);
    await saveRecords(root, instance.id, records); // 중간에 실패해도 설치된 것은 기록
  }
  return installed;
}

function toRecord(item: PlanItem, title?: string): ModRecord {
  return {
    projectId: item.projectId, versionId: item.versionId, title: title ?? item.filename,
    filename: item.filename, sha1: item.sha1, dependency: item.dependency,
    installedAt: new Date().toISOString(),
  };
}

export async function removeMod(root: string, instanceId: string, projectId: string, source: ModSource = 'modrinth'): Promise<ModRecord[]> {
  const records = await listMods(root, instanceId);
  const target = records.find((r) => r.projectId === projectId && sourceOf(r) === source);
  if (!target) return records;
  if (!/^[^/\\]+$/.test(target.filename)) throw new Error('잘못된 파일 이름');
  await rm(join(modsDir(root, instanceId), target.filename), { force: true });
  const rest = records.filter((r) => r !== target);
  await saveRecords(root, instanceId, rest);
  return rest;
}

/** 설치된 모드 중 새 버전이 있는 것을 갱신한다. 하나가 실패해도 나머지는 계속한다. */
export async function updateMods(
  root: string,
  instance: InstanceConfig,
  depsFor: (source: ModSource) => ModsDeps,
  opts: { urlPrefix?: string; onProgress?: (text: string) => void } = {},
): Promise<{ updated: string[]; failed: string[] }> {
  const updated: string[] = [];
  const failed: string[] = [];
  for (const rec of await listMods(root, instance.id)) {
    const source = sourceOf(rec);
    try {
      opts.onProgress?.(`업데이트 확인 중: ${rec.title}`);
      const deps = depsFor(source);
      const latest = pickVersion(await deps.getVersions(rec.projectId, instance.mcVersion));
      if (!latest || latest.id === rec.versionId) continue;
      await installMod(root, instance, rec.projectId, { ...opts, source, deps });
      updated.push(rec.title);
    } catch (e) {
      failed.push(`${rec.title} (${(e as Error).message})`);
    }
  }
  return { updated, failed };
}
