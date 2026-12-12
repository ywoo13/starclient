import type { Env } from './platform';
import { rulesAllow } from './rules';
import type { ArgEntry, VersionJson } from './types';

export function substitute(s: string, values: Record<string, string>): string {
  return s.replace(/\$\{([^}]+)\}/g, (m, key: string) => (key in values ? values[key] : m));
}

export function expandArgs(entries: ArgEntry[] | undefined, env: Env): string[] {
  const out: string[] = [];
  for (const e of entries ?? []) {
    if (typeof e === 'string') { out.push(e); continue; }
    if (!rulesAllow(e.rules, env)) continue;
    out.push(...(Array.isArray(e.value) ? e.value : [e.value]));
  }
  return out;
}

export interface BuildArgsInput {
  version: VersionJson;
  env: Env;
  values: Record<string, string>;
  memoryMb: number;
  extraJvm?: string[];
  loggingPath?: string;
}

/** java 실행 인자 전체 (JVM 인자 + mainClass + 게임 인자) */
export function buildJavaArgs(i: BuildArgsInput): string[] {
  const { version, env, values } = i;
  let jvm: string[];
  let game: string[];

  if (version.arguments) {
    jvm = expandArgs(version.arguments.jvm, env);
    game = expandArgs(version.arguments.game, env);
  } else {
    // 1.12 이하의 구형 형식
    jvm = [
      '-Djava.library.path=${natives_directory}',
      '-Dminecraft.launcher.brand=${launcher_name}',
      '-Dminecraft.launcher.version=${launcher_version}',
      '-cp', '${classpath}',
    ];
    game = (version.minecraftArguments ?? '').split(' ').filter(Boolean);
  }

  const logging = version.logging?.client;
  if (logging && i.loggingPath) jvm.push(logging.argument.replace('${path}', i.loggingPath));

  return [
    `-Xmx${i.memoryMb}M`,
    `-Xms${Math.min(512, i.memoryMb)}M`,
    ...(i.extraJvm ?? []),
    ...jvm,
    version.mainClass,
    ...game,
  ].map((a) => substitute(a, values));
}
