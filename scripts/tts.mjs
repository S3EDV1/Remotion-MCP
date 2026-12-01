// Generate speech with Piper for one line of text, and print what was produced.
//   node scripts/tts.mjs "أهلاً بكم" [out.wav]
// Needs the engine (pip install piper-tts, GPL-3.0-or-later) and the voice model (CC BY 4.0);
// see the Piper section of the README. Nothing large is stored in this repo.
import {piperStatus, synthesize, licenceRecord, writeSidecar} from '../core/piper.mjs';

const text = process.argv[2];
const out = process.argv[3];
const st = await piperStatus();
if (!st.ok) {
  console.error(JSON.stringify({ok: false, engine: st.engine, voice: st.voice}, null, 2));
  process.exit(2);
}
try {
  const r = await synthesize({text, outPath: out});
  const side = writeSidecar(r, `${r.path}.licence.json`);
  console.log(JSON.stringify({ok: true, file: r.path, licenceFile: side, ...licenceRecord(r)}, null, 2));
} catch (e) {
  console.error(JSON.stringify({ok: false, code: e.code, message: e.message, detail: e.detail}, null, 2));
  process.exit(1);
}
