import { app, BrowserWindow, ipcMain, safeStorage } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { offlineAccount, validateUsername } from '../core/auth';
import { ensureInstalled, fetchManifest } from '../core/install';
import { fetchLatestFabricLoader, ensureFabric } from '../core/fabric';
import { createInstance, deleteInstance, listInstances, updateInstance } from '../core/instances';
import { findJavas, pickJava } from '../core/java';
import { prepareLaunch } from '../core/launch';
import { ensureForgeLike, fetchForgeLikeVersion } from '../core/forge';
import { curseForge } from '../core/curseforge';
import { installMod, listMods, removeMod, updateMods } from '../core/mods';
import { modrinthFor, searchMods } from '../core/modrinth';
import { layout } from '../core/paths';
import { LOADER_NAMES, type InstanceConfig, type Loader, type ModSource, type Progress } from '../core/types';
import type { Settings, SettingsPatch, VersionInfo } from '../shared/api';

const root = join(app.getPath('userData'), 'minecraft');
const settingsPath = join(app.getPath('userData'), 'settings.json');
const running = new Map<string, ChildProcess>();
let win: BrowserWindow | null = null;

const send = (channel: string, payload: unknown) => win?.webContents.send(channel, payload);

interface StoredSettings { username: string; curseForgeKey?: string } // 키는 OS 암호화 후 base64

async function readSettings(): Promise<StoredSettings> {
  try {
    return { username: 'Player', ...(JSON.parse(await readFile(settingsPath, 'utf8')) as Partial<StoredSettings>) };
  } catch {
    return { username: 'Player' };
  }
}

/** 화면에는 키 자체를 보내지 않고 저장 여부만 알려준다. */
const publicSettings = (s: StoredSettings): Settings => ({ username: s.username, hasCurseForgeKey: !!s.curseForgeKey });

async function curseForgeClient(loader: Loader) {
  const stored = (await readSettings()).curseForgeKey;
  return curseForge(stored ? safeStorage.decryptString(Buffer.from(stored, 'base64')) : '', fetch, loader);
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1100, height: 700, minWidth: 900, minHeight: 560,
    backgroundColor: '#0a0a1e', title: 'Star Launcher',
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  void win.loadFile(join(__dirname, 'renderer', 'index.html'));
}

ipcMain.handle('versions:list', async (): Promise<VersionInfo[]> =>
  (await fetchManifest()).map(({ id, type, releaseTime }) => ({ id, type, releaseTime })));

ipcMain.handle('instances:list', () => listInstances(root));
const checkLoader = (l: unknown): Loader => {
  if (typeof l !== 'string' || !Object.hasOwn(LOADER_NAMES, l)) throw new Error('알 수 없는 모드 로더입니다.');
  return l as Loader;
};
const latestLoader = (loader: Loader, mc: string, allowBeta = false) =>
  (loader === 'fabric' ? fetchLatestFabricLoader() : fetchForgeLikeVersion(loader, mc, allowBeta));
const loaderOf = (inst: InstanceConfig): Loader => {
  if (!inst.loader) throw new Error('모드 로더가 설치되어 있지 않습니다.');
  return inst.loader;
};

ipcMain.handle('instances:create',
  async (_e, a: { name: string; mcVersion: string; memoryMb: number; loader?: Loader; allowBeta?: boolean }) => {
    const loader = a.loader ? checkLoader(a.loader) : undefined;
    return createInstance(root, {
      name: a.name, mcVersion: a.mcVersion, memoryMb: a.memoryMb,
      ...(loader ? { loader, loaderVersion: await latestLoader(loader, a.mcVersion, a.allowBeta === true) } : {}),
    });
  });
ipcMain.handle('instances:delete', (_e, id: string) => {
  if (running.has(id)) throw new Error('실행 중인 인스턴스는 삭제할 수 없습니다.');
  return deleteInstance(root, id);
});
ipcMain.handle('instances:recommended-loader', (_e, id: string) => modOperation(id, async () => {
  const inst = await findInstance(id);
  const loader = loaderOf(inst);
  const loaderVersion = await latestLoader(loader, inst.mcVersion);
  if (loaderVersion === inst.loaderVersion) return { changed: false, instance: inst };
  return { changed: true, instance: await updateInstance(root, inst.id, { loader, loaderVersion }) };
}));
ipcMain.handle('instances:enable-loader', async (_e, a: { id: string; loader: Loader }) => {
  if (running.has(a.id)) throw new Error('실행 중에는 변경할 수 없습니다.');
  const inst = await findInstance(a.id);
  if (inst.loader) throw new Error('이미 모드 로더가 설치되어 있습니다.');
  const loader = checkLoader(a.loader);
  return updateInstance(root, inst.id, { loader, loaderVersion: await latestLoader(loader, inst.mcVersion) });
});

// ---------------------------------------------------------------- 모드
async function findInstance(id: string) {
  const inst = (await listInstances(root)).find((i) => i.id === id);
  if (!inst) throw new Error('인스턴스를 찾을 수 없습니다.');
  return inst;
}

const modOps = new Set<string>(); // 모드 작업 중인 인스턴스

async function modOperation<T>(id: string, work: () => Promise<T>): Promise<T> {
  if (running.has(id)) throw new Error('게임을 종료한 뒤 모드를 변경하세요.');
  if (modOps.has(id)) throw new Error('다른 모드 작업이 진행 중입니다.');
  modOps.add(id);
  try { return await work(); } finally { modOps.delete(id); }
}

const checkSource = (s: unknown): ModSource => (s === 'curseforge' ? 'curseforge' : 'modrinth');
const modProgress = (id: string) => (text: string) => send('mods:progress', { id, text });

ipcMain.handle('mods:search', async (_e, a: { id: string; source: ModSource; query: string; offset: number }) => {
  const inst = await findInstance(a.id);
  const q = { query: String(a.query ?? '').slice(0, 100), mcVersion: inst.mcVersion, loader: loaderOf(inst), offset: Number(a.offset) || 0 };
  return checkSource(a.source) === 'curseforge' ? (await curseForgeClient(q.loader)).search(q) : searchMods(q);
});
ipcMain.handle('mods:list', async (_e, id: string) => listMods(root, (await findInstance(id)).id));
ipcMain.handle('mods:install', (_e, a: { id: string; source: ModSource; projectId: string }) => modOperation(a.id, async () => {
  const inst = await findInstance(a.id);
  const source = checkSource(a.source);
  const deps = source === 'curseforge' ? (await curseForgeClient(loaderOf(inst))).deps : modrinthFor(loaderOf(inst));
  return installMod(root, inst, a.projectId, { source, deps, onProgress: modProgress(inst.id) });
}));
ipcMain.handle('mods:remove', (_e, a: { id: string; source: ModSource; projectId: string }) => modOperation(a.id, async () =>
  removeMod(root, (await findInstance(a.id)).id, a.projectId, checkSource(a.source))));
ipcMain.handle('mods:update', (_e, id: string) => modOperation(id, async () => {
  const inst = await findInstance(id);
  const cf = await curseForgeClient(loaderOf(inst));
  const modrinth = modrinthFor(loaderOf(inst));
  return updateMods(root, inst, (s) => (s === 'curseforge' ? cf.deps : modrinth), { onProgress: modProgress(inst.id) });
}));

ipcMain.handle('settings:get', async () => publicSettings(await readSettings()));
ipcMain.handle('settings:set', async (_e, s: SettingsPatch) => {
  const next = await readSettings();
  if (typeof s.username === 'string') next.username = s.username;
  if (typeof s.curseForgeKey === 'string') {
    const key = s.curseForgeKey.trim();
    if (key && !safeStorage.isEncryptionAvailable()) throw new Error('이 시스템에서는 API 키를 암호화해 저장할 수 없습니다.');
    next.curseForgeKey = key ? safeStorage.encryptString(key).toString('base64') : undefined;
  }
  await writeFile(settingsPath, JSON.stringify(next, null, 2), 'utf8');
  return publicSettings(next);
});

ipcMain.handle('game:launch', async (_e, id: string) => {
  if (running.has(id)) throw new Error('이미 실행 중입니다.');
  if (modOps.has(id)) throw new Error('모드 작업이 끝난 뒤 실행하세요.');
  const instance = (await listInstances(root)).find((i) => i.id === id);
  if (!instance) throw new Error('인스턴스를 찾을 수 없습니다.');

  const settings = await readSettings();
  if (!validateUsername(settings.username)) throw new Error('닉네임은 영문/숫자/밑줄 3~16자여야 합니다.');
  const account = offlineAccount(settings.username);

  const report = (p: Progress) => send('game:progress', { id, ...p });
  let version = await ensureInstalled(root, instance.mcVersion, report);
  const required = version.javaVersion?.majorVersion ?? 8;
  send('game:progress', { id, phase: 'Java 확인', done: 0, total: 1 });
  let javaPath = instance.javaPath;
  if (!javaPath) {
    const found = pickJava(await findJavas([layout(root).runtimes]), required);
    if (!found) throw new Error(`Java ${required}${required <= 8 ? '' : ' 이상'}이 필요합니다. 설치한 뒤 다시 시도하세요.`);
    javaPath = found.path;
  }

  if (instance.loader && instance.loaderVersion) {
    version = instance.loader === 'fabric'
      ? await ensureFabric(root, version, instance.loaderVersion, report)
      : await ensureForgeLike({
        root, vanilla: version, loader: instance.loader, loaderVersion: instance.loaderVersion, javaPath,
        onProgress: report, onLog: (line) => send('game:log', { id, line }),
      });
  }

  const cmd = await prepareLaunch({ root, instance, version, account, javaPath });
  const child = spawn(cmd.command, cmd.args, { cwd: cmd.cwd });
  running.set(id, child);

  const pipeLines = (stream: NodeJS.ReadableStream) => {
    let buf = '';
    stream.on('data', (d: Buffer) => {
      buf += d.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const line of lines) send('game:log', { id, line });
    });
    stream.on('end', () => { if (buf) send('game:log', { id, line: buf }); });
  };
  if (child.stdout) pipeLines(child.stdout);
  if (child.stderr) pipeLines(child.stderr);

  child.on('error', (err) => send('game:log', { id, line: `[런처] 실행 실패: ${err.message}` }));
  // 'exit'은 실행 자체가 실패하면 오지 않을 수 있지만 'close'는 항상 온다.
  child.on('close', (code) => {
    running.delete(id);
    send('game:exit', { id, code });
  });
  send('game:progress', { id, phase: '실행 중', done: 1, total: 1 });
});

ipcMain.handle('game:stop', (_e, id: string) => { running.get(id)?.kill(); });

app.whenReady().then(createWindow);
app.on('window-all-closed', () => {
  for (const c of running.values()) c.kill();
  app.quit();
});
