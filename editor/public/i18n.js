// UI language. Every string the shell shows lives here, so adding a language is a
// data change: add an entry to STRINGS and a line to LANGS. Arabic is the source
// language of this project and stays complete; English covers the same keys.
export const LANGS = [
  {code: 'ar', label: 'العربية', dir: 'rtl'},
  {code: 'en', label: 'English', dir: 'ltr'},
];

export const STRINGS = {
  ar: {
    'app.name': 'مونتاج',
    'app.sub': 'FLATBED 35MM',
    'nav.editor': 'طاولة المونتاج',
    'nav.projects': 'المشاريع',
    'nav.tasks': 'سجل المهام',
    'nav.settings': 'الإعدادات',
    'page.projects': 'المشاريع المحفوظة',
    'page.tasks': 'سجل المهام',
    'page.settings': 'الإعدادات',
    'lamp.cloud.on': 'متصل بالسحابة',
    'lamp.cloud.busy': 'السحابة بترندر',
    'lamp.cloud.off': 'السحابة مش متصلة',
    'lamp.worker.on': 'العامل متصل',
    'lamp.worker.busy': 'العامل بيرندر',
    'lamp.worker.off': 'الرندر غير متصل',
    'state.queued': 'في الانتظار',
    'state.dispatched': 'اتبعت لـ Actions',
    'state.running': 'بيرندر',
    'state.done': 'خلص',
    'state.failed': 'فشل',
    'state.stopped': 'اتوقف',
    'tab.scene': 'المشهد',
    'tab.project': 'المشروع',
    'tab.export': 'التصدير',
    'tab.log': 'السجل',
    'tab.json': 'المخرجات',
    'btn.save': 'احفظ المشروع',
    'btn.new': 'مشروع جديد',
    'btn.render': 'ولّد الفيديو',
    'btn.open': 'افتح',
    'btn.dup': 'كرّر المشهد',
    'btn.del': 'احذف المشهد',
    'btn.connect': 'اتصل واحفظ',
    'btn.local': 'ارجع للسيرفر المحلي',
    'btn.reload': 'اقرأ تاني',
    'btn.video': 'شغّل الفيديو',
    'empty.projects': 'مفيش مشاريع محفوظة لسه. ابدأ من طاولة المونتاج واعمل احفظ.',
    'empty.tasks': 'مفيش مهام لسه.',
    'empty.runs': 'مفيش تشغيل لسه — أول تصدير هيظهر هنا.',
    'settings.language': 'لغة الواجهة',
    'settings.language.note': 'التبديل بيغيّر لغة الواجهة بس، مش محتوى المشروع.',
    'settings.connection': 'الاتصال بالسيرفر',
    'settings.checklist': 'قائمة الإعداد',
    'settings.checklist.note': 'الأرقام دي مقروءة من السيرفر نفسه: الحاجة إما موجودة أو لأ، والقيم نفسها مش بتطلع للمتصفح.',
    'settings.required': 'مطلوب',
    'settings.optional': 'اختياري',
    'settings.set': 'مضبوط',
    'settings.missing': 'ناقص',
    'settings.optionalOff': 'مش مضبوط (اختياري)',
    'settings.ready': 'كل الحاجات المطلوبة مضبوطة على السيرفر.',
    'settings.notReady': 'فيه حاجات مطلوبة ناقصة: الرندر الحقيقي مش هيشتغل قبل ما تتضبط.',
    'settings.localOnly': 'قائمة الإعداد بتتقرأ من السيرفر السحابي. حط عنوان الـ API فوق الأول.',
    'settings.apiUrl': 'عنوان الـ API',
    'settings.password': 'كلمة السر المشتركة (لو مفعّلة على السيرفر)',
    'settings.storageNote': 'عنوان السيرفر وكلمة السر بيتحفظوا في المتصفح ده بس، ومش بيتبعتوا لأ أي مكان غير سيرفرك.',
    'settings.onLocal': 'حالياً على السيرفر المحلي (npm run editor).',
    'settings.unlocks': 'بيفتح',
    'settings.how': 'إزاي',
    'settings.connectedTo': 'متصل بـ {url}',
    'settings.gateLocked': 'البوابة مقفولة بكلمة سر',
    'settings.gateOpen': 'البوابة مفتوحة بدون كلمة سر',
    'settings.unreachable': 'مش قادر أوصل لـ {url}',
  },
  en: {
    'app.name': 'Montaj',
    'app.sub': 'FLATBED 35MM',
    'nav.editor': 'Edit table',
    'nav.projects': 'Projects',
    'nav.tasks': 'Run log',
    'nav.settings': 'Settings',
    'page.projects': 'Saved projects',
    'page.tasks': 'Run log',
    'page.settings': 'Settings',
    'lamp.cloud.on': 'Cloud connected',
    'lamp.cloud.busy': 'Cloud rendering',
    'lamp.cloud.off': 'Cloud not connected',
    'lamp.worker.on': 'Worker connected',
    'lamp.worker.busy': 'Worker rendering',
    'lamp.worker.off': 'Render not connected',
    'state.queued': 'Queued',
    'state.dispatched': 'Sent to Actions',
    'state.running': 'Rendering',
    'state.done': 'Done',
    'state.failed': 'Failed',
    'state.stopped': 'Stopped',
    'tab.scene': 'Scene',
    'tab.project': 'Project',
    'tab.export': 'Export',
    'tab.log': 'Log',
    'tab.json': 'JSON',
    'btn.save': 'Save project',
    'btn.new': 'New project',
    'btn.render': 'Render video',
    'btn.open': 'Open',
    'btn.dup': 'Duplicate scene',
    'btn.del': 'Delete scene',
    'btn.connect': 'Connect and save',
    'btn.local': 'Back to local server',
    'btn.reload': 'Read again',
    'btn.video': 'Play video',
    'empty.projects': 'No saved projects yet. Start on the edit table and save.',
    'empty.tasks': 'No runs yet.',
    'empty.runs': 'No renders yet. The first export shows up here.',
    'settings.language': 'Interface language',
    'settings.language.note': 'This switches the interface only, never your project content.',
    'settings.connection': 'Server connection',
    'settings.checklist': 'Setup checklist',
    'settings.checklist.note': 'These come from the server itself: each piece is either there or not, and the values never reach the browser.',
    'settings.required': 'required',
    'settings.optional': 'optional',
    'settings.set': 'set',
    'settings.missing': 'missing',
    'settings.optionalOff': 'not set (optional)',
    'settings.ready': 'Every required piece is set on the server.',
    'settings.notReady': 'Required pieces are missing: a real render will not work until they are set.',
    'settings.localOnly': 'The checklist is read from the cloud server. Put the API address above first.',
    'settings.apiUrl': 'API address',
    'settings.password': 'Shared password (if the server has one)',
    'settings.storageNote': 'The address and password are stored in this browser only, and are sent nowhere except your own server.',
    'settings.onLocal': 'Currently on the local server (npm run editor).',
    'settings.unlocks': 'unlocks',
    'settings.how': 'how',
    'settings.connectedTo': 'Connected to {url}',
    'settings.gateLocked': 'the gate is locked with a password',
    'settings.gateOpen': 'the gate is open, no password',
    'settings.unreachable': 'Cannot reach {url}',
  },
};

let current = 'ar';
export const lang = () => current;
export const dirOf = (code) => (LANGS.find((l) => l.code === code) || LANGS[0]).dir;

export function setLang(code) {
  current = STRINGS[code] ? code : 'ar';
  document.documentElement.lang = current;
  document.documentElement.dir = dirOf(current);
  try { localStorage.setItem('montaj.lang', current); } catch { /* private mode */ }
  return current;
}

export function initialLang() {
  try {
    const saved = localStorage.getItem('montaj.lang');
    if (saved && STRINGS[saved]) return saved;
  } catch { /* private mode */ }
  return 'ar';
}

// Missing key in a language falls back to the source language, never to the key,
// so a half-filled language still reads as sentences.
export function t(key, vars) {
  const table = STRINGS[current] || STRINGS.ar;
  let out = table[key] ?? STRINGS.ar[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) out = out.replace(`{${k}}`, String(v));
  return out;
}
