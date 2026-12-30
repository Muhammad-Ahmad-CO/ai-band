import { compose } from '../js/composer.js';
import { analyzeLine } from '../js/lyrics.js';
import { MOODS } from '../js/styles.js';
import { segmentNotes, toDegrees } from '../js/hum.js';

let fail = 0;
const ok = (c, msg) => { if (!c) { fail++; console.log('FAIL', msg); } else console.log('ok  ', msg); };

for (const l of ['Mehndi ki raat hai, dil mein baraat hai', 'We drove all night chasing the city lights', 'My protein shake has more muscles than me', 'house time little', 'دل کی بات', 'こんにちは世界', 'hi']) {
  const a = analyzeLine(l);
  console.log(l, '=>', a.units.map(u => u.text).join('|'), a.lang);
}

const line = 'We drove all night chasing the city lights';
const a = JSON.stringify(compose({ line, mood: 'night', v: 0 }).events);
const b = JSON.stringify(compose({ line, mood: 'night', v: 0 }).events);
ok(a === b, 'deterministic: same input -> same song');
ok(a !== JSON.stringify(compose({ line, mood: 'night', v: 1 }).events), 'variation changes song');

for (const m of MOODS) {
  const s = compose({ line, mood: m });
  const types = {};
  for (const e of s.events) types[e.type] = (types[e.type] || 0) + 1;
  const bad = s.events.filter(e => !Number.isFinite(e.t) || (e.d != null && !(e.d > 0)) || (e.midi != null && !Number.isFinite(e.midi)));
  ok(bad.length === 0, `${m}: all events finite (${s.events.length} events, ${s.bpm} bpm, ${s.keyName}, ${s.duration.toFixed(0)}s)`);
  const vox = s.events.filter(e => e.type === 'vox');
  const range = [Math.min(...vox.map(v => v.midi)), Math.max(...vox.map(v => v.midi))];
  ok(range[0] >= 52 && range[1] <= 79, `${m}: vocal range ${range}`);
  console.log('   chords:', s.bars.map(b => b.name).join(' '));
  console.log('   types:', JSON.stringify(types));
  // melody notes on strong beats should be chord tones
  let strong = 0, inChord = 0;
  for (const v of vox) {
    if (Math.abs(v.t - Math.round(v.t)) < 1e-6) {
      strong++;
      const bar = s.bars[Math.floor(v.t / 4)];
      if (bar.pcs.includes(((v.midi % 12) + 12) % 12)) inChord++;
    }
  }
  ok(inChord / strong > 0.95, `${m}: strong-beat melody notes are chord tones (${inChord}/${strong})`);
}
// long line and non-latin
for (const l of ['a '.repeat(60), 'دل کی بات کہہ دو آج رات', '我爱你中国', 'x']) {
  const s = compose({ line: l, mood: 'sad' });
  ok(s.events.length > 100 && s.events.every(e => Number.isFinite(e.t)), `edge line "${l.slice(0, 20)}" composes (${s.units.length} units)`);
}
// hum
const frames = [];
for (const m of [60, 62, 64, 62, 67]) { for (let i = 0; i < 8; i++) frames.push(m + (Math.random() - 0.5) * 0.3); frames.push(null); }
const notes = segmentNotes(frames);
ok(notes.length === 5, 'hum segmentation finds 5 notes: ' + notes.map(n => n.toFixed(1)));
console.log('   degrees', toDegrees(notes));
const sh = compose({ line, mood: 'happy', hum: toDegrees(notes) });
ok(sh.events.length > 0, 'composes with hum seed');
process.exit(fail ? 1 : 0);
