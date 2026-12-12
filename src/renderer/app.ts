import { LOADER_NAMES, type InstanceConfig, type ModRecord } from '../core/types';
import type { LauncherApi, Loader, ModHit, ModSource, VersionInfo } from '../shared/api';

declare global { interface Window { launcher: LauncherApi } }

const api = window.launcher;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const errText = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

let instances: InstanceConfig[] = [];
let selected: string | null = null;
let versions: VersionInfo[] = [];
let tab: 'play' | 'mods' = 'play';
const busy = new Set<string>();           // 설치/실행 중인 인스턴스
const modBusy = new Set<string>();        // 모드 설치/삭제 중인 프로젝트
const running = new Set<string>();        // 게임 프로세스가 떠 있는 인스턴스
const logs = new Map<string, string[]>();
const states = new Map<string, { text: string; error: boolean; percent: number }>();
let searchSeq = 0;                        // 늦게 도착한 검색 응답을 버리기 위한 번호
const MAX_LOG = 2000;

let modHits: ModHit[] = [];
let modTotal = 0;
let modQuery = '';
let modSource: ModSource = 'modrinth';
let hasCfKey = false;
let installed: ModRecord[] = [];

const current = () => instances.find((i) => i.id === selected);

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {}, ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  const { class: cls, ...rest } = props as Record<string, unknown>;
  if (cls) node.className = String(cls);
  Object.assign(node, rest);
  node.append(...children);
  return node;
}

// ---------------------------------------------------------------- 배경 (별)
function startSky(): void {
  const canvas = $<HTMLCanvasElement>('sky');
  const ctx = canvas.getContext('2d')!;
  const stars = Array.from({ length: 160 }, () => ({
    x: Math.random(), y: Math.random(), r: 0.4 + Math.random() * 1.4,
    phase: Math.random() * Math.PI * 2, speed: 0.00002 + Math.random() * 0.00005,
  }));
  const resize = () => { canvas.width = innerWidth; canvas.height = innerHeight; };
  addEventListener('resize', resize);
  resize();
  let last = performance.now();
  const frame = (now: number) => {
    const dt = now - last; last = now;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const s of stars) {
      s.y += s.speed * dt; if (s.y > 1) { s.y = 0; s.x = Math.random(); }
      ctx.fillStyle = `rgba(255,255,255,${0.35 + 0.35 * Math.sin(now * 0.002 + s.phase)})`;
      ctx.beginPath(); ctx.arc(s.x * canvas.width, s.y * canvas.height, s.r, 0, Math.PI * 2); ctx.fill();
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- 인스턴스 목록 / 상세
function renderList(): void {
  const list = $('instances');
  list.replaceChildren();
  for (const inst of instances) {
    const b = el('button', { class: 'inst' + (inst.id === selected ? ' active' : ''), textContent: inst.name });
    b.append(el('small', { textContent: `Minecraft ${inst.mcVersion}${inst.loader ? ` · ${LOADER_NAMES[inst.loader]}` : ''}` }));
    b.onclick = () => { selected = inst.id; resetMods(); renderList(); renderDetail(); };
    list.append(b);
  }
}

function resetMods(): void {
  searchSeq++;
  modHits = []; modTotal = 0; modQuery = ''; installed = [];
  $<HTMLInputElement>('mod-q').value = '';
  $('mod-status').textContent = '';
  $('loader-error').textContent = '';
}

function renderDetail(): void {
  const inst = current();
  $('empty').classList.toggle('hidden', !!inst);
  $('detail').classList.toggle('hidden', !inst);
  if (!inst) return;
  $('inst-name').textContent = inst.name;
  $('inst-meta').textContent =
    `Minecraft ${inst.mcVersion}${inst.loader ? ` · ${LOADER_NAMES[inst.loader]} ${inst.loaderVersion ?? ''}` : ' · 바닐라'} · 메모리 ${inst.memoryMb}MB`;
  const isBusy = busy.has(inst.id);
  $<HTMLButtonElement>('play').disabled = isBusy;
  $<HTMLButtonElement>('play').textContent = isBusy ? '실행 중…' : '▶ 플레이';
  $<HTMLButtonElement>('delete').disabled = isBusy;
  $('stop').classList.toggle('hidden', !running.has(inst.id));
  const forgeLike = inst.loader === 'forge' || inst.loader === 'neoforge';
  $('recommended').classList.toggle('hidden', !forgeLike);
  $<HTMLButtonElement>('recommended').disabled = isBusy;
  renderStatus();
  $('log').textContent = (logs.get(inst.id) ?? []).join('\n');
  showTab(tab);
}

function renderStatus(): void {
  const st = selected ? states.get(selected) : undefined;
  const s = $('status');
  s.textContent = st?.text ?? '';
  s.style.color = st?.error ? 'var(--secondary)' : '';
  $('bar').style.width = `${st?.percent ?? 0}%`;
}

/** 상태는 인스턴스별로 보관한다. 다른 인스턴스를 보고 있으면 화면은 건드리지 않는다. */
function setStatus(id: string, text: string, error = false, percent = states.get(id)?.percent ?? 0): void {
  states.set(id, { text, error, percent });
  if (id === selected) renderStatus();
}

async function refresh(): Promise<void> {
  instances = await api.listInstances();
  if (!instances.some((i) => i.id === selected)) { selected = instances[0]?.id ?? null; resetMods(); }
  renderList();
  renderDetail();
}

// ---------------------------------------------------------------- 탭
function showTab(t: 'play' | 'mods'): void {
  tab = t;
  document.querySelectorAll<HTMLButtonElement>('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === t));
  $('tab-play').classList.toggle('hidden', t !== 'play');
  $('tab-mods').classList.toggle('hidden', t !== 'mods');
  if (t === 'mods') void openMods();
}
document.querySelectorAll<HTMLButtonElement>('.tab').forEach((b) => {
  b.onclick = () => showTab(b.dataset.tab as 'play' | 'mods');
});

// ---------------------------------------------------------------- 모드
function setModStatus(text: string, isError = false): void {
  const s = $('mod-status');
  s.textContent = text;
  s.style.color = isError ? 'var(--secondary)' : '';
}

function modRow(opts: {
  iconUrl: string | null; title: string; sub?: string; desc: string; tag?: string;
  button: { label: string; danger?: boolean; disabled: boolean; onClick: () => void };
}): HTMLElement {
  const icon = opts.iconUrl && opts.iconUrl.startsWith('https://')
    ? el('img', { src: opts.iconUrl, loading: 'lazy', alt: '' })
    : el('div', { class: 'ph' });
  const title = el('div', { class: 't' }, opts.title);
  if (opts.sub) title.append(el('small', { textContent: opts.sub }));
  if (opts.tag) title.append(el('span', { class: 'tag', textContent: opts.tag }));
  const btn = el('button', {
    class: 'btn' + (opts.button.danger ? ' danger' : ' primary'),
    textContent: opts.button.label, disabled: opts.button.disabled,
  });
  btn.onclick = opts.button.onClick;
  return el('div', { class: 'mod' }, icon, el('div', {}, title, el('div', { class: 'd', textContent: opts.desc })), btn);
}

function renderMods(): void {
  const inst = current();
  const hasLoader = !!inst?.loader;
  $('mods-nofabric').classList.toggle('hidden', hasLoader);
  $('mods-ui').classList.toggle('hidden', !hasLoader);
  if (!inst || !hasLoader) return;

  const installedIds = new Set(installed.map((r) => `${r.source ?? 'modrinth'}:${r.projectId}`));
  $('cf-key-form').classList.toggle('hidden', modSource !== 'curseforge');
  $<HTMLInputElement>('cf-key').placeholder = hasCfKey
    ? '키가 저장되어 있습니다 (새 키를 입력하면 교체)' : 'CurseForge API 키 (console.curseforge.com에서 발급)';
  $<HTMLButtonElement>('mod-update').disabled = modBusy.size > 0 || busy.has(inst.id) || installed.length === 0;

  const results = $('mod-results');
  results.replaceChildren(...modHits.map((h) => modRow({
    iconUrl: h.iconUrl, title: h.title, sub: h.author, desc: h.description,
    button: {
      label: modBusy.has(h.projectId) ? '설치 중…' : installedIds.has(`${modSource}:${h.projectId}`) ? '설치됨' : '설치',
      disabled: modBusy.size > 0 || installedIds.has(`${modSource}:${h.projectId}`) || busy.has(inst.id),
      onClick: () => void doInstall(h.projectId),
    },
  })));
  $('mod-more').classList.toggle('hidden', modHits.length >= modTotal);

  $('mod-installed').replaceChildren(...(installed.length === 0
    ? [el('p', { class: 'muted', textContent: '설치된 모드가 없습니다.' })]
    : installed.map((r) => modRow({
      iconUrl: null, title: r.title, sub: `${r.source === 'curseforge' ? 'CurseForge' : 'Modrinth'} · ${r.filename}`, desc: '', tag: r.dependency ? '의존성' : undefined,
      button: {
        label: '삭제', danger: true, disabled: modBusy.size > 0 || busy.has(inst.id),
        onClick: () => void doRemove(r),
      },
    }))));
}

async function openMods(): Promise<void> {
  const inst = current();
  if (!inst) return;
  renderMods();
  if (!inst.loader) return;
  try {
    const list = await api.listMods(inst.id);
    if (inst.id !== selected) return;
    installed = list;
    if (modHits.length === 0) await runSearch(true);
    else renderMods();
  } catch (e) { setModStatus(errText(e), true); }
}

async function runSearch(reset: boolean): Promise<void> {
  const inst = current();
  if (!inst) return;
  if (reset) { modHits = []; modTotal = 0; }
  const seq = ++searchSeq;
  if (modSource === 'curseforge' && !hasCfKey) {
    setModStatus('CurseForge를 쓰려면 API 키를 저장하세요.');
    renderMods();
    return;
  }
  setModStatus('검색 중…');
  try {
    const r = await api.searchMods({ id: inst.id, source: modSource, query: modQuery, offset: modHits.length });
    if (seq !== searchSeq) return;
    modHits = [...modHits, ...r.hits];
    modTotal = r.total;
    setModStatus(`Minecraft ${inst.mcVersion} · ${LOADER_NAMES[inst.loader!]} 호환 모드 ${r.total.toLocaleString()}개`);
    renderMods();
  } catch (e) { if (seq === searchSeq) setModStatus(errText(e), true); }
}

async function doInstall(projectId: string): Promise<void> {
  const inst = current();
  if (!inst) return;
  modBusy.add(projectId); renderMods();
  try {
    const added = await api.installMod({ id: inst.id, source: modSource, projectId });
    const list = await api.listMods(inst.id);
    if (inst.id !== selected) return;
    installed = list;
    const deps = added.filter((a) => a.dependency).length;
    setModStatus(`설치 완료: ${added[0]?.title ?? ''}${deps ? ` (의존성 ${deps}개 포함)` : ''}`);
  } catch (e) { setModStatus(errText(e), true); }
  finally { modBusy.delete(projectId); renderMods(); }
}

async function doRemove(rec: ModRecord): Promise<void> {
  const inst = current();
  if (!inst) return;
  modBusy.add(rec.projectId); renderMods();
  try {
    const list = await api.removeMod({ id: inst.id, source: rec.source ?? 'modrinth', projectId: rec.projectId });
    if (inst.id !== selected) return;
    installed = list;
    setModStatus(`삭제됨: ${rec.title}`);
  } catch (e) { setModStatus(errText(e), true); }
  finally { modBusy.delete(rec.projectId); renderMods(); }
}

$('mod-form').onsubmit = (ev) => {
  ev.preventDefault();
  modQuery = $<HTMLInputElement>('mod-q').value.trim();
  void runSearch(true);
};
$('mod-source').onchange = () => {
  modSource = $<HTMLSelectElement>('mod-source').value as ModSource;
  void runSearch(true);
};
$('cf-key-form').onsubmit = async (ev) => {
  ev.preventDefault();
  const input = $<HTMLInputElement>('cf-key');
  if (!input.value.trim()) return;
  try {
    hasCfKey = (await api.setSettings({ curseForgeKey: input.value })).hasCurseForgeKey;
    input.value = '';
    await runSearch(true);
  } catch (e) { setModStatus(errText(e), true); }
};
$('mod-update').onclick = async () => {
  const inst = current();
  if (!inst) return;
  modBusy.add('update'); renderMods();
  try {
    const r = await api.updateMods(inst.id);
    const list = await api.listMods(inst.id);
    if (inst.id !== selected) return;
    installed = list;
    setModStatus(r.failed.length
      ? `${r.updated.length}개 업데이트, 실패: ${r.failed.join(', ')}`
      : r.updated.length ? `${r.updated.length}개 업데이트 완료` : '모두 최신 버전입니다.', r.failed.length > 0);
  } catch (e) { setModStatus(errText(e), true); }
  finally { modBusy.delete('update'); renderMods(); }
};
$('mod-more').onclick = () => void runSearch(false);
$('enable-loader').onclick = async () => {
  const inst = current();
  if (!inst) return;
  const button = $<HTMLButtonElement>('enable-loader');
  button.disabled = true;
  $('loader-error').textContent = '';
  try {
    await api.enableLoader({ id: inst.id, loader: $<HTMLSelectElement>('loader-pick').value as Loader });
    await refresh();
  } catch (e) { $('loader-error').textContent = errText(e); }
  finally { button.disabled = false; }
};
api.onModProgress((e) => { if (e.id === selected) setModStatus(e.text); });

// ---------------------------------------------------------------- 게임 실행 이벤트
api.onProgress((e) => {
  setStatus(e.id, `${e.phase} (${e.done}/${e.total})`, false, e.total ? Math.round((e.done / e.total) * 100) : 0);
});
api.onLog((e) => {
  const arr = logs.get(e.id) ?? [];
  arr.push(e.line);
  if (arr.length > MAX_LOG) arr.splice(0, arr.length - MAX_LOG);
  logs.set(e.id, arr);
  if (e.id === selected) {
    const pre = $('log');
    const stick = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30;
    pre.textContent = arr.join('\n');
    if (stick) pre.scrollTop = pre.scrollHeight;
  }
});
api.onExit((e) => {
  busy.delete(e.id);
  running.delete(e.id);
  // 직접 중지하면 code가 null → 오류가 아니다.
  if (e.code === null) setStatus(e.id, '게임이 중지되었습니다.');
  else setStatus(e.id, `게임 종료 (코드 ${e.code})`, e.code !== 0);
  if (e.id === selected) renderDetail();
});

$('play').onclick = async () => {
  const id = selected;
  if (!id) return;
  busy.add(id);
  logs.set(id, []);
  states.delete(id);
  showTab('play');
  renderDetail();
  try {
    await api.launch(id);
    if (busy.has(id)) running.add(id); // 이미 종료됐다면 onExit이 busy를 지운 상태
    renderDetail();
  } catch (err) {
    busy.delete(id);
    setStatus(id, errText(err), true);
    renderDetail();
  }
};

$('stop').onclick = () => { if (selected) void api.stop(selected); };

$('recommended').onclick = async () => {
  const inst = current();
  if (!inst?.loader) return;
  if (!confirm(`${LOADER_NAMES[inst.loader]}를 권장 버전으로 바꿀까요? 버전이 내려갈 수 있으니 월드는 백업해 두세요.`)) return;
  try {
    const r = await api.useRecommendedLoader(inst.id);
    await refresh();
    setStatus(inst.id, r.changed
      ? `${r.instance.loaderVersion}(으)로 변경했습니다. 다음 실행 때 설치합니다.`
      : '이미 권장 버전입니다.');
  } catch (e) { setStatus(inst.id, errText(e), true); }
};

$('delete').onclick = async () => {
  const inst = current();
  if (!inst || !confirm(`'${inst.name}' 인스턴스를 삭제할까요? 월드와 설정도 함께 삭제됩니다.`)) return;
  try { await api.deleteInstance(inst.id); selected = null; await refresh(); }
  catch (e) { setStatus(inst.id, errText(e), true); }
};

// ---------------------------------------------------------------- 새 인스턴스
const dialog = $<HTMLDialogElement>('dialog');

function fillVersions(): void {
  const withSnap = $<HTMLInputElement>('f-snap').checked;
  const sel = $<HTMLSelectElement>('f-version');
  sel.replaceChildren();
  for (const v of versions.filter((x) => x.type === 'release' || (withSnap && x.type === 'snapshot'))) {
    sel.append(new Option(`${v.id}${v.type === 'snapshot' ? ' (스냅샷)' : ''}`, v.id));
  }
}

$('new-instance').onclick = async () => {
  $('f-error').textContent = '';
  dialog.showModal();
  if (versions.length === 0) {
    try { versions = await api.listVersions(); fillVersions(); }
    catch (err) { $('f-error').textContent = errText(err); }
  }
};
$('f-snap').onchange = fillVersions;
$('f-cancel').onclick = () => dialog.close();
$('create-form').onsubmit = async (ev) => {
  ev.preventDefault();
  const submit = $('create-form').querySelector<HTMLButtonElement>('button[type=submit]')!;
  submit.disabled = true;
  try {
    const inst = await api.createInstance({
      name: $<HTMLInputElement>('f-name').value,
      mcVersion: $<HTMLSelectElement>('f-version').value,
      memoryMb: Number($<HTMLInputElement>('f-mem').value),
      loader: ($<HTMLSelectElement>('f-loader').value || undefined) as Loader | undefined,
      allowBeta: $<HTMLInputElement>('f-beta').checked,
    });
    selected = inst.id;
    resetMods();
    dialog.close();
    $<HTMLInputElement>('f-name').value = '';
    await refresh();
  } catch (err) {
    $('f-error').textContent = errText(err);
  } finally {
    submit.disabled = false;
  }
};

// ---------------------------------------------------------------- 설정
$('username').onchange = async () => {
  await api.setSettings({ username: $<HTMLInputElement>('username').value.trim() });
};

startSky();
void (async () => {
  const settings = await api.getSettings();
  $<HTMLInputElement>('username').value = settings.username;
  hasCfKey = settings.hasCurseForgeKey;
  await refresh();
})();
