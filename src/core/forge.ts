// Forge / NeoForge: 공식 설치기(installer jar)를 화면 없이 실행하고, 생성된 프로필을 바닐라와 병합한다.
import AdmZip from 'adm-zip';
import { spawn } from 'node:child_process';
import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { downloadAll, downloadFile } from './download';
import { mergeVersions } from './fabric';
import { resolveLibraries } from './libraries';
import { layout } from './paths';
import { currentEnv } from './platform';
import type { Progress, VersionJson } from './types';

export type ForgeLike = 'forge' | 'neoforge';

const FORGE_PROMOTIONS = 'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json';
const FORGE_MAVEN = 'https://maven.minecraftforge.net/net/minecraftforge/forge';
const NEO_MAVEN = 'https://maven.neoforged.net/releases/net/neoforged/neoforge';

async function getText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`);
  return res.text();
}

/** 기본은 recommended만. 없을 때 최신 빌드로 넘어가려면 allowBeta를 켜야 한다. */
export function pickForgeVersion(promos: Record<string, string>, mc: string, allowBeta = false): string | undefined {
  return promos[`${mc}-recommended`] ?? (allowBeta ? promos[`${mc}-latest`] : undefined);
}

/** NeoForge 버전 규칙: MC 1.21.1 → 21.1.x, MC 1.21 → 21.0.x, MC 26.1 → 26.1.0.x. 권장 = 베타가 아닌 최신 빌드 */
export function pickNeoForgeVersion(all: string[], mc: string, allowBeta = false): string | undefined {
  const p = mc.split('.');
  if (!p.every((x) => /^\d+$/.test(x))) return undefined; // 스냅샷 제외
  const prefix = p[0] === '1' ? `${p[1]}.${p[2] ?? 0}` : `${p[0]}.${p[1]}.${p[2] ?? 0}`;
  const re = new RegExp(`^${prefix.replace(/\./g, '\\.')}\\.(\\d+)(-beta)?$`);
  const found = all.flatMap((v) => { const m = re.exec(v); return m ? [{ v, n: Number(m[1]), beta: !!m[2] }] : []; })
    .filter((x) => allowBeta || !x.beta)
    .sort((a, b) => Number(a.beta) - Number(b.beta) || b.n - a.n);
  return found[0]?.v;
}

/** 정식 NeoForge 버전 번호 → Minecraft 버전 */
export function neoForgeMc(version: string): string | undefined {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?\.\d+$/.exec(version);
  if (!m) return undefined;
  const [, a, b, c] = m;
  if (c === undefined) return b === '0' ? `1.${a}` : `1.${a}.${b}`;
  return c === '0' ? `${a}.${b}` : `${a}.${b}.${c}`;
}

const newestFirst = (list: string[]) =>
  [...new Set(list)].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));

export async function fetchForgeLikeVersion(loader: ForgeLike, mc: string, allowBeta = false): Promise<string> {
  let version: string | undefined;
  let stable: string[]; // 권장 버전이 있는 Minecraft 버전 (안내용)
  if (loader === 'forge') {
    const { promos } = JSON.parse(await getText(FORGE_PROMOTIONS)) as { promos: Record<string, string> };
    version = pickForgeVersion(promos, mc, allowBeta);
    stable = Object.keys(promos).filter((k) => k.endsWith('-recommended')).map((k) => k.slice(0, -'-recommended'.length));
  } else {
    const all = [...(await getText(`${NEO_MAVEN}/maven-metadata.xml`)).matchAll(/<version>([^<]+)<\/version>/g)].map((m) => m[1]);
    version = pickNeoForgeVersion(all, mc, allowBeta);
    stable = all.flatMap((v) => neoForgeMc(v) ?? []);
  }
  if (version) return version;
  const name = loader === 'forge' ? 'Forge' : 'NeoForge';
  const near = newestFirst(stable).slice(0, 4).join(', ');
  throw new Error(`Minecraft ${mc}에는 ${name} ${allowBeta ? '' : '권장 '}버전이 없습니다. 권장 버전이 있는 최근 Minecraft: ${near}`);
}

export function installerUrl(loader: ForgeLike, mc: string, version: string): string {
  if (loader === 'forge') return `${FORGE_MAVEN}/${mc}-${version}/forge-${mc}-${version}-installer.jar`;
  return `${NEO_MAVEN}/${version}/neoforge-${version}-installer.jar`;
}

export type RunInstaller = (java: string, jar: string, root: string, onLine: (l: string) => void) => Promise<void>;

const runInstaller: RunInstaller = (java, jar, root, onLine) => new Promise((resolve, reject) => {
  const child = spawn(java, ['-jar', jar, '--installClient', root], { cwd: join(root, 'installers') });
  const tail: string[] = [];
  const read = (d: Buffer) => {
    for (const line of d.toString('utf8').split(/\r?\n/).filter(Boolean)) {
      tail.push(line);
      if (tail.length > 8) tail.shift();
      onLine(line);
    }
  };
  child.stdout.on('data', read);
  child.stderr.on('data', read);
  const timer = setTimeout(() => child.kill(), 15 * 60_000);
  child.on('error', reject);
  child.on('close', (code) => {
    clearTimeout(timer);
    if (code === 0) resolve();
    else reject(new Error(`설치기 실패 (코드 ${code}): ${tail.join(' / ')}`));
  });
});

const exists = (p: string) => access(p).then(() => true, () => false);
let queue: Promise<unknown> = Promise.resolve(); // 설치기는 같은 폴더를 쓰므로 한 번에 하나만

export interface ForgeOptions {
  root: string; vanilla: VersionJson; loader: ForgeLike; loaderVersion: string; javaPath: string;
  onProgress?: (p: Progress) => void; onLog?: (line: string) => void;
  run?: RunInstaller; installerSource?: string;
}

export function ensureForgeLike(o: ForgeOptions): Promise<VersionJson> {
  const next = queue.then(() => install(o));
  queue = next.catch(() => {});
  return next;
}

async function install(o: ForgeOptions): Promise<VersionJson> {
  const L = layout(o.root);
  const mc = o.vanilla.id;
  const name = `${o.loader}-${mc}-${o.loaderVersion}`;
  const installers = join(o.root, 'installers');
  const marker = join(installers, `${name}.installed.json`); // 설치가 끝까지 성공한 경우에만 생성
  await mkdir(installers, { recursive: true });

  let id: string;
  try {
    id = (JSON.parse(await readFile(marker, 'utf8')) as { id: string }).id;
  } catch {
    o.onProgress?.({ phase: '설치기 다운로드', done: 0, total: 1 });
    const jar = join(installers, `${name}-installer.jar`);
    const url = o.installerSource ?? installerUrl(o.loader, mc, o.loaderVersion);
    const sha1 = (await getText(`${url}.sha1`)).trim();
    await downloadFile({ url, dest: jar, sha1 });

    const profile = new AdmZip(jar).readAsText('version.json');
    if (!profile) throw new Error('이 버전의 설치기는 형식이 오래되어 지원하지 않습니다.');
    id = (JSON.parse(profile) as { id: string }).id;
    if (!/^[\w.+-]+$/.test(id)) throw new Error(`잘못된 프로필 ID: ${id}`);

    // 설치기는 공식 런처 폴더처럼 보여야 실행된다.
    const profiles = join(o.root, 'launcher_profiles.json');
    if (!(await exists(profiles))) await writeFile(profiles, '{"profiles":{}}', 'utf8');

    o.onProgress?.({ phase: '모드 로더 설치 중 (몇 분 걸릴 수 있음)', done: 0, total: 1 });
    await (o.run ?? runInstaller)(o.javaPath, jar, o.root, o.onLog ?? (() => {}));
    await writeFile(marker, JSON.stringify({ id }), 'utf8');
  }

  const child = JSON.parse(await readFile(join(L.versions, id, `${id}.json`), 'utf8')) as VersionJson;
  const merged: VersionJson = { ...mergeVersions(o.vanilla, child), jar: id };

  // 공식 런처처럼 바닐라 jar를 프로필 이름으로 둔다 (Forge의 ignoreList가 이 이름을 기준으로 함).
  const jarPath = join(L.versions, id, `${id}.jar`);
  if (!(await exists(jarPath))) await copyFile(join(L.versions, mc, `${mc}.jar`), jarPath);

  const libs = resolveLibraries(merged.libraries, currentEnv()).classpath;
  await downloadAll(
    libs.filter((l) => l.url).map((l) => ({ url: l.url, dest: join(L.libraries, l.path), sha1: l.sha1, size: l.size })),
    (done, total) => o.onProgress?.({ phase: '모드 로더 라이브러리', done, total }),
  );
  for (const l of libs.filter((x) => !x.url)) { // 설치기가 직접 만드는 파일
    if (!(await exists(join(L.libraries, l.path)))) throw new Error(`설치가 불완전합니다: ${l.path}`);
  }
  return merged;
}
