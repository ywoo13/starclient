import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export interface JavaInstall { path: string; major: number; version: string }

/** `java -version` 출력에서 메이저 버전 추출 ("1.8.0_361" → 8, "17.0.9" → 17) */
export function parseJavaVersion(output: string): { major: number; version: string } | null {
  const m = /version "([^"]+)"/.exec(output);
  if (!m) return null;
  const parts = m[1].split(/[._+-]/);
  const major = Number(parts[0] === '1' ? parts[1] : parts[0]);
  return Number.isFinite(major) ? { major, version: m[1] } : null;
}

export async function probeJava(path: string): Promise<JavaInstall | null> {
  try {
    const { stdout, stderr } = await exec(path, ['-version'], { timeout: 8000 });
    const p = parseJavaVersion(`${stderr}\n${stdout}`);
    return p ? { path, ...p } : null;
  } catch (e) {
    const p = parseJavaVersion(String((e as { stderr?: string }).stderr ?? ''));
    return p ? { path, ...p } : null;
  }
}

async function subDirs(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((d) => d.isDirectory() || d.isSymbolicLink())
      .map((d) => join(dir, d.name));
  } catch {
    return [];
  }
}

/** 시스템에 설치된 Java 탐색. extraRoots에는 런처가 직접 설치한 런타임 폴더 등을 넣는다. */
export async function findJavas(extraRoots: string[] = []): Promise<JavaInstall[]> {
  const exe = process.platform === 'win32' ? 'java.exe' : 'java';
  const candidates = new Set<string>(['java']);
  if (process.env.JAVA_HOME) candidates.add(join(process.env.JAVA_HOME, 'bin', exe));

  const roots = [...extraRoots];
  let homeSuffix: string[] = [];
  if (process.platform === 'win32') {
    const names = ['Java', 'Eclipse Adoptium', 'Microsoft', 'Zulu', 'Amazon Corretto', 'BellSoft', 'Semeru'];
    for (const pf of [process.env['ProgramFiles'], process.env['ProgramFiles(x86)']]) {
      if (pf) for (const n of names) roots.push(join(pf, n));
    }
  } else if (process.platform === 'darwin') {
    roots.push('/Library/Java/JavaVirtualMachines');
    homeSuffix = ['Contents', 'Home'];
  } else {
    roots.push('/usr/lib/jvm');
  }

  for (const root of roots) {
    for (const dir of await subDirs(root)) candidates.add(join(dir, ...homeSuffix, 'bin', exe));
  }

  const probed = await Promise.all([...candidates].map(probeJava));
  const seen = new Set<string>();
  return probed.filter((j): j is JavaInstall => {
    if (!j) return false;
    const key = `${j.major}|${j.version}|${j.path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 요구 버전과 같은 메이저 우선, 없으면 그보다 높은 것 중 가장 낮은 버전 (Java 8 요구는 8만 허용) */
export function pickJava(javas: JavaInstall[], required: number): JavaInstall | undefined {
  const exact = javas.find((j) => j.major === required);
  if (exact) return exact;
  // Java 8 시대 버전(1.16.5 이하)은 상위 Java에서 실행 직후 종료될 수 있어 대체하지 않는다.
  if (required <= 8) return undefined;
  return javas.filter((j) => j.major > required).sort((a, b) => a.major - b.major)[0];
}
