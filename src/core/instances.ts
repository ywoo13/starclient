import { randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { layout } from './paths';
import type { InstanceConfig, Loader } from './types';

const ID_RE = /^[a-z0-9-]+$/;

function slug(name: string): string {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s || 'instance';
}

export async function listInstances(root: string): Promise<InstanceConfig[]> {
  const dir = layout(root).instances;
  let names: string[] = [];
  try { names = await readdir(dir); } catch { return []; }
  const out: InstanceConfig[] = [];
  for (const n of names) {
    try {
      out.push(JSON.parse(await readFile(join(dir, n, 'instance.json'), 'utf8')) as InstanceConfig);
    } catch { /* instance.json이 없거나 깨진 폴더는 건너뜀 */ }
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function createInstance(
  root: string,
  opts: { name: string; mcVersion: string; memoryMb: number; loader?: Loader; loaderVersion?: string },
): Promise<InstanceConfig> {
  const name = opts.name.trim();
  if (!name) throw new Error('인스턴스 이름을 입력하세요.');
  const memoryMb = Math.max(512, Math.min(65536, Math.round(opts.memoryMb || 2048)));
  const inst: InstanceConfig = {
    id: `${slug(name)}-${randomBytes(3).toString('hex')}`,
    name, mcVersion: opts.mcVersion, memoryMb, createdAt: new Date().toISOString(),
  };
  if (opts.loader) { inst.loader = opts.loader; inst.loaderVersion = opts.loaderVersion; }
  const dir = join(layout(root).instances, inst.id);
  await mkdir(join(dir, 'game'), { recursive: true });
  await writeFile(join(dir, 'instance.json'), JSON.stringify(inst, null, 2), 'utf8');
  return inst;
}

export async function deleteInstance(root: string, id: string): Promise<void> {
  if (!ID_RE.test(id)) throw new Error('잘못된 인스턴스 ID');
  await rm(join(layout(root).instances, id), { recursive: true, force: true });
}

export async function updateInstance(
  root: string,
  id: string,
  patch: Partial<Pick<InstanceConfig, 'name' | 'memoryMb' | 'javaPath' | 'loader' | 'loaderVersion'>>,
): Promise<InstanceConfig> {
  if (!ID_RE.test(id)) throw new Error('잘못된 인스턴스 ID');
  const file = join(layout(root).instances, id, 'instance.json');
  const cur = JSON.parse(await readFile(file, 'utf8')) as InstanceConfig;
  const next = { ...cur, ...patch };
  await writeFile(file, JSON.stringify(next, null, 2), 'utf8');
  return next;
}
