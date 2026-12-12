import os from 'node:os';

export type OsName = 'windows' | 'osx' | 'linux';

export interface Env {
  os: OsName;
  arch: string;
  osVersion: string;
  features: Record<string, boolean>;
}

export function currentEnv(features: Record<string, boolean> = {}): Env {
  const p = process.platform;
  const osName: OsName = p === 'win32' ? 'windows' : p === 'darwin' ? 'osx' : 'linux';
  const arch = process.arch === 'x64' ? 'x86_64' : process.arch === 'ia32' ? 'x86' : process.arch;
  return { os: osName, arch, osVersion: os.release(), features };
}
