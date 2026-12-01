// مونتاج — the Arabic editor, flatbed film transport design.
// One honest rule everywhere: the UI never says a video exists before the file
// is on disk, and never queues a render it cannot run.

import {LANGS, t, setLang, initialLang, lang} from './i18n.js';
import {DEFAULT_THEME} from './theme.js';
setLang(initialLang());

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
// Two back ends, one editor. With no cloud URL saved, every call goes to the
// local server on this machine. With one, the same calls go to the deployed
// Cloudflare Worker and carry the shared password when the deployment has one.
const CLOUD_STORE = 'montaj.cloud.v1';
// The deployment password is never written to disk: localStorage keeps the URL only, and the
// password lives in this tab's memory until it closes. A password left behind by an older
// version is removed the first time this runs.
function loadCloud() {
  try {
    const raw = localStorage.getItem(CLOUD_STORE);
    if (!raw) return {url: '', password: ''};
    const p = JSON.parse(raw);
    if ('password' in p) localStorage.setItem(CLOUD_STORE, JSON.stringify({url: String(p.url || '')}));
    return {url: String(p.url || '').trim().replace(/\/+$/, ''), password: ''};
  } catch { return {url: '', password: ''}; }
}
function saveCloud(cfg) {
  try { localStorage.setItem(CLOUD_STORE, JSON.stringify({url: cfg.url})); } catch { /* private mode: stays for this tab only */ }
}
// Served by a Worker: the API is on this very origin, so there is no URL to configure and no
// password to type (the session cookie does it). Detected from the health answer, which only the
// Worker shapes this way (`mcp: false` plus a render `mode`).
const sameOriginWorker = () => Boolean(S.host?.worker);
const cloudOn = () => Boolean(S.cloud.url) || sameOriginWorker();
// the host is what a person recognises; the full url belongs in Settings, not in a banner
const hostOf = (u) => { try { return new URL(u).host; } catch { return String(u || ''); } };
// What the Worker says about the runner on the owner's machine: 'na' when this deployment does not
// use one (or health is not known), otherwise online, offline, or never (no ping ever arrived).
function runnerState(h) {
  const r = h?.ok && h.mode === 'runner' ? h.runner : null;
  if (!r) return 'na';
  if (r.online) return 'online';
  return r.lastSeenAt ? 'offline' : 'never';
}
const fmtClock = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso || '').slice(11, 19);
  return d.toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit', second: '2-digit'});
};
const fmtWhen = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16).replace('T', ' ');
  try {
    return d.toLocaleString(lang() === 'ar' ? 'ar-EG' : 'en-GB', {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'});
  } catch { return d.toISOString().slice(0, 16).replace('T', ' '); }
};

const api = async (path, opts, method = 'POST') => {
  const base = sameOriginWorker() ? '' : cloudOn() ? S.cloud.url : '';
  const headers = {};
  if (cloudOn() && S.cloud.password) headers['x-app-password'] = S.cloud.password;
  const init = opts
    ? {method, headers: {...headers, 'content-type': 'application/json'}, body: JSON.stringify(opts)}
    : {headers};
  let r;
  try { r = await fetch(base + path, init); }
  catch (e) { return {status: 0, body: {ok: false, error: {code: 'NETWORK', message: String(e?.message || e)}}}; }
  const j = await r.json().catch(() => ({}));
  // 401 on the local server means the session expired: one toast, then the login page.
  // In cloud mode a 401 is a wrong deployment password, not an expired session.
  if (r.status === 401 && !cloudOn()) sessionExpired();
  return {status: r.status, body: j};
};

const RATIOS = ['9x16', '16x9', '1x1', '4x5'];
const L = (k, v) => t(k, v);
const RATIO_LABEL = new Proxy({}, {get: (_, k) => (typeof k === 'string' ? L('ratio.' + k) : undefined)});
const SCENE_TYPES = new Proxy({}, {get: (_, k) => (typeof k === 'string' ? L('stype.' + k) : undefined), ownKeys: () => ['title', 'text', 'bullets', 'outro'], getOwnPropertyDescriptor: () => ({enumerable: true, configurable: true})});
const RATIO_KEY = {'9x16': '9:16', '16x9': '16:9', '1x1': '1:1', '4x5': '4:5'};
const SCENE_GLYPH = {title: 'T', text: '≡', bullets: '•', outro: '■'};

function blankTimeline() {
  return {
    meta: {title: L('new.title'), lang: lang(), dir: lang() === 'ar' ? 'rtl' : 'ltr', fps: 30},
    theme: {...DEFAULT_THEME},
    scenes: [
      {id: 's1', type: 'title', durationSec: 3, kicker: '', text: L('new.s1')},
      {id: 's2', type: 'text', durationSec: 4, kicker: '', text: L('new.s2')},
      {id: 's3', type: 'outro', durationSec: 3, kicker: '', text: L('new.s3')},
    ],
  };
}

const S = {
  route: location.hash.replace('#', '') || '/home',
  projectId: null,
  projectName: L('new.title'),
  tl: blankTimeline(),
  sel: 0,
  scrub: 0,
  benchTab: 'scene',
  ratio: '9x16',
  worker: {alive: false},
  tasks: [],
  projects: [],
  msg: null,
  problems: [],
  dirty: false,
  activeTask: null,
  cloud: loadCloud(),
  cloudDraft: loadCloud(),
  health: null,
  setup: null,
  blobs: {},
  tools: {loading: false, err: null, data: null, q: '', kind: 'all', open: {}},
  menu: false,
  session: null,
  mcp: null,
  confirm: null,
  pmenu: null,
};

window.addEventListener('hashchange', () => {
  S.route = location.hash.replace('#', '') || '/home';
  S.msg = null; S.menu = false; S.pmenu = null;
  render();
  // the projects page is a list of what is on disk, so it re-reads when it opens
  if (S.route === '/projects') refreshState().then(render);
});

// A cloud run is shown as a task so the run log keeps one shape in both modes.
// Nothing is invented: a run without video bytes in R2 has no video here.
const RUN_STATE = {queued: 'queued', dispatched: 'dispatched', running: 'running', done: 'done', failed: 'failed', stopped: 'stopped'};
function runToTask(r) {
  return {
    id: r.id, state: RUN_STATE[r.status] || r.status, progress: Number(r.progress) || 0,
    ratio: r.ratio, projectName: r.project_name || '', createdAt: r.created_at,
    renderSeconds: r.render_seconds ?? null, bytes: r.bytes ?? null,
    error: r.error_code ? {code: r.error_code, message: r.error_message || ''} : null,
    dispatch: r.dispatch || null,
    videoUrl: null, hasVideo: Boolean(r.video_key),
  };
}

async function refreshState() {
  if (cloudOn()) {
    const [p, r, h] = await Promise.all([api('/api/projects'), api('/api/runs'), api('/api/health')]);
    if (p.body.ok) S.projects = (p.body.projects || []).map((x) => ({id: x.id, name: x.name, runs: x.runs || 0, updatedAt: x.updatedAt}));
    if (r.body.ok) S.tasks = (r.body.runs || []).map(runToTask);
    S.health = h.body?.ok ? h.body : {ok: false, gate: null};
    S.worker = {alive: Boolean(h.body?.ok), cloud: true, pid: null};
    S.mcp = h.body?.mcp === true;
    return;
  }
  const {body} = await api('/api/state');
  if (body.mcp !== undefined) S.mcp = body.mcp === true;
  if (body.worker) S.worker = body.worker;
  if (body.tasks) S.tasks = body.tasks;
  if (body.projects) S.projects = body.projects;
}

async function loadSetup() {
  if (!cloudOn()) { S.setup = null; render(); return; }
  if (S.setupLoading) return;
  S.setupLoading = true;
  const {status, body} = await api('/api/setup');
  S.setupLoading = false;
  S.setup = body.ok ? body : {error: status === 401 ? L('err.pw') : (body.error || L('err.setup'))};
  render();
}
setInterval(async () => {
  if (S.route === '/tasks' || S.activeTask) { await refreshState(); render(); }
}, 3000);

const totalSec = () => S.tl.scenes.reduce((a, s) => a + (Number(s.durationSec) || 0), 0);
const sceneAt = (t) => {
  let acc = 0;
  for (let i = 0; i < S.tl.scenes.length; i++) {
    const d = Number(S.tl.scenes[i].durationSec) || 0;
    if (t < acc + d) return {i, local: t - acc};
    acc += d;
  }
  return {i: S.tl.scenes.length - 1, local: 0};
};
const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const frames = () => Math.round(totalSec() * (S.tl.meta.fps || 30));

// ---------- toast + session ----------
// The toast lives on <body>, not inside #app, so a re-render never eats it.
let toastT = 0;
function showToast(text) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => el.classList.remove('show'), 2600);
}

let leaving = false;
function sessionExpired() {
  if (leaving) return;
  leaving = true;
  showToast(L('m.session'));
  setTimeout(() => { location.href = '/login.html'; }, 1400);
}

async function loadSession() {
  const {body} = await api('/api/session');
  S.session = body?.ok ? body : null;
  render();
}
// The logout button only exists where a session exists: open mode has none to end.
const canLogout = () => Boolean(S.session) && S.session.auth !== 'open';

async function doLogout() {
  S.menu = false;
  render();
  await api('/api/logout', {});
  location.href = '/login.html';
}

// ---------- confirm dialog ----------
// One dialog for every destructive action: bottom sheet on a phone, centred card
// on a wider screen, flat scrim (no blur), focus starts on Cancel, Esc cancels,
// and Tab stays inside. Nothing destructive happens until the second button.
function askConfirm({title, body, ok, danger = false, field = null, run}) {
  S.confirm = {title, body, ok, danger, field, run};
  render();
  const f = document.querySelector('.cdlg input');
  if (f) { f.focus(); if (f.select) f.select(); return; }
  const c = document.querySelector('.cdlg [data-cd="cancel"]');
  if (c) c.focus();
}
function closeConfirm() {
  S.confirm = null;
  render();
}
function confirmHtml() {
  const c = S.confirm;
  if (!c) return '';
  return `
  <div class="scrim" data-cd="cancel"></div>
  <div class="cdlg" role="dialog" aria-modal="true" aria-labelledby="cdTitle" aria-describedby="cdBody">
    <h4 id="cdTitle">${esc(c.title)}</h4>
    ${c.body ? `<p id="cdBody">${esc(c.body)}</p>` : ''}
    ${c.field ? `<label class="cdfield"><span>${esc(c.field.label)}</span><input type="text" maxlength="120" value="${esc(c.field.value || '')}"></label>` : ''}
    <div class="cdrow">
      <button class="btn ghost" data-cd="cancel">${L('cf.cancel')}</button>
      <button class="btn ${c.danger ? 'danger-solid' : ''}" data-cd="ok">${esc(c.ok)}</button>
    </div>
  </div>`;
}
function trapTab(e) {
  const box = document.querySelector('.cdlg');
  if (!box) return;
  const items = [...box.querySelectorAll('button')].filter((b) => b.offsetParent !== null);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

// ---------- shell: top bar + bottom tabs ----------
function topBar() {
  const w = S.worker;
  const busy = S.tasks.some((t) => t.state === 'running');
  const cloud = cloudOn();
  const cloudOk = cloud && S.health?.ok;
  const up = cloud ? cloudOk : w.alive;
  const lampCls = up ? (busy || (cloud && ['offline', 'never'].includes(runnerState(S.health))) ? 'lamp warn' : 'lamp ok') : 'lamp';
  const rs = cloud ? runnerState(S.health) : 'na';
  const lampTxt = cloud
    ? (cloudOk ? (rs === 'offline' || rs === 'never' ? t('lamp.runner.off') : busy ? t('lamp.cloud.busy') : t('lamp.cloud.on')) : t('lamp.cloud.off'))
    : (w.alive ? (busy ? t('lamp.worker.busy') : t('lamp.worker.on')) : t('lamp.worker.off'));
  const menu = S.menu
    ? `<div class="menu" id="appMenu" role="menu">
        <a class="mi" role="menuitem" href="#/settings">${t('settings.tools')}</a>
        ${canLogout() ? `<button class="mi" role="menuitem" data-act="logout">${t('menu.logout')}</button>` : ''}
      </div>`
    : '';
  return `<header class="top"><h1>${t('app.name')}</h1><span class="s">${lampTxt}</span><span class="${lampCls}" role="img" aria-label="${lampTxt}"></span>
    <button class="morebtn" id="more" aria-haspopup="menu" aria-expanded="${S.menu ? 'true' : 'false'}" aria-label="${t('menu.more')}" title="${t('menu.more')}">...</button>
    ${menu}</header>`;
}
function bottomTabs() {
  const r = S.route;
  const cur = r === '/setup' ? '/settings' : r === '/editor' ? '/home' : r;
  const items = [['/home', '\u2302', t('nav.home')], ['/projects', '\u2630', t('nav.projects')], ['/tasks', '\u23F1', t('nav.tasks')], ['/settings', '\u2699', t('nav.settings')]];
  return `<nav class="tabs" aria-label="${t('app.name')}">${items.map(([h, g, l]) => `<a href="#${h}" class="${cur === h ? 'on' : ''}"><b aria-hidden="true">${g}</b>${l}</a>`).join('')}</nav>`;
}

// ---------- film strip ----------
function strip() {
  const running = S.tasks.some((t) => t.state === 'running');
  const edge = () => `<span class="edge-flat ${running ? 'flow' : ''}" aria-hidden="true"></span>`;
  const cells = S.tl.scenes.map((sc, i) => `
    ${i ? edge() : ''}
    <div class="cell-wrap">
      <div class="frame-cell ${i === S.sel ? 'sel' : ''}" data-scene="${i}">
        <span class="port pin"></span><span class="port pout"></span>
        <span class="nlamp ${sc.text || (sc.items || []).length ? 'ok' : ''}"></span>
        <span class="ftag" data-type="${esc(sc.type)}"><i>${SCENE_GLYPH[sc.type] || '?'}</i></span>
        <span class="fno">${String(i + 1).padStart(2, '0')}</span>
        <span class="fk">${esc(sc.kicker || SCENE_TYPES[sc.type] || '')}</span>
        <span class="ft">${esc(sc.type === 'bullets' ? (sc.items || []).join(' · ') : (sc.text || ''))}</span>
        <span class="fd">${sc.durationSec || 0}${L('unit.sec')} · ${SCENE_TYPES[sc.type] || sc.type}</span>
        <span class="fcode">35MM ▸ SC ${String(i + 1).padStart(2, '0')}</span>
      </div>
    </div>`).join('');
  return `
  <div class="strip-wrap">
    <div class="strip">
      ${cells}
      <div class="cell-wrap">
        <button class="frame-add" data-act="add-scene" title="${L('add.scene')}">+</button>
      </div>
    </div>
    <div class="counters">
      <span class="cnt">${L('cnt.scenes')} <span class="odo">${String(S.tl.scenes.length).padStart(2, '0')}</span></span>
      <span class="cnt">${L('cnt.dur')} <span class="odo">${fmt(totalSec())}</span></span>
      <span class="cnt">${L('cnt.frames')} <span class="odo">${String(frames()).padStart(4, '0')}</span></span>
      <span class="cnt">${L('cnt.preview')} <span class="odo wide">${RATIO_LABEL[S.ratio]}</span></span>
      <span class="cnt latin">FT ${Math.round(totalSec() * 1.5)}+${Math.round((totalSec() % 1) * 24)}FR</span>
      ${S.dirty ? `<span class="cnt dirty">${L('cnt.dirty')}</span>` : ''}
    </div>
  </div>`;
}

// ---------- inspection gate ----------
function gate() {
  const sc = S.tl.scenes[S.sel];
  const th = S.tl.theme;
  const cls = S.ratio === '9x16' ? 'tall' : S.ratio === '1x1' ? 'sq' : S.ratio === '4x5' ? 'w45' : '';
  const titleSize = S.ratio === '9x16' ? 30 : S.ratio === '16x9' ? 34 : 26;
  const bodySize = S.ratio === '9x16' ? 19 : S.ratio === '16x9' ? 21 : 17;
  const mainSize = sc && (sc.type === 'title' || sc.type === 'outro') ? titleSize : bodySize;
  const body = sc ? `
    ${sc.kicker ? `<div class="pv-kicker" style="font-size:${bodySize - 4}px;color:${th.accent}">${esc(sc.kicker)}</div>` : ''}
    ${sc.type === 'bullets'
      ? (sc.items || []).map((it) => `<div class="pv-item" style="font-size:${bodySize - 2}px;color:${th.text};border-color:${th.accent}">${esc(it)}</div>`).join('')
      : `<div class="pv-text" style="font-size:${mainSize}px;color:${th.text}">${esc(sc.textByRatio?.[RATIO_KEY[S.ratio]] || sc.text || '')}</div>`}
  ` : `<div class="pv-text">${L('pv.empty')}</div>`;
  const fr = Math.round((S.scrub % 1) * (S.tl.meta.fps || 30));
  const led = `00:0${Math.floor(S.scrub / 60)}:${String(Math.floor(S.scrub % 60)).padStart(2, '0')}:${String(fr).padStart(2, '0')}`;
  return `
  <div class="gate">
    <div class="gate-head"><span class="dot"></span><span class="nodechip">NODE · SC ${String(S.sel + 1).padStart(2, '0')}</span>${L('gate.head')}<span class="ledtc">${led}</span></div>
    <div class="gate-view">
      <div class="screen-mount">
        <div class="screen ${cls}" lang="ar" dir="rtl" style="background:${th.bg1}">
          ${body}
          <span class="approx">${L('pv.approx')}</span>
        </div>
      </div>
    </div>
    <div class="transport">
      <svg class="dial" data-act="dial" title="${L('dial.title')}" viewBox="0 0 60 60" role="button">
        <circle cx="30" cy="30" r="27" class="dial-body"/>
        <circle cx="30" cy="30" r="21" class="dial-ring"/>
        ${Array.from({length: 12}, (_, i) => {
          const a = (i * 30 - 90) * Math.PI / 180;
          const x1 = 30 + 17 * Math.cos(a), y1 = 30 + 17 * Math.sin(a);
          const x2 = 30 + 21 * Math.cos(a), y2 = 30 + 21 * Math.sin(a);
          return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" class="dial-tick"/>`;
        }).join('')}
        <line x1="30" y1="30" x2="44" y2="16" class="dial-needle" transform="rotate(${(totalSec() ? (S.scrub / totalSec()) * 270 : 0).toFixed(1)} 30 30)"/>
        <circle cx="30" cy="30" r="3" class="dial-hub"/>
      </svg>
      <input type="range" min="0" max="${totalSec()}" step="0.1" value="${S.scrub}" data-input="scrub">
      <div class="tc">${fmt(S.scrub)} / ${fmt(totalSec())}</div>
    </div>
  </div>`;
}

// ---------- properties bench ----------
function bench() {
  const sc = S.tl.scenes[S.sel];
  const seg = RATIOS.map((r) => `<button class="${S.ratio === r ? 'on' : ''}" data-ratio="${r}">${RATIO_LABEL[r]}</button>`).join('');
  const tab = S.benchTab || 'scene';
  const TABS = [['scene', t('tab.scene')], ['project', t('tab.project')], ['export', t('tab.export')], ['log', t('tab.log')], ['json', t('tab.json')]];
  const tabs = TABS.map(([k, l]) => `<button class="btab ${tab === k ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('');

  const projectPanel = `
    <div class="plate">
      <h3>${L('proj.h')}</h3>
      <div class="field"><label>${L('f.name')}</label><input type="text" value="${esc(S.tl.meta.title)}" data-meta="title" maxlength="120"></div>
      <div class="row">
        <div class="field"><label>${L('f.fps')}</label><input type="number" min="1" max="60" step="1" value="${S.tl.meta.fps}" data-meta="fps"></div>
        <div class="field"><label>${L('f.dir')}</label><select data-meta="dir"><option value="rtl" ${S.tl.meta.dir !== 'ltr' ? 'selected' : ''}>${L('dir.rtl')}</option><option value="ltr" ${S.tl.meta.dir === 'ltr' ? 'selected' : ''}>${L('dir.ltr')}</option></select></div>
      </div>
      <div class="row">
        <button class="btn ghost small" data-act="save">${t('btn.save')}</button>
        <button class="btn ghost small" data-act="new">${t('btn.new')}</button>
      </div>
    </div>`;

  const scenePanel = sc ? `
    <div class="plate">
      <h3>${L('scene.h')} ${String(S.sel + 1).padStart(2, '0')} <span class="nodeid">NODE · S${String(S.sel + 1).padStart(2, '0')}</span></h3>
      <div class="field"><label>${L('f.type')}</label>
        <select data-field="type">${Object.entries(SCENE_TYPES).map(([k, v]) => `<option value="${k}" ${sc.type === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      </div>
      <div class="row">
        <div class="field"><label>${L('f.dur')}</label><input type="number" min="0.5" max="60" step="0.5" value="${sc.durationSec}" data-field="durationSec"></div>
        <div class="field"><label>${L('f.kicker')}</label><input type="text" value="${esc(sc.kicker || '')}" data-field="kicker" maxlength="40"></div>
      </div>
      ${sc.type === 'bullets'
        ? `<div class="field"><label>${L('f.items')}</label><textarea data-field="items">${esc((sc.items || []).join('\n'))}</textarea></div>`
        : `<div class="field"><label>${L('f.text')}</label><textarea data-field="text">${esc(sc.text || '')}</textarea></div>
           <div class="field"><label>${L('f.textRatio', {ratio: RATIO_LABEL[S.ratio]})}</label><textarea data-field="textByRatio" placeholder="${L('f.textRatioPh')}">${esc(sc.textByRatio?.[RATIO_KEY[S.ratio]] || '')}</textarea></div>`}
      <div class="row">
        <button class="btn ghost small" data-act="dup-scene">${t('btn.dup')}</button>
        <button class="btn ghost small" data-act="del-scene">${t('btn.del')}</button>
      </div>
    </div>` : `<div class="plate"><h3>${L('scene.h')}</h3><p style="font-size:12px;color:var(--bone-2)">${L('pv.empty')}.</p></div>`;

  const exportPanel = `
    <div class="plate">
      <h3>${L('exp.h')}</h3>
      <div class="field"><label>${L('f.size')}</label><div class="seg">${seg}</div></div>
      <button class="btn" data-act="export">${t('btn.render')}</button>
      ${cloudOn()
        ? `<p class="hint">${L('exp.cloud')}</p>`
        : S.worker.alive ? '' : `<p class="hint">${L('exp.local')}</p>`}
    </div>`;

  const logPanel = `
    <div class="plate logplate">
      <h3>${L('log.h')}</h3>
      ${S.tasks.length ? S.tasks.slice(0, 6).map((t) => `<div class="logrow"><span class="nlamp ${t.state === 'done' ? 'ok' : t.state === 'running' ? 'run' : t.state === 'failed' ? 'bad' : ''}"></span><span class="logt">${esc(t.projectName || t.id)}</span><span class="logs">${stateLabel(t.state)}</span></div>`).join('') : `<div class="logrow empty">${L('log.empty')}</div>`}
    </div>`;

  const jsonPanel = `
    <div class="plate">
      <h3>${L('json.h')} <span class="json-tag">JSON</span></h3>
      <pre class="jsonbox" dir="ltr">${esc(JSON.stringify(S.tl.scenes[S.sel] || {}, null, 2))}</pre>
    </div>`;

  const panel = tab === 'project' ? projectPanel : tab === 'export' ? exportPanel : tab === 'log' ? logPanel : tab === 'json' ? jsonPanel : scenePanel;
  return `<div class="bench"><div class="btabs">${tabs}</div>${panel}</div>`;
}

// ---------- ribbons ----------
function ribbons() {
  const tot = totalSec() || 1;
  const pics = S.tl.scenes.map((sc, i) => `<div class="clip pic ${i === S.sel ? 'sel' : ''}" data-scene="${i}" style="width:${Math.max(6, (sc.durationSec / tot) * 100)}%">${i + 1}</div>`).join('');
  const tits = S.tl.scenes.map((sc, i) => `<div class="clip tit ${i === S.sel ? 'sel' : ''}" data-scene="${i}" style="width:${Math.max(6, (sc.durationSec / tot) * 100)}%">${esc((sc.text || (sc.items || [])[0] || '').slice(0, 18))}</div>`).join('');
  const secs = Math.max(1, Math.ceil(tot));
  const rulerTicks = Array.from({length: secs * 10 + 1}, (_, i) => {
    const pct = (i / (secs * 10)) * 100;
    const big = i % 10 === 0;
    return `<line x1="${pct}" y1="${big ? 0 : 6}" x2="${pct}" y2="12" class="${big ? 'rt-big' : 'rt'}" vector-effect="non-scaling-stroke"/>`;
  }).join('');
  const rulerNums = Array.from({length: Math.floor(secs / 5) + 1}, (_, i) =>
    `<span class="rnum" style="right:${(i * 5 / secs) * 100}%">${i * 5}</span>`).join('');
  const ph = Math.min(100, (S.scrub / tot) * 100);
  return `
  <div class="ribbons">
    <div class="ruler">
      <span class="rl"></span>
      <div class="ruler-track">
        <svg width="100%" height="12" viewBox="0 0 100 12" preserveAspectRatio="none" aria-hidden="true" style="transform:scaleX(-1)">${rulerTicks}</svg>
        ${rulerNums}
        <div class="playhead" style="right:${ph.toFixed(2)}%"><i></i></div>
      </div>
    </div>
    <div class="ribbon"><span class="rl">${L('rb.pic')}<i>PICTURE</i></span><div class="rtrack">${pics}</div></div>
    <div class="ribbon"><span class="rl">${L('rb.tit')}<i>TITLES</i></span><div class="rtrack">${tits}</div></div>
    <div class="ribbon"><span class="rl">${L('rb.snd')}<i>SOUND</i></span><div class="rtrack"><div class="clip empty">${L('rb.sndEmpty')}</div></div></div>
  </div>`;
}

function banner() {
  if (!S.msg && !S.problems.length) return '';
  const cls = S.msg?.kind === 'err' ? 'err' : S.msg?.kind === 'ok' ? 'okb' : 'note';
  const probs = S.problems.length
    ? `<ul class="problems">${S.problems.map((p) => `<li><code>${esc(p.field || '')}</code> ${esc(p.message)}</li>`).join('')}</ul>` : '';
  return `<div class="banner ${cls}">${esc(S.msg?.text || '')}${probs}</div>`;
}

// ---------- pages ----------
function editorPage() {
  return strip() + banner() + `<div class="deck">${gate()}${bench()}</div>` + ribbons();
}

function homePage() {
  const done = S.tasks.filter((x) => x.state === 'done').length;
  const failed = S.tasks.filter((x) => x.state === 'failed').length;
  return `<div class="page"><h2>${t('page.home')}</h2>${banner()}
    <div class="stat">
      <div class="node"><div class="bd"><div class="n mono">${S.projects.length}</div><div class="s">${t('nav.projects')}</div></div></div>
      <div class="node"><div class="bd"><div class="n mono">${done}</div><div class="s">${t('home.done')}</div></div></div>
    </div>
    ${failed ? `<div class="warnbox"><b>${failed}</b> ${t('home.failed')}</div>` : ''}
    <a class="btn wide" href="#/editor" style="display:grid;place-items:center;text-decoration:none">${t('home.open')}</a>
    <a class="btn ghost wide" href="/canvas/" style="display:grid;place-items:center;text-decoration:none">${t('home.canvas')}</a>
  </div>`;
}

function projectsPage() {
  const list = S.projects.length ? S.projects.map((p) => `
    <div class="card runnode prow">
      <span class="nodechip">PRJ · ${esc(String(p.id).slice(-4))}</span>
      <div class="grow"><div class="t">${esc(p.name)}</div><div class="s">${p.scenes != null ? L('pl.scenes', {n: p.scenes}) : L('pl.runs', {n: p.runs || 0})} · ${L('pl.last')} ${esc(fmtWhen(p.updatedAt))}</div></div>
      <button class="btn ghost small" data-open="${p.id}">${t('btn.open')}</button>
      <button class="kebab" data-pmenu="${esc(p.id)}" aria-haspopup="menu" aria-expanded="${S.pmenu === p.id ? 'true' : 'false'}" aria-label="${L('prj.menu')}" title="${L('prj.menu')}">⋯</button>
      ${S.pmenu === p.id ? `<div class="pmenu" role="menu">
        <button class="mi" role="menuitem" data-pact="rename" data-id="${esc(p.id)}">${L('prj.rename')}</button>
        <button class="mi" role="menuitem" data-pact="dup" data-id="${esc(p.id)}">${L('prj.dup')}</button>
        <button class="mi danger" role="menuitem" data-pact="del" data-id="${esc(p.id)}">${L('prj.del')}</button>
      </div>` : ''}
    </div>`).join('') : `
    <div class="plate empty">
      <h3>${L('prj.empty.t')}</h3>
      <p class="hint">${L('prj.empty.b')}</p>
      <button class="btn" data-act="new-open">${L('prj.empty.ok')}</button>
    </div>`;
  return `<div class="page"><h2>${t('page.projects')}</h2>${banner()}${list}</div>`;
}

const stateLabel = (s) => t(`state.${s}`);
function tasksPage() {
  const w = S.worker;
  const rs = cloudOn() ? runnerState(S.health) : 'na';
  const runnerNote = rs === 'offline' ? ' ' + L('b.runnerOff', {when: fmtClock(S.health.runner.lastSeenAt)}) : rs === 'never' ? ' ' + L('b.runnerNever') : '';
  const bannerCls = cloudOn() ? (!S.health?.ok ? 'note' : rs === 'offline' || rs === 'never' ? 'warnb' : 'okb') : (w.alive ? 'okb' : 'note');
  const wtxt = cloudOn()
    ? (S.health?.ok
        ? `${L('b.cloudOn', {url: hostOf(S.cloud.url)})}${S.health.gate ? L('b.gateOn') : L('b.gateOff')}${runnerNote}`
        : L('b.cloudOff'))
    : (w.alive ? L('b.workerOn', {pid: w.pid}) : L('b.workerOff'));

  const rows = S.tasks.slice(0, 8);
  const maxDur = Math.max(1, ...rows.map((t) => t.renderSeconds || (t.state === 'running' ? Math.max(1, (t.progress || 0) / 100 * 8) : 1)));
  const timeline = rows.length ? `
    <div class="plate runstrip">
      <h3>${L('rl.h')} <span class="json-tag">RUN LOG</span></h3>
      <div class="rungrid">
        ${rows.map((t) => {
          const dur = t.renderSeconds != null ? t.renderSeconds : (t.state === 'running' ? Math.max(1, (t.progress || 0) / 100 * maxDur) : 1);
          const wpc = Math.max(3, Math.min(100, (dur / maxDur) * 100));
          const label = t.renderSeconds != null ? `${t.renderSeconds}${L('unit.sec')}` : (t.state === 'running' ? `${t.progress || 0}%` : '—');
          return `<div class="runrow">
            <span class="rl2">${esc(fmtClock(t.createdAt))}</span>
            <span class="runbar-wrap"><i class="runbar ${t.state}" style="width:${wpc.toFixed(1)}%"></i></span>
            <span class="rdur">${label}</span>
            <span class="nlamp ${t.state === 'done' ? 'ok' : t.state === 'running' ? 'run' : t.state === 'failed' ? 'bad' : ''}"></span>
          </div>`;
        }).join('')}
      </div>
    </div>` : '';

  const list = S.tasks.length ? S.tasks.map((t, i) => `
    ${i ? '<div class="vedge"><svg viewBox="0 0 20 26" width="20" height="26" aria-hidden="true"><path d="M10 0 V15"/><path d="M5 11 L10 17 L15 11"/></svg></div>' : ''}
    <div class="card runnode ${t.state}">
      <span class="nodechip">RUN · ${esc(String(t.id).slice(-4))}</span>
      <div class="grow">
        <div class="t">${esc(t.projectName || t.id)} <span class="badge ${t.state}">${stateLabel(t.state)}</span></div>
        <div class="s">${t.id} · ${RATIO_LABEL[t.ratio] || t.ratio} · ${esc(fmtWhen(t.createdAt))}${t.renderSeconds != null ? ` · ${L('tk.render')} ${t.renderSeconds}${L('unit.sec')}` : ''}${t.bytes ? ` · ${Math.round(t.bytes / 1024)} ${L('unit.kb')}` : ''}</div>
        ${t.state === 'running' ? `<div class="meter"><i style="width:${t.progress}%"></i></div>` : ''}
        ${t.error ? `<div class="errtext">${esc(t.error.code)}: ${esc(t.error.message)}</div>` : ''}
        ${t.dispatch && t.dispatch !== 'dispatched' && t.state === 'queued' ? `<div class="errtext">${esc(t.dispatch)}</div>` : ''}
      </div>
      ${t.videoUrl ? `<video class="player" controls preload="metadata" src="${t.videoUrl}"></video>` : ''}
      ${!t.videoUrl && t.hasVideo ? (S.blobs[t.id] ? `<video class="player" controls preload="metadata" src="${S.blobs[t.id]}"></video>` : `<button class="btn ghost small" data-video="${t.id}">${L('btn.video')}</button>`) : ''}
    </div>`).join('') : `<div class="card"><div class="grow">${L('tk.none')}</div></div>`;

  return `<div class="page"><h2>${L('page.tasks')}</h2><div class="banner ${bannerCls}">${esc(wtxt)}</div>${timeline}<div class="runflow">${list}</div></div>`;
}

// ---------- setup checklist (cloud) ----------
function connPanel() {
  const h = S.health || {};
  const state = !cloudOn()
    ? t('settings.onLocal')
    : (h.ok
        ? t('settings.connectedTo', {url: S.cloud.url}) + ' · ' + (h.gate ? t('settings.gateLocked') : t('settings.gateOpen'))
        : t('settings.unreachable', {url: S.cloud.url}));
  return `
    <div class="plate conn">
      <h3>${t('settings.connection')} <span class="nodechip">API</span></h3>
      <div class="field"><label>${t('settings.apiUrl')}</label><input type="text" dir="ltr" placeholder="https://your-worker.workers.dev" value="${esc(S.cloudDraft.url)}" data-cloud="url"></div>
      <div class="field"><label>${t('settings.password')}</label><input type="password" dir="ltr" autocomplete="off" value="${esc(S.cloudDraft.password)}" data-cloud="password"></div>
      <p class="hint">${t('settings.sessionsNote')}</p>
      <div class="row">
        <button class="btn small" data-act="cloud-save">${t('btn.connect')}</button>
        <button class="btn ghost small" data-act="cloud-clear">${t('btn.local')}</button>
      </div>
      <p class="hint">${state}</p>
      <p class="hint">${t('settings.storageNote')}</p>
    </div>`;
}

function languagePanel() {
  const seg = LANGS.map((l) => `<button class="${lang() === l.code ? 'on' : ''}" data-lang="${l.code}">${l.label}</button>`).join('');
  return `
    <div class="plate">
      <h3>${t('settings.language')}</h3>
      <div class="seg langseg">${seg}</div>
      <p class="hint">${t('settings.language.note')}</p>
    </div>`;
}

// ---------- agent tools (MCP) ----------
// The list is the server's own answer to GET /api/mcp/tools: nothing here is a
// hand-written copy of the registry. Arabic titles come from TOOL_AR by tool
// name and fall back to the registry title for a tool the map does not know.
const TOUCH_ORDER = ['projects', 'nodes', 'wires', 'params', 'settings', 'assets', 'runs', 'video'];
const KIND_GLYPH = {read: '\u25CD', write: '\u270E', render: '\u25B6', output: '\u21E9'};
const TOOL_AR = {
  projects_list: 'عرض المشاريع',
  projects_get: 'قراءة مشروع',
  projects_create: 'إنشاء مشروع',
  projects_duplicate: 'نسخ مشروع',
  projects_delete: 'حذف مشروع',
  projects_export: 'تصدير مشروع',
  projects_import: 'استيراد مشروع',
  nodes_list: 'عرض العقد',
  nodes_types: 'أنواع العقد وحالتها',
  nodes_create: 'إضافة عقدة',
  nodes_update: 'تعديل عقدة',
  nodes_delete: 'حذف عقدة',
  nodes_move: 'ترتيب عقدة',
  wires_list: 'عرض الوصلات',
  wires_connect: 'توصيل عقدتين',
  wires_disconnect: 'فصل عقدتين',
  node_params_get: 'قراءة بارامترات العقدة',
  node_params_set: 'تعديل بارامترات العقدة',
  project_settings_get: 'قراءة إعدادات المشروع',
  project_settings_set: 'تعديل إعدادات المشروع',
  validate_timeline: 'فحص المشروع',
  assets_upload_begin: 'بدء رفع ملف',
  assets_upload_confirm: 'تأكيد رفع ملف',
  assets_list: 'عرض الملفات',
  pipeline_run: 'رندر مشروع',
  node_run: 'تشغيل عقدة',
  run_status: 'حالة التشغيل',
  run_progress: 'تقدّم التشغيل',
  run_cancel: 'إلغاء تشغيل',
  run_video: 'رابط الفيديو',
  run_frames: 'صور من التشغيل',
  runs_list: 'عرض التشغيلات',
};

async function loadTools(force = false) {
  if (S.tools.loading) return;
  if (S.tools.data && !force) return;
  S.tools.loading = true;
  S.tools.err = null;
  if (force) S.tools.data = null;
  const {status, body} = await api('/api/mcp/tools');
  S.tools.loading = false;
  if (body && body.ok && Array.isArray(body.tools)) {
    S.tools.data = {tools: body.tools, counters: body.counters || {}, caps: body.caps || {}};
  } else {
    S.tools.err = status === 401 ? L('err.pw') : (body?.error?.message || L('tools.error'));
  }
  if (S.route === '/settings' || S.route === '/setup') render();
}

const toolTitle = (tool) => (lang() === 'ar' ? (TOOL_AR[tool.name] || tool.title) : tool.title);
const kindLabel = (tool) => (tool.destructive ? L('kind.destructive') : L('kind.' + tool.kind));

function toolMatches(tool) {
  const f = S.tools.kind;
  if (f === 'read' && tool.kind !== 'read') return false;
  if (f === 'write' && !(tool.kind === 'write' && !tool.destructive)) return false;
  if (f === 'run' && !(tool.kind === 'render' || tool.kind === 'output')) return false;
  if (f === 'destructive' && !tool.destructive) return false;
  const q = S.tools.q.trim().toLowerCase();
  if (!q) return true;
  return [tool.name, tool.title, toolTitle(tool), tool.description, tool.effect].join(' ').toLowerCase().includes(q);
}

function toolCard(tool) {
  const open = Boolean(S.tools.open[tool.name]);
  const inputs = tool.inputs || [];
  // The number comes from the server's own caps, never typed in here.
  const caps = S.tools.data?.caps || {};
  const capLine = tool.cap === 'render' ? L('tools.cap.render', {n: caps.render ?? '—'})
    : tool.cap === 'write' ? L('tools.cap.write', {n: caps.write ?? '—'})
      : L('tools.cap.total', {n: caps.total ?? '—'});
  return `
  <div class="tcard ${open ? 'open' : ''}">
    <button class="thit" data-tool="${esc(tool.name)}" aria-expanded="${open ? 'true' : 'false'}">
      <span class="tic" data-kind="${esc(tool.destructive ? 'destructive' : tool.kind)}" aria-hidden="true">${KIND_GLYPH[tool.kind] || '·'}</span>
      <span class="tmain">
        <span class="tname">${esc(toolTitle(tool))}</span>
        <span class="tmono" dir="ltr">${esc(tool.name)}</span>
        <span class="tdesc">${esc(tool.description || '')}</span>
      </span>
      <span class="tchip${tool.destructive ? ' bad' : ''}">${esc(kindLabel(tool))}</span>
    </button>
    ${open ? `<div class="topen">
      <div class="trow"><span class="tk">${L('tools.effect')}</span><span class="tv">${esc(tool.effect || '—')}</span></div>
      <div class="trow"><span class="tk">${L('tools.scope')}</span><span class="tv mono" dir="ltr">${esc(tool.scope)}</span></div>
      <div class="trow"><span class="tk">${L('tools.inputs')}</span><span class="tv">${inputs.length ? '' : L('tools.noInputs')}</span></div>
      ${inputs.length ? `<ul class="tin">${inputs.map((i) => `<li><span class="mono" dir="ltr">${esc(i.name)}</span><span class="ttype mono">${esc(i.type)}</span>${i.required ? `<span class="tchip req">${L('tools.required')}</span>` : ''}</li>`).join('')}</ul>` : ''}
      <div class="trow"><span class="tk">CAP</span><span class="tv">${esc(capLine)}</span></div>
    </div>` : ''}
  </div>`;
}

function toolsListHtml() {
  const d = S.tools.data;
  if (!d) return '';
  const shown = d.tools.filter(toolMatches);
  if (!shown.length) return `<p class="hint">${L('tools.empty')}</p>`;
  const groups = TOUCH_ORDER.map((k) => [k, shown.filter((x) => (x.touches || [])[0] === k)]).filter(([, list]) => list.length);
  const rest = shown.filter((x) => !TOUCH_ORDER.includes((x.touches || [])[0]));
  if (rest.length) groups.push(['', rest]);
  return groups.map(([k, list]) => `
    <div class="tgroup">
      <div class="tgh"><span>${k ? esc(L('touch.' + k)) : '—'}</span><span class="tgn mono">${list.length}</span></div>
      ${list.map(toolCard).join('')}
    </div>`).join('');
}

function paintTools() {
  const box = $('#toolList');
  if (box) box.innerHTML = toolsListHtml();
  const foot = $('#toolFoot');
  if (foot) {
    const c = S.tools.data?.counters;
    foot.textContent = c ? L('tools.foot', {total: c.total, read: c.read, write: c.write, run: c.run, destructive: c.destructive}) : '';
  }
  document.querySelectorAll('[data-tfilter]').forEach((b) => b.classList.toggle('on', b.dataset.tfilter === S.tools.kind));
  const cnt = $('#toolCount');
  if (cnt) cnt.textContent = S.tools.data ? String(S.tools.data.counters.total) : '—';
}

function toolsPanel() {
  const st = S.tools;
  const chips = [['all', L('tools.all')], ['read', L('tools.read')], ['write', L('tools.write')], ['run', L('tools.run')], ['destructive', L('tools.destructive')]]
    .map(([k, l]) => `<button class="tchipbtn${st.kind === k ? ' on' : ''}" data-tfilter="${k}">${l}</button>`).join('');
  const body = S.mcp === false
    ? `<p class="hint">${L('tools.unavailable')}</p>`
    : st.err
    ? `<div class="banner err">${esc(st.err)}</div><button class="btn ghost small" data-act="tools-retry">${L('tools.retry')}</button>`
    : st.data
      ? `<div class="tsearch"><input type="search" data-input="toolsq" value="${esc(st.q)}" placeholder="${esc(L('tools.search'))}" aria-label="${esc(L('tools.search'))}"></div>
         <div class="tchips">${chips}</div>
         <div id="toolList" class="tlist">${toolsListHtml()}</div>
         <div class="tfoot" id="toolFoot"></div>`
      : `<p class="hint">${L('tools.loading')}</p>`;
  return `
    <div class="plate toolsplate">
      <h3>${L('settings.tools')} <span class="nodechip">MCP · <span id="toolCount">${st.data ? st.data.counters.total : '—'}</span></span></h3>
      <p class="hint">${L('settings.tools.note')}</p>
      ${body}
      ${S.mcp === false || st.err ? '' : `<p class="hint">${L('tools.cap.note')}</p>`}
    </div>`;
}

function settingsPage() {
  const st = S.setup;
  const items = st?.items || [];
  const rows = items.map((it) => `
    <div class="set-item ${it.status}">
      <span class="nlamp ${it.status === 'set' ? 'ok' : it.status === 'missing' ? 'bad' : ''}"></span>
      <div class="grow">
        <div class="t">${esc(it.label)} ${it.required ? `<span class="badge req">${t('settings.required')}</span>` : `<span class="badge opt">${t('settings.optional')}</span>`}</div>
        <div class="s">${it.status === 'set' ? t('settings.set') : it.status === 'missing' ? t('settings.missing') : t('settings.optionalOff')}${it.unlocks ? ` · ${t('settings.unlocks')}: ${esc(it.unlocks)}` : ''}</div>
        ${it.status === 'set' ? '' : (it.how ? `<div class="s how">${t('settings.how')}: ${esc(it.how)}</div>` : '')}
      </div>
    </div>`).join('');
  const body = !cloudOn()
    ? `<p class="hint">${t('settings.localOnly')}</p>`
    : st?.error
      ? `<div class="banner err">${esc(st.error)}</div>`
      : st
        ? `<div class="banner ${st.ready ? 'okb' : 'note'}">${st.ready ? t('settings.ready') : t('settings.notReady')}</div><div class="setup-grid">${rows}</div>`
        : `<p class="hint">${L('st.reading')}</p>`;
  return `<div class="page"><h2>${t('page.settings')}</h2>${banner()}${languagePanel()}${connPanel()}
    <div class="plate">
      <h3>${t('settings.checklist')} <span class="json-tag">/api/setup</span></h3>
      ${body}
      ${cloudOn() ? `<button class="btn ghost small" data-act="reload-setup">${t('btn.reload')}</button>` : ''}
      <p class="hint">${t('settings.checklist.note')}</p>
    </div>${toolsPanel()}
    ${canLogout() ? `<div class="plate">
      <h3>${t('menu.logout')}</h3>
      <p class="hint">${t('settings.logout.note')}</p>
      <button class="btn ghost small" data-act="logout">${t('menu.logout')}</button>
    </div>` : ''}</div>`;
}

// ---------- render & events ----------
function render() {
  const settingsRoute = S.route === '/settings' || S.route === '/setup';
  const isEditor = S.route === '/editor';
  const page = S.route === '/projects' ? projectsPage() : S.route === '/tasks' ? tasksPage() : settingsRoute ? settingsPage() : isEditor ? editorPage() : homePage();
  $('#app').innerHTML = `<div class="app ${isEditor ? 'wide' : ''}">${topBar()}<main>${page}</main>${bottomTabs()}</div>${confirmHtml()}`;
  if ((S.route === '/settings' || S.route === '/setup') && cloudOn() && !S.setup) loadSetup();
  if (S.confirm) { const c = document.querySelector('.cdlg [data-cd="cancel"]'); if (c) c.focus(); }
  if (S.route === '/settings' || S.route === '/setup') {
    paintTools();
    if (!S.tools.data && !S.tools.err && S.mcp !== false) loadTools();
  }
}

function mutate(fn) { fn(); S.dirty = true; render(); }

document.addEventListener('click', async (e) => {
  const cd = e.target.closest('[data-cd]');
  if (cd && S.confirm) {
    const kind = cd.dataset.cd;
    if (kind === 'cancel') { closeConfirm(); return; }
    if (kind === 'ok') {
      const run = S.confirm.run;
      const input = document.querySelector('.cdlg input');
      const value = input ? input.value.trim() : undefined;
      closeConfirm();
      if (run) await run(value);
      return;
    }
  }
  if (S.confirm) return; // the dialog is modal: nothing behind it reacts
  if (e.target.closest('#more')) { S.menu = !S.menu; render(); return; }
  if (S.menu && !e.target.closest('#appMenu')) { S.menu = false; render(); }
  const cell = e.target.closest('[data-scene]');
  if (cell) { S.sel = Number(cell.dataset.scene); const t0 = S.tl.scenes.slice(0, S.sel).reduce((a, s) => a + (Number(s.durationSec) || 0), 0); S.scrub = t0; render(); return; }
  const ratioBtn = e.target.closest('[data-ratio]');
  if (ratioBtn) { S.ratio = ratioBtn.dataset.ratio; render(); return; }
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) { S.benchTab = tabBtn.dataset.tab; render(); return; }
  const pmBtn = e.target.closest('[data-pmenu]');
  if (pmBtn) { S.pmenu = S.pmenu === pmBtn.dataset.pmenu ? null : pmBtn.dataset.pmenu; render(); return; }
  if (S.pmenu && !e.target.closest('.pmenu')) { S.pmenu = null; }
  const pAct = e.target.closest('[data-pact]');
  if (pAct) {
    const id = pAct.dataset.id;
    const p = S.projects.find((x) => x.id === id);
    S.pmenu = null;
    if (pAct.dataset.pact === 'rename' && p) {
      askConfirm({
        title: L('prj.rename.t'), field: {label: L('prj.rename.l'), value: p.name}, ok: L('prj.rename.ok'),
        run: async (name) => {
          if (!name) return;
          const {body} = await api(`/api/projects/${id}/rename`, {name});
          if (body?.ok) { S.msg = {kind: 'ok', text: L('m.renamed', {name})}; await refreshState(); }
          else S.msg = {kind: 'err', text: body?.error?.message || L('prj.fail')};
          render();
        },
      });
      return;
    }
    if (pAct.dataset.pact === 'dup') {
      const {body} = await api(`/api/projects/${id}/duplicate`, {});
      S.msg = body?.ok ? {kind: 'ok', text: L('m.dupped', {name: body.project.name})} : {kind: 'err', text: body?.error?.message || L('prj.fail')};
      await refreshState(); render();
      return;
    }
    if (pAct.dataset.pact === 'del' && p) {
      // ask the server what the delete would touch before the dialog opens
      const info = (await api(`/api/projects/${id}/delete-info`))?.body || {};
      if (info.activeRenders) { S.msg = {kind: 'err', text: L('prj.del.busy')}; render(); return; }
      askConfirm({
        title: L('prj.del.t'), body: L('prj.del.b', {name: p.name}) + (info.viewerLink ? ' ' + L('prj.del.viewer') : ''), ok: L('prj.del.ok'), danger: true,
        run: async () => {
          const {body} = await api(`/api/projects/${id}`, {}, 'DELETE');
          if (body?.ok) { S.msg = {kind: 'note', text: L('m.deleted', {name: p.name})}; await refreshState(); }
          else S.msg = {kind: 'err', text: body?.error?.message || L('prj.fail')};
          render();
        },
      });
      return;
    }
  }
  const openBtn = e.target.closest('[data-open]');
  if (openBtn) {
    const {body} = await api(`/api/projects/${openBtn.dataset.open}`);
    if (body.ok) { S.projectId = body.project.id; S.projectName = body.project.name; S.tl = body.project.timeline; S.sel = 0; S.scrub = 0; S.dirty = false; location.hash = '#/editor'; S.msg = {kind: 'ok', text: L('m.opened', {name: body.project.name})}; render(); }
    return;
  }
  const vidBtn = e.target.closest('[data-video]');
  if (vidBtn && cloudOn()) {
    const id = vidBtn.dataset.video;
    S.msg = {kind: 'note', text: L('m.fetching')}; render();
    const headers = S.cloud.password ? {'x-app-password': S.cloud.password} : {};
    try {
      const r = await fetch(`${S.cloud.url}/api/runs/${id}/video`, {headers});
      if (!r.ok) { S.msg = {kind: 'err', text: L('m.vidNA', {status: r.status})}; render(); return; }
      S.blobs[id] = URL.createObjectURL(await r.blob());
      S.msg = null;
    } catch (err) {
      S.msg = {kind: 'err', text: L('m.vidFail', {msg: String(err?.message || err)})};
    }
    render(); return;
  }
  const langBtn = e.target.closest('[data-lang]');
  if (langBtn) { setLang(langBtn.dataset.lang); render(); return; }
  const tfBtn = e.target.closest('[data-tfilter]');
  if (tfBtn) { S.tools.kind = tfBtn.dataset.tfilter; paintTools(); return; }
  const toolHit = e.target.closest('[data-tool]');
  if (toolHit) { const n = toolHit.dataset.tool; S.tools.open[n] = !S.tools.open[n]; paintTools(); return; }
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  if (act === 'cloud-save') {
    const url = String(S.cloudDraft.url || '').trim().replace(/\/+$/, '');
    if (url && !/^https?:\/\//i.test(url)) { S.msg = {kind: 'err', text: L('m.https')}; render(); return; }
    S.cloud = {url, password: String(S.cloudDraft.password || '')};
    saveCloud(S.cloud);
    S.setup = null;
    await refreshState();
    S.msg = url
      ? (S.health?.ok ? {kind: 'ok', text: L('m.conn', {url})} : {kind: 'err', text: L('m.noReach', {url})})
      : {kind: 'note', text: L('m.backLocal')};
    render();
    if (url && S.health?.ok) loadSetup();
    return;
  }
  if (act === 'cloud-clear') {
    askConfirm({
      title: L('cf.disconnect.t'), body: L('cf.disconnect.b', {url: S.cloud.url || '—'}),
      ok: L('cf.disconnect.ok'), danger: true,
      run: async () => {
        S.cloud = {url: '', password: ''};
        S.cloudDraft = {url: '', password: ''};
        saveCloud(S.cloud);
        S.setup = null; S.tasks = []; S.projects = []; S.health = null; S.mcp = null;
        await refreshState();
        S.msg = {kind: 'note', text: L('m.backLocal')};
        render();
      },
    });
    return;
  }
  if (act === 'reload-setup') { S.setup = null; render(); await loadSetup(); return; }
  if (act === 'tools-retry') { await loadTools(true); return; }
  if (act === 'new-open') {
    S.projectId = null; S.tl = blankTimeline(); S.sel = 0; S.scrub = 0; S.dirty = false;
    S.msg = {kind: 'note', text: L('m.newEmpty')};
    location.hash = '#/editor'; render(); return;
  }
  if (act === 'logout') { await doLogout(); return; }
  if (act === 'add-scene') mutate(() => {
    const n = S.tl.scenes.length + 1;
    S.tl.scenes.push({id: `s${Date.now().toString(36)}`, type: 'text', durationSec: 3, kicker: '', text: L('m.sceneN', {n})});
    S.sel = S.tl.scenes.length - 1;
  });
  if (act === 'del-scene') {
    if (S.tl.scenes.length <= 1) { S.msg = {kind: 'err', text: L('cf.lastScene')}; render(); return; }
    askConfirm({
      title: L('cf.scene.t'), body: L('cf.scene.b', {n: S.sel + 1}),
      ok: L('cf.scene.ok'), danger: true,
      run: () => mutate(() => { S.tl.scenes.splice(S.sel, 1); S.sel = Math.max(0, S.sel - 1); }),
    });
    return;
  }
  if (act === 'dup-scene') mutate(() => {
    const c = JSON.parse(JSON.stringify(S.tl.scenes[S.sel]));
    c.id = `s${Date.now().toString(36)}`;
    S.tl.scenes.splice(S.sel + 1, 0, c); S.sel += 1;
  });
  if (act === 'dial') { S.scrub = Math.min(totalSec(), S.scrub + 1); const at = sceneAt(S.scrub); S.sel = at.i; render(); }
  if (act === 'new') {
    const startNew = () => { S.projectId = null; S.tl = blankTimeline(); S.sel = 0; S.scrub = 0; S.dirty = false; S.msg = {kind: 'note', text: L('m.newEmpty')}; render(); };
    if (!S.dirty) { startNew(); return; }
    askConfirm({title: L('cf.new.t'), body: L('cf.new.b'), ok: L('cf.new.ok'), danger: true, run: startNew});
    return;
  }
  if (act === 'save') {
    if (cloudOn()) {
      const r = await saveProjectCloud();
      if (r.ok) { S.problems = []; S.msg = {kind: 'ok', text: L('m.savedCloud', {id: r.id})}; }
      else { S.msg = {kind: 'err', text: r.text}; S.problems = r.problems || []; }
      render(); return;
    }
    S.tl.meta.title = S.tl.meta.title || L('m.proj');
    const {status, body} = await api('/api/projects', {id: S.projectId, name: S.tl.meta.title, timeline: S.tl});
    if (body.ok) { S.projectId = body.project.id; S.dirty = false; S.problems = body.warnings || []; S.msg = {kind: 'ok', text: L('m.saved', {name: body.project.name})}; }
    else { S.msg = {kind: 'err', text: L('m.rejected')}; S.problems = body.problems || []; }
    render();
  }
  if (act === 'export') {
    S.msg = {kind: 'note', text: L('m.checking')}; S.problems = []; render();
    if (cloudOn()) {
      const saved = await saveProjectCloud();
      if (!saved.ok) { S.msg = {kind: 'err', text: saved.text}; S.problems = saved.problems || []; render(); return; }
      const {status, body} = await api(`/api/projects/${saved.id}/render`, {ratio: S.ratio});
      if (body.ok) {
        const run = body.run || {};
        const dispatched = run.dispatch === 'dispatched';
        S.activeTask = run.id;
        S.msg = dispatched
          ? {kind: 'ok', text: L('m.dispatched', {id: run.id})}
          : {kind: 'err', text: L('m.notSent', {id: run.id, why: run.dispatch || L('m.unknown')})};
        pollRun(run.id);
      } else if (status === 401) {
        S.msg = {kind: 'err', text: L('m.pwRej')};
      } else {
        S.msg = {kind: 'err', text: L('m.exportRej', {why: body.error?.message || body.error || ''})};
        S.problems = body.problems || [];
      }
      render(); return;
    }
    const save = await api('/api/projects', {id: S.projectId, name: S.tl.meta.title, timeline: S.tl});
    if (!save.body.ok) { S.msg = {kind: 'err', text: L('m.stopped')}; S.problems = save.body.problems || []; render(); return; }
    S.projectId = save.body.project.id; S.dirty = false;
    const {status, body} = await api('/api/render', {projectId: S.projectId, timeline: S.tl, ratio: S.ratio, name: S.tl.meta.title});
    if (body.ok) {
      S.activeTask = body.task.id;
      S.msg = {kind: 'ok', text: L('m.queued', {id: body.task.id, started: body.worker.started ? L('m.workerStarted') : ''})};
      pollTask(body.task.id);
    } else if (status === 503) {
      S.msg = {kind: 'err', text: L('m.noWorker')};
    } else {
      S.msg = {kind: 'err', text: L('m.exportRej', {why: body.error?.message || ''})}; S.problems = body.problems || [];
    }
    render();
  }
});

// Cloud saves go to D1 through the Worker: create once, then update in place.
async function saveProjectCloud() {
  S.tl.meta.title = S.tl.meta.title || L('m.proj');
  if (S.projectId) {
    const {status, body} = await api(`/api/projects/${S.projectId}`, {timeline: S.tl}, 'PUT');
    if (body.ok) { S.dirty = false; return {ok: true, id: S.projectId}; }
    return {ok: false, text: status === 401 ? L('m.pwRej2') : L('m.rejected'), problems: body.problems || (body.error ? [body.error] : [])};
  }
  const {status, body} = await api('/api/projects', {name: S.tl.meta.title, timeline: S.tl});
  if (body.ok) { S.projectId = body.project.id; S.dirty = false; return {ok: true, id: body.project.id}; }
  return {ok: false, text: status === 401 ? L('m.pwRej2') : L('m.rejected'), problems: body.problems || (body.error ? [body.error] : [])};
}

async function pollRun(id) {
  for (let i = 0; i < 240; i++) {
    await new Promise((r) => setTimeout(r, 4000));
    const {body} = await api(`/api/runs/${id}`);
    if (!body.ok) return;
    await refreshState();
    const t = S.tasks.find((x) => x.id === id) || runToTask(body.run);
    if (['done', 'failed', 'stopped'].includes(t.state)) {
      S.activeTask = null;
      S.msg = t.state === 'done'
        ? {kind: 'ok', text: L('m.cloudDone')}
        : {kind: 'err', text: L('m.runFail', {why: t.error?.code || t.dispatch || L('m.noDetail')})};
      render();
      return;
    }
    render();
  }
}

async function pollTask(id) {
  for (let i = 0; i < 240; i++) {
    await new Promise((r) => setTimeout(r, 2500));
    const {body} = await api(`/api/tasks/${id}`);
    if (!body.ok) return;
    const t = body.task;
    S.worker = body.worker || S.worker;
    await refreshState();
    if (['done', 'failed', 'stopped'].includes(t.state)) {
      S.activeTask = null;
      S.msg = t.state === 'done'
        ? {kind: 'ok', text: L('m.doneIn', {s: t.renderSeconds})}
        : {kind: 'err', text: t.state === 'stopped' ? L('m.taskStopped') : L('m.taskFail', {code: t.error?.code || ''})};
      render();
      return;
    }
    render();
  }
}

document.addEventListener('input', (e) => {
  if (e.target.dataset.input === 'toolsq') { S.tools.q = e.target.value; paintTools(); return; }
  const ck = e.target.dataset.cloud;
  if (ck) { S.cloudDraft[ck] = e.target.value; return; }
  const f = e.target.dataset.field;
  const m = e.target.dataset.meta;
  if (e.target.dataset.input === 'scrub') { S.scrub = Number(e.target.value); const at = sceneAt(S.scrub); S.sel = at.i; render(); return; }
  if (m) {
    if (m === 'fps') S.tl.meta.fps = Number(e.target.value) || 30;
    else S.tl.meta[m] = e.target.value;
    S.dirty = true; return;
  }
  if (!f) return;
  const sc = S.tl.scenes[S.sel];
  if (!sc) return;
  S.dirty = true;
  if (f === 'durationSec') sc.durationSec = Number(e.target.value) || 1;
  else if (f === 'type') { sc.type = e.target.value; if (sc.type === 'bullets' && !sc.items) { sc.items = [sc.text || L('m.bullet')]; delete sc.text; } if (sc.type !== 'bullets' && !sc.text) sc.text = (sc.items || [])[0] || ''; render(); }
  else if (f === 'items') sc.items = e.target.value.split('\n').filter((x) => x.trim());
  else if (f === 'textByRatio') {
    const k = RATIO_KEY[S.ratio];
    sc.textByRatio = sc.textByRatio || {};
    if (e.target.value.trim()) sc.textByRatio[k] = e.target.value; else delete sc.textByRatio[k];
    if (!Object.keys(sc.textByRatio).length) delete sc.textByRatio;
  }
  else sc[f] = e.target.value;
});
document.addEventListener('keydown', (e) => {
  if (S.confirm) {
    if (e.key === 'Escape') { e.preventDefault(); closeConfirm(); return; }
    if (e.key === 'Tab') trapTab(e);
    if (e.key === 'Enter' && document.activeElement?.tagName === 'INPUT') {
      e.preventDefault();
      document.querySelector('.cdlg [data-cd="ok"]')?.click();
    }
    return;
  }
  if (e.key === 'Escape' && S.menu) { S.menu = false; render(); }
});
// re-render text-heavy views without losing focus mid-typing
document.addEventListener('change', () => render());

async function probeHost() {
  try {
    const r = await fetch('/api/health', {headers: {accept: 'application/json'}});
    const j = await r.json();
    if (j && j.ok && j.mcp === false && typeof j.mode === 'string') S.host = {worker: true, gate: j.gateMode || null};
  } catch { /* no same-origin API: the local server path */ }
}
(async () => { await probeHost(); await refreshState(); await loadSession(); render(); })();
