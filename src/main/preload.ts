import { contextBridge, ipcRenderer } from 'electron';
import type { LauncherApi } from '../shared/api';

const on = <T>(channel: string, cb: (e: T) => void) => {
  const handler = (_: unknown, payload: T) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

const api: LauncherApi = {
  listVersions: () => ipcRenderer.invoke('versions:list'),
  listInstances: () => ipcRenderer.invoke('instances:list'),
  createInstance: (a) => ipcRenderer.invoke('instances:create', a),
  deleteInstance: (id) => ipcRenderer.invoke('instances:delete', id),
  useRecommendedLoader: (id) => ipcRenderer.invoke('instances:recommended-loader', id),
  enableLoader: (a) => ipcRenderer.invoke('instances:enable-loader', a),
  launch: (id) => ipcRenderer.invoke('game:launch', id),
  stop: (id) => ipcRenderer.invoke('game:stop', id),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (s) => ipcRenderer.invoke('settings:set', s),
  searchMods: (a) => ipcRenderer.invoke('mods:search', a),
  listMods: (id) => ipcRenderer.invoke('mods:list', id),
  installMod: (a) => ipcRenderer.invoke('mods:install', a),
  removeMod: (a) => ipcRenderer.invoke('mods:remove', a),
  updateMods: (id) => ipcRenderer.invoke('mods:update', id),
  onProgress: (cb) => on('game:progress', cb),
  onLog: (cb) => on('game:log', cb),
  onExit: (cb) => on('game:exit', cb),
  onModProgress: (cb) => on('mods:progress', cb),
};

contextBridge.exposeInMainWorld('launcher', api);
