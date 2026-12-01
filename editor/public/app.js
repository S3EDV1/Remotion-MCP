// مونتاج — the Arabic editor, flatbed film transport design.
// One honest rule everywhere: the UI never says a video exists before the file
// is on disk, and never queues a render it cannot run.

import {LANGS, t, setLang, initialLang, lang} from './i18n.js';

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
// Two back ends, one editor. With no cloud URL saved, every call goes to the
// local server on this machine. With one, the same calls go to the deployed
// Cloudflare Worker and carry the shared password when the deployment has one.
const CLOUD_STORE = 'montaj.cloud.v1';
function loadCloud() {
  try {
    const raw = localStorage.getItem(CLOUD_STORE);
    if (!raw) return {url: '', password: ''};
    const p = JSON.parse(raw);
    return {url: String(p.url || '').trim().replace(/\/+$/, ''), password: String(p.password || '')};
  } catch { return {url: '', password: ''}; }
}
function saveCloud(cfg) {
  try { localStorage.setItem(CLOUD_STORE, JSON.stringify(cfg)); } catch { /* private mode: stays for this tab only */ }
}
const cloudOn = () => Boolean(S.cloud.url);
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
    return d.toLocaleString('ar-EG', {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'});
  } catch { return d.toISOString().slice(0, 16).replace('T', ' '); }
};

const api = async (path, opts, method = 'POST') => {
  const base = cloudOn() ? S.cloud.url : '';
  const headers = {};
  if (cloudOn() && S.cloud.password) headers['x-app-password'] = S.cloud.password;
  const init = opts
    ? {method, headers: {...headers, 'content-type': 'application/json'}, body: JSON.stringify(opts)}
    : {headers};
  let r;
  try { r = await fetch(base + path, init); }
  catch (e) { return {status: 0, body: {ok: false, error: {code: 'NETWORK', message: String(e?.message || e)}}}; }
  const j = await r.json().catch(() => ({}));
  return {status: r.status, body: j};
};

const RATIOS = ['9x16', '16x9', '1x1', '4x5'];
const RATIO_LABEL = {'9x16': 'طولي 9:16', '16x9': 'عرضي 16:9', '1x1': 'مربع 1:1', '4x5': '٤:٥'};
const SCENE_TYPES = {title: 'عنوان', text: 'نص', bullets: 'نقاط', outro: 'خاتمة'};
const RATIO_KEY = {'9x16': '9:16', '16x9': '16:9', '1x1': '1:1', '4x5': '4:5'};
// Node accents: every scene type gets one color, the way an automation canvas
// colors its block types. Same red/steel/bone palette as the rest of the bench.
const SCENE_ACCENT = {title: '#e05a4b', text: '#d8cbb4', bullets: '#9aa39c', outro: '#7fa065'};
const SCENE_GLYPH = {title: 'T', text: '≡', bullets: '•', outro: '■'};

function blankTimeline() {
  return {
    meta: {title: 'مشروع جديد', lang: 'ar', dir: 'rtl', fps: 30},
    theme: {bg1: '#191b1a', bg2: '#2a2d29', accent: '#e05a4b', text: '#d8cbb4', muted: '#a89e8c'},
    scenes: [
      {id: 's1', type: 'title', durationSec: 3, kicker: '', text: 'العنوان الرئيسي'},
      {id: 's2', type: 'text', durationSec: 4, kicker: '', text: 'جملة الفيديو هنا'},
      {id: 's3', type: 'outro', durationSec: 3, kicker: '', text: 'الخاتمة'},
    ],
  };
}

const S = {
  route: location.hash.replace('#', '') || '/editor',
  projectId: null,
  projectName: 'مشروع جديد',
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
};

window.addEventListener('hashchange', () => { S.route = location.hash.replace('#', '') || '/editor'; S.msg = null; render(); });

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
    return;
  }
  const {body} = await api('/api/state');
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
  S.setup = body.ok ? body : {error: status === 401 ? 'كلمة السر مطلوبة أو غلط' : (body.error || 'مقدرناش نقرأ حالة الإعداد')};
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

// ---------- console bar ----------
function consoleBar() {
  const w = S.worker;
  const busy = S.tasks.some((t) => t.state === 'running');
  const cloud = cloudOn();
  const cloudOk = cloud && S.health?.ok;
  const lampCls = cloud ? (cloudOk ? (busy ? 'lamp busy' : 'lamp on') : 'lamp') : w.alive ? (busy ? 'lamp busy' : 'lamp on') : 'lamp';
  const lampTxt = cloud
    ? (cloudOk ? (busy ? t('lamp.cloud.busy') : t('lamp.cloud.on')) : t('lamp.cloud.off'))
    : (w.alive ? (busy ? t('lamp.worker.busy') : t('lamp.worker.on')) : t('lamp.worker.off'));
  const on = (r) => (S.route === r ? 'on' : '');
  return `
  <header class="console">
    <div class="brand">${lang() === 'ar' ? 'مو<b>ن</b>تاج' : t('app.name')}<span class="brand-sub">${t('app.sub')}</span></div>
    <nav>
      <a href="#/editor" class="${on('/editor')}">${t('nav.editor')}</a>
      <a href="#/projects" class="${on('/projects')}">${t('nav.projects')}</a>
      <a href="#/tasks" class="${on('/tasks')}">${t('nav.tasks')}</a>
      <a href="#/settings" class="${on('/settings') || on('/setup')}">${t('nav.settings')}</a>
    </nav>
    <div class="spacer"></div>
    <div class="pipeline" title="حالة خط الإنتاج">
      ${[['FEED', S.tl.scenes.length > 0, false], ['GATE', true, false], ['ENCODE', busy, busy], ['TAKEUP', S.tasks.some((t) => t.state === 'done'), false]]
        .map(([n, on, hot], i) => `${i ? '<span class="pconn"></span>' : ''}<span class="stn ${on ? 'on' : ''} ${hot ? 'busy' : ''}"><i></i>${n}</span>`).join('')}
    </div>
    <div class="leds">
      <span class="led on"><i></i>PWR</span>
      <span class="led ${cloudOk ? 'on' : ''}"><i></i>NET</span>
      <span class="led ${busy ? 'busy' : ''}"><i></i>WRK</span>
      <span class="led ${w.alive ? 'on' : ''}"><i></i>ENG</span>
    </div>
    <span class="${lampCls}"><i></i>${lampTxt}</span>
  </header>`;
}

// ---------- film strip ----------
function strip() {
  const holeRow = (wd) => `<svg class="holes" width="${wd}" height="12" viewBox="0 0 ${wd} 12" aria-hidden="true"><rect x="${(wd - 10) / 2}" y="0" width="10" height="12" rx="2"/></svg>`;
  const reel = (side) => `<svg class="reel ${S.tasks.some((t) => t.state === 'running') ? 'spin' : ''} ${side}" viewBox="0 0 80 80" aria-hidden="true">
    <circle cx="40" cy="40" r="37" class="reel-rim"/>
    <circle cx="40" cy="40" r="30" class="reel-face"/>
    ${[0, 72, 144, 216, 288].map((a) => `<rect x="35" y="14" width="10" height="16" rx="4" class="reel-win" transform="rotate(${a} 40 40)"/>`).join('')}
    <circle cx="40" cy="40" r="7" class="reel-hub"/>
  </svg>`;
  const running = S.tasks.some((t) => t.state === 'running');
  const edge = () => `<div class="edge-wrap" aria-hidden="true">
    <svg class="edge ${running ? 'flow' : ''}" viewBox="0 0 40 40" width="40" height="40">
      <path class="edge-line" d="M2 20 C14 20, 26 20, 38 20"/>
      <path class="edge-tip" d="M32 15 L38 20 L32 25"/>
    </svg>
  </div>`;
  const cells = S.tl.scenes.map((sc, i) => `
    ${i ? edge() : ''}
    <div class="cell-wrap">
      ${holeRow(132)}
      <div class="frame-cell ${i === S.sel ? 'sel' : ''}" data-scene="${i}">
        <span class="port pin"></span><span class="port pout"></span>
        <span class="nlamp ${sc.text || (sc.items || []).length ? 'ok' : ''}"></span>
        <span class="ftag" style="--acc:${SCENE_ACCENT[sc.type] || '#6e7370'}"><i>${SCENE_GLYPH[sc.type] || '?'}</i></span>
        <span class="fno">${String(i + 1).padStart(2, '0')}</span>
        <span class="fk">${esc(sc.kicker || SCENE_TYPES[sc.type] || '')}</span>
        <span class="ft">${esc(sc.type === 'bullets' ? (sc.items || []).join(' · ') : (sc.text || ''))}</span>
        <span class="fd">${sc.durationSec || 0}ث · ${SCENE_TYPES[sc.type] || sc.type}</span>
        <span class="fcode">35MM ▸ SC ${String(i + 1).padStart(2, '0')}</span>
      </div>
      ${holeRow(132)}
    </div>`).join('');
  return `
  <div class="strip-wrap">
    <div class="strip">
      ${reel('feed')}
      ${cells}
      <div class="cell-wrap">
        ${holeRow(60)}
        <button class="frame-add" data-act="add-scene" title="أضف مشهد">+</button>
        ${holeRow(60)}
      </div>
      ${reel('takeup')}
    </div>
    <div class="counters">
      <span class="cnt">المشاهد <span class="odo">${String(S.tl.scenes.length).padStart(2, '0')}</span></span>
      <span class="cnt">المدة <span class="odo">${fmt(totalSec())}</span></span>
      <span class="cnt">الإطارات <span class="odo">${String(frames()).padStart(4, '0')}</span></span>
      <span class="cnt">المعاينة <span class="odo wide">${RATIO_LABEL[S.ratio]}</span></span>
      <span class="cnt latin">FT ${Math.round(totalSec() * 1.5)}+${Math.round((totalSec() % 1) * 24)}FR</span>
      ${S.dirty ? '<span class="cnt dirty">● تعديلات غير محفوظة</span>' : ''}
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
  ` : '<div class="pv-text">مفيش مشاهد</div>';
  const fr = Math.round((S.scrub % 1) * (S.tl.meta.fps || 30));
  const led = `00:0${Math.floor(S.scrub / 60)}:${String(Math.floor(S.scrub % 60)).padStart(2, '0')}:${String(fr).padStart(2, '0')}`;
  return `
  <div class="gate">
    <div class="gate-head"><span class="dot"></span><span class="nodechip">NODE · SC ${String(S.sel + 1).padStart(2, '0')}</span>بوابة الفحص · معاينة تقريبية — الشكل النهائي بيتحدد في الرندر<span class="ledtc">${led}</span></div>
    <div class="gate-view">
      <div class="screen-mount">
        <svg class="reg-marks" width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path d="M6 0 L6 6 M0 6 L6 6" vector-effect="non-scaling-stroke"/>
          <path d="M94 0 L94 6 M100 6 L94 6" vector-effect="non-scaling-stroke"/>
          <path d="M6 100 L6 94 M0 94 L6 94" vector-effect="non-scaling-stroke"/>
          <path d="M94 100 L94 94 M100 94 L94 94" vector-effect="non-scaling-stroke"/>
          <path d="M50 47 L50 53 M47 50 L53 50" vector-effect="non-scaling-stroke" class="cross"/>
        </svg>
        <div class="screen ${cls}" lang="ar" dir="rtl" style="background:linear-gradient(160deg, ${th.bg1}, ${th.bg2})">
          <div class="scanlines" aria-hidden="true"></div>
          <div class="grain" aria-hidden="true"></div>
          ${body}
          <span class="approx">معاينة تقريبية</span>
        </div>
      </div>
    </div>
    <div class="transport">
      <svg class="dial" data-act="dial" title="قدّم ثانية" viewBox="0 0 60 60" role="button">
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
  const tabs = TABS.map(([k, l]) => `<button class="tab ${tab === k ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('');

  const projectPanel = `
    <div class="plate">
      <h3>المشروع</h3>
      <div class="field"><label>الاسم</label><input type="text" value="${esc(S.tl.meta.title)}" data-meta="title" maxlength="120"></div>
      <div class="row">
        <div class="field"><label>إطارات/ثانية</label><input type="number" min="1" max="60" step="1" value="${S.tl.meta.fps}" data-meta="fps"></div>
        <div class="field"><label>الاتجاه</label><select data-meta="dir"><option value="rtl" ${S.tl.meta.dir !== 'ltr' ? 'selected' : ''}>يمين لشمال</option><option value="ltr" ${S.tl.meta.dir === 'ltr' ? 'selected' : ''}>شمال ليمين</option></select></div>
      </div>
      <div class="row">
        <button class="btn ghost small" data-act="save">${t('btn.save')}</button>
        <button class="btn ghost small" data-act="new">${t('btn.new')}</button>
      </div>
    </div>`;

  const scenePanel = sc ? `
    <div class="plate">
      <h3>المشهد ${String(S.sel + 1).padStart(2, '0')} <span class="nodeid">NODE · S${String(S.sel + 1).padStart(2, '0')}</span></h3>
      <div class="field"><label>النوع</label>
        <select data-field="type">${Object.entries(SCENE_TYPES).map(([k, v]) => `<option value="${k}" ${sc.type === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      </div>
      <div class="row">
        <div class="field"><label>المدة بالثواني</label><input type="number" min="0.5" max="60" step="0.5" value="${sc.durationSec}" data-field="durationSec"></div>
        <div class="field"><label>السطر الصغير (كيكر)</label><input type="text" value="${esc(sc.kicker || '')}" data-field="kicker" maxlength="40"></div>
      </div>
      ${sc.type === 'bullets'
        ? `<div class="field"><label>النقاط (سطر لكل نقطة، حد أقصى ٥)</label><textarea data-field="items">${esc((sc.items || []).join('\n'))}</textarea></div>`
        : `<div class="field"><label>النص</label><textarea data-field="text">${esc(sc.text || '')}</textarea></div>
           <div class="field"><label>نص مخصص لمقاس ${RATIO_LABEL[S.ratio]} (اختياري)</label><textarea data-field="textByRatio" placeholder="سيبه فاضي لو نفس النص ينفع">${esc(sc.textByRatio?.[RATIO_KEY[S.ratio]] || '')}</textarea></div>`}
      <div class="row">
        <button class="btn ghost small" data-act="dup-scene">${t('btn.dup')}</button>
        <button class="btn ghost small" data-act="del-scene">${t('btn.del')}</button>
      </div>
    </div>` : '<div class="plate"><h3>المشهد</h3><p style="font-size:12px;color:var(--bone-dim)">مفيش مشاهد.</p></div>';

  const exportPanel = `
    <div class="plate">
      <h3>التصدير</h3>
      <div class="field"><label>المقاس</label><div class="seg">${seg}</div></div>
      <button class="btn" data-act="export">${t('btn.render')}</button>
      ${cloudOn()
        ? `<p class="hint">الرندر بيتم على GitHub Actions من المشروع المحفوظ. التشغيل بيتسجل هنا الأول، ولو الريبو مش مضبوط هنقولك إنه ماتبعتش.</p>`
        : S.worker.alive ? '' : '<p class="hint">العامل مش شغال دلوقتي. أول ما تدوس توليد هنحاول نشغّله على الجهاز ده؛ لو مقدرناش هنقولك بصراحة ومش هنعمل مهمة وهمية.</p>'}
    </div>`;

  const logPanel = `
    <div class="plate logplate">
      <h3>سجل التشغيل</h3>
      ${S.tasks.length ? S.tasks.slice(0, 6).map((t) => `<div class="logrow"><span class="nlamp ${t.state === 'done' ? 'ok' : t.state === 'running' ? 'run' : t.state === 'failed' ? 'bad' : ''}"></span><span class="logt">${esc(t.projectName || t.id)}</span><span class="logs">${stateLabel(t.state)}</span></div>`).join('') : '<div class="logrow empty">مفيش تشغيل لسه — أول تصدير هيظهر هنا.</div>'}
    </div>`;

  const jsonPanel = `
    <div class="plate">
      <h3>مخرجات المشهد المحدد <span class="json-tag">JSON</span></h3>
      <pre class="jsonbox" dir="ltr">${esc(JSON.stringify(S.tl.scenes[S.sel] || {}, null, 2))}</pre>
    </div>`;

  const panel = tab === 'project' ? projectPanel : tab === 'export' ? exportPanel : tab === 'log' ? logPanel : tab === 'json' ? jsonPanel : scenePanel;
  return `<div class="bench"><div class="tabs">${tabs}</div>${panel}</div>`;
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
    <div class="ribbon"><span class="rl">الصورة<i>PICTURE</i></span><div class="track">${pics}</div></div>
    <div class="ribbon"><span class="rl">النصوص<i>TITLES</i></span><div class="track">${tits}</div></div>
    <div class="ribbon"><span class="rl">الصوت<i>SOUND</i></span><div class="track"><div class="clip empty">الصوت في مرحلة لاحقة، المسار ده محجوز بس</div></div></div>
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

function projectsPage() {
  const list = S.projects.length ? S.projects.map((p) => `
    <div class="card runnode">
      <span class="nodechip">PRJ · ${esc(String(p.id).slice(-4))}</span>
      <div class="grow"><div class="t">${esc(p.name)}</div><div class="s">${p.scenes != null ? `${p.scenes} مشاهد` : `${p.runs || 0} تشغيل`} · آخر تعديل ${esc(fmtWhen(p.updatedAt))}</div></div>
      <button class="btn ghost small" data-open="${p.id}">${t('btn.open')}</button>
    </div>`).join('') : '<div class="card"><div class="grow">مفيش مشاريع محفوظة لسه. ابدأ من طاولة المونتاج واعمل احفظ.</div></div>';
  return `<div class="page"><h2>${t('page.projects')}</h2>${banner()}${list}</div>`;
}

const stateLabel = (s) => t(`state.${s}`);
function tasksPage() {
  const w = S.worker;
  const wtxt = cloudOn()
    ? (S.health?.ok
        ? `متصل بالسحابة: ${S.cloud.url}${S.health.gate ? ' · محمي بكلمة سر' : ' · بدون كلمة سر'}`
        : 'السحابة مش متصلة — راجع صفحة الإعداد.')
    : (w.alive ? `العامل شغال (pid ${w.pid})` : 'الرندر غير متصل: مفيش عامل شغال على الجهاز. شغّله بـ npm run worker، أو اعمل تصدير من المحرر وهو هيحاول يشغّله.');

  const rows = S.tasks.slice(0, 8);
  const maxDur = Math.max(1, ...rows.map((t) => t.renderSeconds || (t.state === 'running' ? Math.max(1, (t.progress || 0) / 100 * 8) : 1)));
  const timeline = rows.length ? `
    <div class="plate runstrip">
      <h3>خط زمني للتشغيل <span class="json-tag">RUN LOG</span></h3>
      <div class="rungrid">
        ${rows.map((t) => {
          const dur = t.renderSeconds != null ? t.renderSeconds : (t.state === 'running' ? Math.max(1, (t.progress || 0) / 100 * maxDur) : 1);
          const wpc = Math.max(3, Math.min(100, (dur / maxDur) * 100));
          const label = t.renderSeconds != null ? `${t.renderSeconds}ث` : (t.state === 'running' ? `${t.progress || 0}%` : '—');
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
        <div class="s">${t.id} · ${RATIO_LABEL[t.ratio] || t.ratio} · ${esc(fmtWhen(t.createdAt))}${t.renderSeconds != null ? ` · رندر في ${t.renderSeconds}ث` : ''}${t.bytes ? ` · ${Math.round(t.bytes / 1024)} ك.ب` : ''}</div>
        ${t.state === 'running' ? `<div class="meter"><i style="width:${t.progress}%"></i></div>` : ''}
        ${t.error ? `<div class="errtext">${esc(t.error.code)}: ${esc(t.error.message)}</div>` : ''}
        ${t.dispatch && t.dispatch !== 'dispatched' && t.state === 'queued' ? `<div class="errtext">${esc(t.dispatch)}</div>` : ''}
      </div>
      ${t.videoUrl ? `<video class="player" controls preload="metadata" src="${t.videoUrl}"></video>` : ''}
      ${!t.videoUrl && t.hasVideo ? (S.blobs[t.id] ? `<video class="player" controls preload="metadata" src="${S.blobs[t.id]}"></video>` : `<button class="btn ghost small" data-video="${t.id}">${t('btn.video')}</button>`) : ''}
    </div>`).join('') : '<div class="card"><div class="grow">مفيش مهام لسه.</div></div>';

  return `<div class="page"><h2>${t('page.tasks')}</h2><div class="banner ${w.alive ? 'okb' : 'note'}">${esc(wtxt)}</div>${timeline}<div class="runflow">${list}</div></div>`;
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
        : '<p class="hint">بتقرأ حالة الإعداد…</p>';
  return `<div class="page"><h2>${t('page.settings')}</h2>${banner()}${languagePanel()}${connPanel()}
    <div class="plate">
      <h3>${t('settings.checklist')} <span class="json-tag">/api/setup</span></h3>
      ${body}
      ${cloudOn() ? `<button class="btn ghost small" data-act="reload-setup">${t('btn.reload')}</button>` : ''}
      <p class="hint">${t('settings.checklist.note')}</p>
    </div></div>`;
}

// ---------- render & events ----------
function render() {
  const settingsRoute = S.route === '/settings' || S.route === '/setup';
  const page = S.route === '/projects' ? projectsPage() : S.route === '/tasks' ? tasksPage() : settingsRoute ? settingsPage() : editorPage();
  $('#app').innerHTML = consoleBar() + page;
  if ((S.route === '/settings' || S.route === '/setup') && cloudOn() && !S.setup) loadSetup();
}

function mutate(fn) { fn(); S.dirty = true; render(); }

document.addEventListener('click', async (e) => {
  const cell = e.target.closest('[data-scene]');
  if (cell) { S.sel = Number(cell.dataset.scene); const t0 = S.tl.scenes.slice(0, S.sel).reduce((a, s) => a + (Number(s.durationSec) || 0), 0); S.scrub = t0; render(); return; }
  const ratioBtn = e.target.closest('[data-ratio]');
  if (ratioBtn) { S.ratio = ratioBtn.dataset.ratio; render(); return; }
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) { S.benchTab = tabBtn.dataset.tab; render(); return; }
  const openBtn = e.target.closest('[data-open]');
  if (openBtn) {
    const {body} = await api(`/api/projects/${openBtn.dataset.open}`);
    if (body.ok) { S.projectId = body.project.id; S.projectName = body.project.name; S.tl = body.project.timeline; S.sel = 0; S.scrub = 0; S.dirty = false; location.hash = '#/editor'; S.msg = {kind: 'ok', text: `اتفتح «${body.project.name}»`}; render(); }
    return;
  }
  const vidBtn = e.target.closest('[data-video]');
  if (vidBtn && cloudOn()) {
    const id = vidBtn.dataset.video;
    S.msg = {kind: 'note', text: 'بنجيب الفيديو من السحابة…'}; render();
    const headers = S.cloud.password ? {'x-app-password': S.cloud.password} : {};
    try {
      const r = await fetch(`${S.cloud.url}/api/runs/${id}/video`, {headers});
      if (!r.ok) { S.msg = {kind: 'err', text: `الفيديو مش متاح (${r.status})`}; render(); return; }
      S.blobs[id] = URL.createObjectURL(await r.blob());
      S.msg = null;
    } catch (err) {
      S.msg = {kind: 'err', text: `مش قادر أجيب الفيديو: ${String(err?.message || err)}`};
    }
    render(); return;
  }
  const langBtn = e.target.closest('[data-lang]');
  if (langBtn) { setLang(langBtn.dataset.lang); render(); return; }
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  if (act === 'cloud-save') {
    const url = String(S.cloudDraft.url || '').trim().replace(/\/+$/, '');
    if (url && !/^https?:\/\//i.test(url)) { S.msg = {kind: 'err', text: 'العنوان لازم يبدأ بـ https://'}; render(); return; }
    S.cloud = {url, password: String(S.cloudDraft.password || '')};
    saveCloud(S.cloud);
    S.setup = null;
    await refreshState();
    S.msg = url
      ? (S.health?.ok ? {kind: 'ok', text: `متصل بـ ${url}`} : {kind: 'err', text: `مش قادر أوصل لـ ${url}`})
      : {kind: 'note', text: 'رجعت للسيرفر المحلي'};
    render();
    if (url && S.health?.ok) loadSetup();
    return;
  }
  if (act === 'cloud-clear') {
    S.cloud = {url: '', password: ''};
    S.cloudDraft = {url: '', password: ''};
    saveCloud(S.cloud);
    S.setup = null; S.tasks = []; S.projects = []; S.health = null;
    await refreshState();
    S.msg = {kind: 'note', text: 'رجعت للسيرفر المحلي'};
    render(); return;
  }
  if (act === 'reload-setup') { S.setup = null; render(); await loadSetup(); return; }
  if (act === 'add-scene') mutate(() => {
    const n = S.tl.scenes.length + 1;
    S.tl.scenes.push({id: `s${Date.now().toString(36)}`, type: 'text', durationSec: 3, kicker: '', text: `مشهد ${n}`});
    S.sel = S.tl.scenes.length - 1;
  });
  if (act === 'del-scene') mutate(() => { if (S.tl.scenes.length > 1) { S.tl.scenes.splice(S.sel, 1); S.sel = Math.max(0, S.sel - 1); } });
  if (act === 'dup-scene') mutate(() => {
    const c = JSON.parse(JSON.stringify(S.tl.scenes[S.sel]));
    c.id = `s${Date.now().toString(36)}`;
    S.tl.scenes.splice(S.sel + 1, 0, c); S.sel += 1;
  });
  if (act === 'dial') { S.scrub = Math.min(totalSec(), S.scrub + 1); const at = sceneAt(S.scrub); S.sel = at.i; render(); }
  if (act === 'new') { S.projectId = null; S.tl = blankTimeline(); S.sel = 0; S.scrub = 0; S.dirty = false; S.msg = {kind: 'note', text: 'مشروع جديد فاضي'}; render(); }
  if (act === 'save') {
    if (cloudOn()) {
      const r = await saveProjectCloud();
      if (r.ok) { S.problems = []; S.msg = {kind: 'ok', text: `اتحفظ على السحابة · ${r.id}`}; }
      else { S.msg = {kind: 'err', text: r.text}; S.problems = r.problems || []; }
      render(); return;
    }
    S.tl.meta.title = S.tl.meta.title || 'مشروع';
    const {status, body} = await api('/api/projects', {id: S.projectId, name: S.tl.meta.title, timeline: S.tl});
    if (body.ok) { S.projectId = body.project.id; S.dirty = false; S.problems = body.warnings || []; S.msg = {kind: 'ok', text: `اتحفظ «${body.project.name}»`}; }
    else { S.msg = {kind: 'err', text: 'المشروع مرفوض، صلّح الحقول دي:'}; S.problems = body.problems || []; }
    render();
  }
  if (act === 'export') {
    S.msg = {kind: 'note', text: 'بنتحقق من المشروع ونجهز المهمة…'}; S.problems = []; render();
    if (cloudOn()) {
      const saved = await saveProjectCloud();
      if (!saved.ok) { S.msg = {kind: 'err', text: saved.text}; S.problems = saved.problems || []; render(); return; }
      const {status, body} = await api(`/api/projects/${saved.id}/render`, {ratio: S.ratio});
      if (body.ok) {
        const run = body.run || {};
        const dispatched = run.dispatch === 'dispatched';
        S.activeTask = run.id;
        S.msg = dispatched
          ? {kind: 'ok', text: `التشغيل ${run.id} اتسجل واتبعت لـ GitHub Actions. تابع النتيجة من سجل المهام.`}
          : {kind: 'err', text: `التشغيل ${run.id} اتسجل بس ماتبعتش للرندر: ${run.dispatch || 'سبب غير معروف'}. مش هنقول إن فيه فيديو بيترندر.`};
        pollRun(run.id);
      } else if (status === 401) {
        S.msg = {kind: 'err', text: 'كلمة السر مرفوضة. راجعها في صفحة الإعداد.'};
      } else {
        S.msg = {kind: 'err', text: `التصدير مرفوض: ${body.error?.message || body.error || ''}`};
        S.problems = body.problems || [];
      }
      render(); return;
    }
    const save = await api('/api/projects', {id: S.projectId, name: S.tl.meta.title, timeline: S.tl});
    if (!save.body.ok) { S.msg = {kind: 'err', text: 'التصدير اتوقف: المشروع فيه أخطاء لازم تتصلح الأول.'}; S.problems = save.body.problems || []; render(); return; }
    S.projectId = save.body.project.id; S.dirty = false;
    const {status, body} = await api('/api/render', {projectId: S.projectId, timeline: S.tl, ratio: S.ratio, name: S.tl.meta.title});
    if (body.ok) {
      S.activeTask = body.task.id;
      S.msg = {kind: 'ok', text: `المهمة ${body.task.id} في الطابور${body.worker.started ? '، والعامل اتشغّل دلوقتي' : ''}. تابعها من سجل المهام.`};
      pollTask(body.task.id);
    } else if (status === 503) {
      S.msg = {kind: 'err', text: 'الرندر غير متصل: مقدرناش نشغّل العامل على الجهاز ده. مفيش مهمة اتعملت. شغّل npm run worker بنفسك وجرب تاني.'};
    } else {
      S.msg = {kind: 'err', text: `التصدير مرفوض: ${body.error?.message || ''}`}; S.problems = body.problems || [];
    }
    render();
  }
});

// Cloud saves go to D1 through the Worker: create once, then update in place.
async function saveProjectCloud() {
  S.tl.meta.title = S.tl.meta.title || 'مشروع';
  if (S.projectId) {
    const {status, body} = await api(`/api/projects/${S.projectId}`, {timeline: S.tl}, 'PUT');
    if (body.ok) { S.dirty = false; return {ok: true, id: S.projectId}; }
    return {ok: false, text: status === 401 ? 'كلمة السر مرفوضة.' : 'المشروع مرفوض، صلّح الحقول دي:', problems: body.problems || (body.error ? [body.error] : [])};
  }
  const {status, body} = await api('/api/projects', {name: S.tl.meta.title, timeline: S.tl});
  if (body.ok) { S.projectId = body.project.id; S.dirty = false; return {ok: true, id: body.project.id}; }
  return {ok: false, text: status === 401 ? 'كلمة السر مرفوضة.' : 'المشروع مرفوض، صلّح الحقول دي:', problems: body.problems || (body.error ? [body.error] : [])};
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
        ? {kind: 'ok', text: 'الفيديو خلص على GitHub Actions. هتلاقيه في سجل المهام.'}
        : {kind: 'err', text: `التشغيل فشل: ${t.error?.code || t.dispatch || 'من غير تفاصيل'}`};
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
        ? {kind: 'ok', text: `الفيديو خلص في ${t.renderSeconds}ث. هتلاقيه في سجل المهام.`}
        : {kind: 'err', text: t.state === 'stopped' ? 'المهمة اتوقفت: العامل بطل قبل ما تخلص. شغّل العامل وجرب تاني.' : `المهمة فشلت: ${t.error?.code || ''}`};
      render();
      return;
    }
    render();
  }
}

document.addEventListener('input', (e) => {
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
  else if (f === 'type') { sc.type = e.target.value; if (sc.type === 'bullets' && !sc.items) { sc.items = [sc.text || 'نقطة']; delete sc.text; } if (sc.type !== 'bullets' && !sc.text) sc.text = (sc.items || [])[0] || ''; render(); }
  else if (f === 'items') sc.items = e.target.value.split('\n').filter((x) => x.trim());
  else if (f === 'textByRatio') {
    const k = RATIO_KEY[S.ratio];
    sc.textByRatio = sc.textByRatio || {};
    if (e.target.value.trim()) sc.textByRatio[k] = e.target.value; else delete sc.textByRatio[k];
    if (!Object.keys(sc.textByRatio).length) delete sc.textByRatio;
  }
  else sc[f] = e.target.value;
});
// re-render text-heavy views without losing focus mid-typing
document.addEventListener('change', () => render());

setLang(initialLang());
(async () => { await refreshState(); render(); })();
