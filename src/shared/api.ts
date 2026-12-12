import type { ModHit } from '../core/modrinth';
import type { InstanceConfig, Loader, ModRecord, ModSource, Progress } from '../core/types';

export type { Loader, ModHit, ModSource };
export interface VersionInfo { id: string; type: string; releaseTime: string }
export interface Settings { username: string; hasCurseForgeKey: boolean }
export interface SettingsPatch { username?: string; curseForgeKey?: string }
export interface UpdateResult { updated: string[]; failed: string[] }
export type ProgressEvent = Progress & { id: string };
export interface LogEvent { id: string; line: string }
export interface ExitEvent { id: string; code: number | null }
export interface ModProgressEvent { id: string; text: string }

export interface LauncherApi {
  listVersions(): Promise<VersionInfo[]>;
  listInstances(): Promise<InstanceConfig[]>;
  createInstance(a: { name: string; mcVersion: string; memoryMb: number; loader?: Loader; allowBeta?: boolean }): Promise<InstanceConfig>;
  deleteInstance(id: string): Promise<void>;
  useRecommendedLoader(id: string): Promise<{ changed: boolean; instance: InstanceConfig }>;
  enableLoader(a: { id: string; loader: Loader }): Promise<InstanceConfig>;
  launch(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  getSettings(): Promise<Settings>;
  setSettings(s: SettingsPatch): Promise<Settings>;

  searchMods(a: { id: string; source: ModSource; query: string; offset: number }): Promise<{ hits: ModHit[]; total: number }>;
  listMods(id: string): Promise<ModRecord[]>;
  installMod(a: { id: string; source: ModSource; projectId: string }): Promise<ModRecord[]>;
  removeMod(a: { id: string; source: ModSource; projectId: string }): Promise<ModRecord[]>;
  updateMods(id: string): Promise<UpdateResult>;

  onProgress(cb: (e: ProgressEvent) => void): () => void;
  onLog(cb: (e: LogEvent) => void): () => void;
  onExit(cb: (e: ExitEvent) => void): () => void;
  onModProgress(cb: (e: ModProgressEvent) => void): () => void;
}
