import type { Env } from './platform';
import { rulesAllow } from './rules';
import type { Artifact, Library } from './types';

const DEFAULT_MAVEN = 'https://libraries.minecraft.net/';

export interface ResolvedLib {
  path: string; // libraries 폴더 기준 상대 경로
  url: string;
  sha1?: string;
  size?: number;
  exclude?: string[]; // 네이티브 압축 해제 시 제외할 경로 접두어
}

export interface ResolvedLibs {
  classpath: ResolvedLib[];
  natives: ResolvedLib[];
}

/** "group:artifact:version[:classifier][@ext]" → maven 상대 경로 */
export function mavenPath(name: string): string {
  const [coords, ext = 'jar'] = name.split('@');
  const [group, artifact, version, classifier] = coords.split(':');
  const file = `${artifact}-${version}${classifier ? '-' + classifier : ''}.${ext}`;
  return `${group.replace(/\./g, '/')}/${artifact}/${version}/${file}`;
}

const toResolved = (a: Artifact, exclude?: string[]): ResolvedLib => ({
  path: a.path, url: a.url, sha1: a.sha1, size: a.size, exclude,
});

export function resolveLibraries(libs: Library[], env: Env): ResolvedLibs {
  const classpath = new Map<string, ResolvedLib>();
  const natives = new Map<string, ResolvedLib>();

  for (const lib of libs) {
    if (!rulesAllow(lib.rules, env)) continue;

    let artifact = lib.downloads?.artifact;
    if (!artifact && !lib.downloads) {
      const path = mavenPath(lib.name);
      artifact = { path, url: (lib.url ?? DEFAULT_MAVEN) + path, sha1: lib.sha1, size: lib.size };
    }
    if (artifact) classpath.set(artifact.path, toResolved(artifact));

    const key = lib.natives?.[env.os];
    if (key) {
      const classifier = key.replace('${arch}', env.arch === 'x86' ? '32' : '64');
      const nat = lib.downloads?.classifiers?.[classifier];
      if (nat) natives.set(nat.path, toResolved(nat, lib.extract?.exclude));
    }
  }
  return { classpath: [...classpath.values()], natives: [...natives.values()] };
}
