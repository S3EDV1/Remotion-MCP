// مونتاج — the Arabic editor, flatbed film transport design.
// One honest rule everywhere: the UI never says a video exists before the file
// is on disk, and never queues a render it cannot run.

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const api = async (path, opts) => {
  const r = await fetch(path, opts ? {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(opts)} : undefined);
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
};

window.addEventListener('hashchange', () => { S.route = location.hash.replace('#', '') || '/editor'; S.msg = null; render(); });

async function refreshState() {
  const {body} = await api('/api/state');
  if (body.worker) S.worker = body.worker;
  if (body.tasks) S.tasks = body.tasks;
  if (body.projects) S.projects = body.projects;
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
  const lampCls = w.alive ? (busy ? 'lamp busy' : 'lamp on') : 'lamp';
  const lampTxt = w.alive ? (busy ? 'العامل بيرندر' : 'العامل متصل') : 'الرندر غير متصل';
  const on = (r) => (S.route === r ? 'on' : '');
  return `
  <header class="console">
    <div class="brand">مو<b>ن</b>تاج<span class="brand-sub">FLATBED 35MM</span></div>
    <nav>
      <a href="#/editor" class="${on('/editor')}">طاولة المونتاج</a>
      <a href="#/projects" class="${on('/projects')}">المشاريع</a>
      <a href="#/tasks" class="${on('/tasks')}">سجل المهام</a>
    </nav>
    <div class="spacer"></div>
    <div class="pipeline" title="حالة خط الإنتاج">
      ${[['FEED', S.tl.scenes.length > 0, false], ['GATE', true, false], ['ENCODE', busy, busy], ['TAKEUP', S.tasks.some((t) => t.state === 'done'), false]]
        .map(([n, on, hot], i) => `${i ? '<span class="pconn"></span>' : ''}<span class="stn ${on ? 'on' : ''} ${hot ? 'busy' : ''}"><i></i>${n}</span>`).join('')}
    </div>
    <div class="leds">
      <span class="led on"><i></i>PWR</span>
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
  const TABS = [['scene', 'المشهد'], ['project', 'المشروع'], ['export', 'التصدير'], ['log', 'السجل'], ['json', 'المخرجات']];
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
        <button class="btn ghost small" data-act="save">احفظ المشروع</button>
        <button class="btn ghost small" data-act="new">مشروع جديد</button>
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
        <button class="btn ghost small" data-act="dup-scene">كرّر المشهد</button>
        <button class="btn ghost small" data-act="del-scene">احذف المشهد</button>
      </div>
    </div>` : '<div class="plate"><h3>المشهد</h3><p style="font-size:12px;color:var(--bone-dim)">مفيش مشاهد.</p></div>';

  const exportPanel = `
    <div class="plate">
      <h3>التصدير</h3>
      <div class="field"><label>المقاس</label><div class="seg">${seg}</div></div>
      <button class="btn" data-act="export">ولّد الفيديو</button>
      ${S.worker.alive ? '' : '<p style="font-size:12px;color:var(--bone-dim);margin-top:8px">العامل مش شغال دلوقتي. أول ما تدوس توليد هنحاول نشغّله على الجهاز ده؛ لو مقدرناش هنقولك بصراحة ومش هنعمل مهمة وهمية.</p>'}
    </div>`;

  const logPanel = `
    <div class="plate logplate">
      <h3>سجل التشغيل</h3>
      ${S.tasks.length ? S.tasks.slice(0, 6).map((t) => `<div class="logrow"><span class="nlamp ${t.state === 'done' ? 'ok' : t.state === 'running' ? 'run' : t.state === 'failed' ? 'bad' : ''}"></span><span class="logt">${esc(t.projectName || t.id)}</span><span class="logs">${STATE_AR[t.state] || t.state}</span></div>`).join('') : '<div class="logrow empty">مفيش تشغيل لسه — أول تصدير هيظهر هنا.</div>'}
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
      <div class="grow"><div class="t">${esc(p.name)}</div><div class="s">${p.scenes} مشاهد · آخر تعديل ${esc((p.updatedAt || '').slice(0, 16).replace('T', ' '))}</div></div>
      <button class="btn ghost small" data-open="${p.id}">افتح</button>
    </div>`).join('') : '<div class="card"><div class="grow">مفيش مشاريع محفوظة لسه. ابدأ من طاولة المونتاج واعمل احفظ.</div></div>';
  return `<div class="page"><h2>المشاريع المحفوظة</h2>${banner()}${list}</div>`;
}

const STATE_AR = {queued: 'في الانتظار', running: 'بيرندر', done: 'خلص', failed: 'فشل', stopped: 'اتوقف'};
function tasksPage() {
  const w = S.worker;
  const wtxt = w.alive ? `العامل شغال (pid ${w.pid})` : 'الرندر غير متصل: مفيش عامل شغال على الجهاز. شغّله بـ npm run worker، أو اعمل تصدير من المحرر وهو هيحاول يشغّله.';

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
            <span class="rl2">${esc((t.createdAt || '').slice(11, 19))}</span>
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
        <div class="t">${esc(t.projectName || t.id)} <span class="badge ${t.state}">${STATE_AR[t.state] || t.state}</span></div>
        <div class="s">${t.id} · ${RATIO_LABEL[t.ratio] || t.ratio} · ${esc((t.createdAt || '').slice(11, 19))}${t.renderSeconds != null ? ` · رندر في ${t.renderSeconds}ث` : ''}${t.bytes ? ` · ${Math.round(t.bytes / 1024)} ك.ب` : ''}</div>
        ${t.state === 'running' ? `<div class="meter"><i style="width:${t.progress}%"></i></div>` : ''}
        ${t.error ? `<div class="errtext">${esc(t.error.code)}: ${esc(t.error.message)}</div>` : ''}
      </div>
      ${t.videoUrl ? `<video class="player" controls preload="metadata" src="${t.videoUrl}"></video>` : ''}
    </div>`).join('') : '<div class="card"><div class="grow">مفيش مهام لسه.</div></div>';

  return `<div class="page"><h2>سجل المهام</h2><div class="banner ${w.alive ? 'okb' : 'note'}">${esc(wtxt)}</div>${timeline}<div class="runflow">${list}</div></div>`;
}

// ---------- render & events ----------
function render() {
  const page = S.route === '/projects' ? projectsPage() : S.route === '/tasks' ? tasksPage() : editorPage();
  $('#app').innerHTML = consoleBar() + page;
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
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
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
    S.tl.meta.title = S.tl.meta.title || 'مشروع';
    const {status, body} = await api('/api/projects', {id: S.projectId, name: S.tl.meta.title, timeline: S.tl});
    if (body.ok) { S.projectId = body.project.id; S.dirty = false; S.problems = body.warnings || []; S.msg = {kind: 'ok', text: `اتحفظ «${body.project.name}»`}; }
    else { S.msg = {kind: 'err', text: 'المشروع مرفوض، صلّح الحقول دي:'}; S.problems = body.problems || []; }
    render();
  }
  if (act === 'export') {
    S.msg = {kind: 'note', text: 'بنتحقق من المشروع ونجهز المهمة…'}; S.problems = []; render();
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

(async () => { await refreshState(); render(); })();
