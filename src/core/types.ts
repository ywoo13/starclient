export interface OsRule { name?: string; arch?: string; version?: string }
export interface Rule {
  action: 'allow' | 'disallow';
  os?: OsRule;
  features?: Record<string, boolean>;
}
export interface Artifact { path: string; url: string; sha1?: string; size?: number }
export interface Library {
  name: string;
  url?: string; // Fabric 등 maven 기반 라이브러리용 저장소 주소
  sha1?: string;
  size?: number;
  downloads?: { artifact?: Artifact; classifiers?: Record<string, Artifact> };
  rules?: Rule[];
  natives?: Record<string, string>;
  extract?: { exclude?: string[] };
}
export type ArgEntry = string | { rules?: Rule[]; value: string | string[] };
export interface AssetIndexRef { id: string; url: string; sha1: string; size: number }
export interface LoggingConfig {
  argument: string;
  file: { id: string; url: string; sha1: string; size: number };
}
export interface VersionJson {
  id: string;
  type: string;
  mainClass: string;
  assetIndex: AssetIndexRef;
  downloads: { client: { url: string; sha1: string; size: number } };
  libraries: Library[];
  arguments?: { game: ArgEntry[]; jvm: ArgEntry[] };
  minecraftArguments?: string;
  javaVersion?: { component: string; majorVersion: number };
  inheritsFrom?: string;
  /** 클라이언트 jar를 가져올 버전 id (로더 프로필이 바닐라 jar를 쓸 때) */
  jar?: string;
  logging?: { client?: LoggingConfig };
}
export interface ManifestVersion {
  id: string;
  type: string;
  url: string;
  sha1: string;
  releaseTime: string;
}
export type Loader = 'fabric' | 'forge' | 'neoforge';
export const LOADER_NAMES: Record<Loader, string> = { fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge' };

export interface InstanceConfig {
  id: string;
  name: string;
  mcVersion: string;
  memoryMb: number;
  javaPath?: string;
  loader?: Loader;
  loaderVersion?: string;
  createdAt: string;
}

export type ModSource = 'modrinth' | 'curseforge';

export interface ModRecord {
  /** 없으면 modrinth (0.2.0 이전 기록) */
  source?: ModSource;
  /** jar 안 fabric.mod.json의 id. 두 사이트에서 같은 모드를 중복 설치하지 않기 위한 값 */
  modId?: string;
  projectId: string;
  versionId: string;
  title: string;
  filename: string;
  sha1?: string;
  /** 다른 모드의 필수 의존성으로 자동 설치된 경우 true */
  dependency: boolean;
  installedAt: string;
}
export interface Account {
  name: string;
  uuid: string;
  accessToken: string;
  userType: string;
  offline: boolean;
}
export interface Progress { phase: string; done: number; total: number }
