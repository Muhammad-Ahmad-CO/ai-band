// Seeded generative composer. compose(params) -> a complete song description:
// bars with chords, and a sorted list of timed events (in beats) for every part.
// Same params -> same song, on any device.

import { makeRng } from './rng.js';
import { SCALES, degToMidi, chordDegrees, snapToChord, voiceChord, chordName, spellingFor } from './theory.js';
import { STYLES } from './styles.js';
import { analyzeLine, expandForSinging } from './lyrics.js';

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const mod = (n, m) => ((n % m) + m) % m;
export const normLine = (s) => (s || '').replace(/\s+/g, ' ').trim();

export function defaultsFor(line, mood, v = 0) {
  const st = STYLES[mood];
  const rng = makeRng(`${normLine(line).toLowerCase()}|${mood}|${v}|defaults`);
  return { bpm: rng.int(st.bpm[0], st.bpm[1]), key: rng.pick(st.keys) };
}

/** Swing: delays off-beat subdivisions. unit = 1 beat (8th swing) or 0.5 (16th swing). */
function swingMap(t, unit, amount) {
  if (!amount) return t;
  const q = t / unit;
  const base = Math.floor(q + 1e-9);
  const p = q - base;
  const m = 0.5 + amount / 6; // amount 1 -> triplet feel
  const f = p < 0.5 ? p * (m / 0.5) : m + (p - 0.5) * ((1 - m) / 0.5);
  return (base + f) * unit;
}

function makeContour(rng, len, lo = -3, hi = 5) {
  const c = [0];
  let cur = 0;
  for (let i = 1; i < len; i++) {
    const arch = i < len * 0.55 ? 1 : -1;
    let step = rng.weighted([-3, -2, -1, 0, 1, 2, 3], [1, 3, 7, 3, 7, 3, 1]);
    if (rng.chance(0.3)) step += arch;
    cur = clamp(cur + step, lo, hi);
    c.push(cur);
  }
  return c;
}

function resample(arr, len) {
  if (!arr || !arr.length) return null;
  const out = [];
  for (let i = 0; i < len; i++) out.push(arr[Math.min(arr.length - 1, Math.floor((i * arr.length) / len))]);
  return out;
}

/** Rhythm for one sung phrase: syllable onsets/durations within G slots. */
function makeRhythm(rng, units, G, slot) {
  const n = units.length;
  const tailRest = G >= 24 ? 2 : 1;
  let extra = G - tailRest - n;
  let start = 0;
  if (extra >= 6 && rng.chance(0.55)) {
    start = slot === 0.5 ? 1 : 2;
    extra -= start;
  }
  const lens = new Array(n).fill(1);
  const finalBonus = Math.min(extra, Math.max(1, Math.round(extra * 0.3)));
  lens[n - 1] += Math.max(0, finalBonus);
  extra -= Math.max(0, finalBonus);
  const maxLen = Math.round(2 / slot); // cap inner notes at 2 beats
  let guard = 0;
  while (extra > 0 && guard++ < 500) {
    // prefer extensions that move the next onset onto a beat, and at word ends
    const weights = [];
    let pos = start;
    for (let i = 0; i < n; i++) {
      pos += lens[i];
      if (i === n - 1 || lens[i] >= maxLen) {
        weights.push(0);
        continue;
      }
      const nextOnsetBeat = (pos + 1) * slot;
      const onBeat = Math.abs(nextOnsetBeat - Math.round(nextOnsetBeat)) < 1e-6;
      let w = units[i].wordEnd ? 3 : 1;
      if (onBeat) w *= 2.5;
      weights.push(w);
    }
    if (weights.every((w) => w === 0)) {
      lens[n - 1] += extra;
      break;
    }
    const idx = rng.weighted([...weights.keys()], weights);
    lens[idx]++;
    extra--;
  }
  const notes = [];
  let pos = start;
  for (let i = 0; i < n; i++) {
    let dur = lens[i] * slot;
    if (units[i].wordEnd && lens[i] >= 2 && i < n - 1 && rng.chance(0.35)) dur -= slot; // breath between words
    notes.push({ on: pos * slot, dur: Math.max(slot * 0.9, dur * 0.96) });
    pos += lens[i];
  }
  return notes;
}

export function compose(params) {
  const mood = STYLES[params.mood] ? params.mood : 'happy';
  const st = STYLES[mood];
  const v = params.v | 0;
  const line = normLine(params.line) || 'la la la la';
  const seedLine = line.toLowerCase();
  const d = defaultsFor(line, mood, v);
  const bpm = clamp(Math.round(params.bpm ?? d.bpm), 60, 160); // same range as the slider
  const key = params.key == null || params.key === 'auto' ? d.key : mod(params.key | 0, 12);
  const hum = Array.isArray(params.hum) && params.hum.length >= 3 ? params.hum.slice(0, 16) : null;

  const melRng = makeRng(`${seedLine}|${v}|melody`); // shared across moods: the tune survives a mood change
  const styRng = makeRng(`${seedLine}|${mood}|${v}|style`);
  const scale = SCALES[st.scale];
  const names = spellingFor(st.scale, key);

  const analysis = expandForSinging(analyzeLine(line));
  const units = analysis.units.slice(0, 48);
  if (units.length) units[units.length - 1] = { ...units[units.length - 1], wordEnd: true };
  const n = units.length;

  // ---------- structure ----------
  const P = n <= 11 ? 2 : 4; // verse phrase length in bars
  const Pc = Math.min(4, P * 2); // chorus phrases are longer: the "lift"
  const plan = [
    ['intro', 2],
    ['verse', 8],
    ['chorus', 8],
    ['verse', 4],
    ['chorus', 8],
    ['outro', 4],
  ];
  const sections = [];
  let barCursor = 0;
  for (const [name, len] of plan) {
    sections.push({ name, startBar: barCursor, bars: len });
    barCursor += len;
  }
  const totalBars = barCursor;

  // ---------- harmony ----------
  const vProg = styRng.pick(st.verseProgs);
  const cProg = styRng.pick(st.chorusProgs);
  const leadIn = st.scale === 'major' ? 4 : 6;
  const cadence = st.scale === 'major' ? [3, 4, 0, 0] : st.scale === 'mixolydian' ? [3, 6, 0, 0] : [5, 6, 0, 0];
  const bars = [];
  let prevVoicing = null;
  for (const sec of sections) {
    for (let i = 0; i < sec.bars; i++) {
      let deg;
      if (sec.name === 'intro') deg = vProg[i % 4];
      else if (sec.name === 'verse') deg = i === sec.bars - 1 ? leadIn : vProg[i % 4];
      else if (sec.name === 'chorus') deg = cProg[i % 4];
      else deg = cadence[i];
      const seventh = st.sevenths && !(sec.name === 'outro' && i === sec.bars - 1 && mood === 'sad');
      const degs = chordDegrees(deg, seventh);
      const pcs = [0, 2, 4, 6].slice(0, seventh ? 4 : 3).map((o) => mod(degToMidi(scale, key, deg + o), 12));
      const voicing = voiceChord(pcs, prevVoicing, 52, 72);
      prevVoicing = voicing;
      const rootPc = pcs[0];
      const { name, roman } = chordName(scale, key, deg, seventh, names);
      bars.push({
        index: bars.length,
        section: sec.name,
        secBar: i,
        secBars: sec.bars,
        deg,
        degs,
        pcs,
        voicing,
        bassRoot: 36 + rootPc,
        name,
        roman,
        start: bars.length * 4,
      });
    }
  }
  const chordAt = (beat) => bars[clamp(Math.floor(beat / 4), 0, bars.length - 1)];

  // ---------- melody ----------
  let melTonic = 60 + key;
  if (melTonic > 65) melTonic -= 12;
  const vBase = 2 + melRng.int(0, 2);
  const cBase = vBase + (melRng.chance(0.5) ? 2 : 3);
  const gridFor = (barsLen) => {
    let slot = 0.5;
    if (n + 3 > barsLen * 8) slot = 0.25;
    return { slot, G: Math.round((barsLen * 4) / slot) };
  };
  const vg = gridFor(P);
  const cg = gridFor(Pc);
  const verseRhythm = makeRhythm(melRng, units, vg.G, vg.slot);
  const chorusRhythm = makeRhythm(melRng, units, cg.G, cg.slot);
  const verseContour = resample(hum, n) || makeContour(melRng, n);
  const chorusContour = makeContour(melRng, n, -2, 5);
  const answer = (contour) => contour.map((c, i) => (i >= contour.length - 3 ? c - 1 - (i - (contour.length - 3)) : c));

  const events = [];
  const phrases = [];
  let lastDeg = vBase;

  const singPhrase = (startBar, rhythm, contour, base, ending, section, opts = {}) => {
    const startBeat = startBar * 4;
    const notes = [];
    let prev = lastDeg;
    rhythm.forEach((r, i) => {
      const absBeat = startBeat + r.on;
      const ch = chordAt(absBeat + 0.01);
      let deg = base + contour[i % contour.length];
      const strong = Math.abs(r.on - Math.round(r.on)) < 1e-6 || r.dur >= 1;
      if (strong) deg = snapToChord(deg, ch.degs);
      if (i === rhythm.length - 1) {
        const prefer = ending === 'close' ? (ch.degs.includes(0) ? 0 : ch.degs[0]) : ch.degs[1];
        deg = snapToChord(deg, ch.degs, prefer);
      }
      while (deg - prev > 5) deg -= 7;
      while (prev - deg > 5) deg += 7;
      while (deg > base + 8) deg -= 7;
      while (deg < base - 6) deg += 7;
      let midi = degToMidi(scale, melTonic, deg);
      while (midi > 79) midi -= 12;
      while (midi < 52) midi += 12;
      notes.push({ t: absBeat, d: r.dur, midi, deg, unit: i });
      prev = deg;
    });
    lastDeg = prev;
    const id = phrases.length;
    const first = notes[0];
    const last = notes[notes.length - 1];
    const phrase = {
      type: 'phrase',
      id,
      t: first.t,
      d: last.t + last.d - first.t,
      section,
      avgMidi: notes.reduce((a, b) => a + b.midi, 0) / notes.length,
      speak: !!opts.speak,
    };
    phrases.push(phrase);
    if (!opts.leadOnly) {
      events.push(phrase);
      notes.forEach((nt, i) => {
        const u = units[nt.unit];
        const prevNote = notes[i - 1];
        events.push({
          type: 'vox',
          t: nt.t,
          d: nt.d,
          midi: nt.midi,
          vowel: u.vowel,
          onset: u.onset,
          unit: nt.unit,
          phrase: id,
          glideFrom: prevNote && prevNote.t + prevNote.d > nt.t - 0.3 && !units[nt.unit - 1]?.wordEnd ? prevNote.midi : null,
          vel: i === 0 || strongBeat(nt.t) ? 0.95 : 0.82,
        });
      });
    }
    return notes;
  };
  const strongBeat = (t) => Math.abs(t - Math.round(t)) < 1e-6;

  for (const sec of sections) {
    if (sec.name === 'verse') {
      const count = Math.floor(sec.bars / P);
      for (let k = 0; k < count; k++) {
        const isLast = k === count - 1;
        const contour = k % 2 === 1 ? answer(verseContour) : verseContour;
        singPhrase(sec.startBar + k * P, verseRhythm, contour, vBase, isLast ? 'open' : k % 2 ? 'close' : 'open', 'verse', { speak: k === 0 });
      }
    } else if (sec.name === 'chorus') {
      const count = Math.floor(sec.bars / Pc);
      for (let k = 0; k < count; k++) {
        const contour = k % 2 === 1 ? answer(chorusContour) : chorusContour;
        const notes = singPhrase(sec.startBar + k * Pc, chorusRhythm, contour, cBase, k === count - 1 ? 'close' : 'open', 'chorus', { speak: k === 0 });
        if (st.lead.chorus === 'double') {
          notes.forEach((nt) => events.push({ type: 'lead', t: nt.t, d: nt.d, midi: nt.midi + 12, vel: 0.32, inst: st.lead.inst }));
        }
      }
    } else if (sec.name === 'outro') {
      singPhrase(sec.startBar, verseRhythm.filter((r) => r.on < Math.min(P, 2) * 4 + 4), verseContour, vBase, 'close', 'outro', { speak: true });
    }
  }

  // intro lead hint: the verse tune, played by the lead instrument over the intro
  {
    const saved = lastDeg;
    lastDeg = vBase;
    const hint = singPhrase(0, verseRhythm.filter((r) => r.on < 7.5), verseContour, vBase, 'open', 'intro', { leadOnly: true });
    phrases.pop();
    lastDeg = saved;
    hint.forEach((nt) => events.push({ type: 'lead', t: nt.t, d: Math.min(nt.d, 8 - nt.t), midi: nt.midi + 12, vel: 0.5, inst: st.lead.inst }));
  }

  // ---------- drums ----------
  const kitVel = { X: 1, x: 0.78, g: 0.32 };
  for (const bar of bars) {
    const sec = bar.section;
    let pat;
    if (sec === 'outro') pat = bar.secBar < 2 ? st.drums.chorus : bar.secBar === 2 ? st.drums.verse : { kick: 'X...............' };
    else pat = st.drums[sec] || {};
    const isFillBar = (sec === 'verse' || sec === 'chorus') && bar.secBar === bar.secBars - 1 && bar.index < totalBars - 5;
    const isIntroEnd = sec === 'intro' && bar.secBar === bar.secBars - 1;
    const barEvents = [];
    for (const [inst, str] of Object.entries(pat)) {
      if (inst === 'rolls') continue;
      for (let s = 0; s < 16; s++) {
        const c = str[s];
        if (!kitVel[c]) continue;
        let vel = kitVel[c] * (0.92 + styRng.next() * 0.08);
        if (inst === 'hat' || inst === 'shaker') vel *= s % 4 === 0 ? 1 : s % 2 === 0 ? 0.8 : 0.6;
        if (inst === 'hat' && pat.rolls && s % 2 === 0 && s < 14 && styRng.chance(0.1)) {
          const hits = styRng.pick([3, 4, 6]);
          for (let h = 0; h < hits; h++) barEvents.push({ type: 'hat', t: bar.start + s * 0.25 + (h * 0.5) / hits, vel: 0.35 + 0.3 * (h / hits), step: s });
          s++; // skip next 16th
          continue;
        }
        barEvents.push({ type: inst, t: bar.start + s * 0.25, vel, step: s });
      }
    }
    const fill = isFillBar ? st.drums.fill : isIntroEnd && mood !== 'sad' ? st.drums.fill : null;
    let finalEvents = barEvents;
    if (fill && fill !== 'none') {
      const from = fill === 'dhol' ? 8 : 12;
      finalEvents = barEvents.filter((e) => e.step < from || e.type === 'kick' || e.type === 'dholLo');
      for (let s = from; s < 16; s++) {
        const k = (s - from) / (16 - from);
        if (fill === 'snare') finalEvents.push({ type: 'snare', t: bar.start + s * 0.25, vel: 0.35 + 0.6 * k, step: s });
        if (fill === 'tom') finalEvents.push({ type: s < 14 ? 'tomH' : 'tomL', t: bar.start + s * 0.25, vel: 0.6 + 0.35 * k, step: s });
        if (fill === 'dhol') finalEvents.push({ type: 'dholHi', t: bar.start + s * 0.25, vel: 0.4 + 0.55 * k, step: s });
      }
    } else if (fill === 'none') {
      finalEvents = barEvents.filter((e) => e.step < 10 || e.type === 'hat');
    }
    events.push(...finalEvents);
    if ((sec === 'chorus' && bar.secBar === 0) || (sec === 'outro' && bar.secBar === 3) || (sec === 'verse' && bar.index === 2)) {
      events.push({ type: 'crash', t: bar.start, vel: sec === 'verse' ? 0.55 : 0.85 });
    }
    // bass that follows the kick (808 style)
    if (st.bass.follow === 'kick' && sec !== 'intro') {
      const kicks = finalEvents.filter((e) => e.type === 'kick').sort((a, b) => a.t - b.t);
      kicks.forEach((kEv, i) => {
        const end = i < kicks.length - 1 ? kicks[i + 1].t : bar.start + 4;
        let midi = bar.bassRoot;
        if (i === kicks.length - 1 && kicks.length > 1 && styRng.chance(0.35)) midi += styRng.pick([12, 7]);
        const glide = i > 0 && midi !== bar.bassRoot && styRng.chance(0.6);
        events.push({ type: 'bass', t: kEv.t, d: Math.max(0.25, end - kEv.t - 0.05), midi, vel: kEv.vel, inst: '808', glideFrom: glide ? bar.bassRoot : null });
      });
    }
  }

  // ---------- bass (pattern based) ----------
  if (!st.bass.follow) {
    for (const bar of bars) {
      if (bar.section === 'intro') continue;
      const next = bars[bar.index + 1] || bar;
      let str = bar.section === 'chorus' ? st.bass.chorus : st.bass.verse;
      if (bar.section === 'outro' && bar.secBar === 3) str = 'R---------------';
      for (let s = 0; s < 16; s++) {
        const c = str[s];
        if (c === '-' || c === '.') continue;
        let len = 1;
        while (s + len < 16 && str[s + len] === '-') len++;
        let midi = bar.bassRoot;
        if (c === '5') midi += 7;
        if (c === 'o') midi += 12;
        if (c === 'a') midi = next.bassRoot === bar.bassRoot ? bar.bassRoot + 7 : next.bassRoot - 1;
        const vel = (s % 4 === 0 ? 0.95 : 0.78) * (0.94 + styRng.next() * 0.06);
        events.push({ type: 'bass', t: bar.start + s * 0.25, d: len * 0.25 * 0.92, midi, vel, inst: st.bass.inst });
      }
    }
  }

  // ---------- chords / pads / arps ----------
  for (const bar of bars) {
    const sec = bar.section;
    const lastBar = sec === 'outro' && bar.secBar === 3;
    if (sec === 'intro' || lastBar) {
      events.push({ type: 'chord', t: bar.start, d: lastBar ? 6 : 4, notes: bar.voicing, vel: lastBar ? 0.6 : 0.45, inst: st.padInst });
      if (lastBar && st.comp.inst !== st.padInst) events.push({ type: 'chord', t: bar.start, d: 6, notes: bar.voicing, vel: 0.6, inst: st.comp.inst });
      continue;
    }
    const pattern = sec === 'chorus' || (sec === 'outro' && bar.secBar < 2) ? st.comp.chorus : st.comp.verse;
    if (pattern === 'arp8') {
      const order = bar.voicing.length === 4 ? [0, 1, 2, 3, 2, 1, 2, 3] : [0, 1, 2, 1, 2, 1, 0, 1];
      events.push({ type: 'chord', t: bar.start, d: 3.8, notes: [bar.voicing[0] - 12], vel: 0.55, inst: st.comp.inst });
      order.forEach((o, i) => {
        events.push({ type: 'chord', t: bar.start + i * 0.5, d: 1.2, notes: [bar.voicing[o] + (i >= 4 && o === 3 ? 0 : 0)], vel: i === 0 ? 0.5 : 0.38, inst: st.comp.inst });
      });
    } else {
      for (let s = 0; s < 16; s++) {
        if (pattern[s] !== 'x') continue;
        let len = 1;
        while (s + len < 16 && pattern[s + len] === '-') len++;
        events.push({ type: 'chord', t: bar.start + s * 0.25, d: len * 0.25, notes: bar.voicing, vel: s % 4 === 0 ? 0.55 : 0.45, inst: st.comp.inst });
      }
    }
    if (st.comp.pad === 'chorus' && sec === 'chorus') {
      events.push({ type: 'chord', t: bar.start, d: 4, notes: bar.voicing, vel: 0.3, inst: st.padInst });
    }
    if (st.arp && sec === st.arp.section) {
      const tones = [...bar.voicing.map((m) => m + 12), bar.voicing[0] + 24];
      const seq = [0, 1, 2, 3, 2, 1, 2, 3].map((i) => tones[Math.min(i, tones.length - 1)]);
      for (let s = 0; s < 16; s++) {
        events.push({ type: 'lead', t: bar.start + s * st.arp.rate, d: st.arp.rate * 0.8, midi: seq[s % seq.length], vel: s % 4 === 0 ? 0.3 : 0.2, inst: 'arpPluck' });
      }
    }
  }

  // ---------- fx ----------
  for (const sec of sections) {
    if (sec.name === 'chorus' && st.riser) events.push({ type: 'riser', t: (sec.startBar - 1) * 4, d: 4 });
  }
  if (st.ambience) events.push({ type: 'ambience', t: 0, d: totalBars * 4 + 6, kind: st.ambience });
  for (const bar of bars) events.push({ type: 'bar', t: bar.start, bar: bar.index, section: bar.section });

  // ---------- swing + sort ----------
  const noSwing = new Set(['bar', 'phrase', 'ambience', 'riser', 'crash']);
  for (const e of events) {
    if (!noSwing.has(e.type) && st.swing) e.t = swingMap(e.t, st.swingUnit, st.swing);
  }
  const order = { bar: 0, phrase: 1, kick: 2 };
  events.sort((a, b) => a.t - b.t || (order[a.type] ?? 5) - (order[b.type] ?? 5));

  return {
    line,
    mood,
    v,
    bpm,
    key,
    keyName: names[key] + (st.scale === 'major' ? '' : st.scale === 'minor' ? 'm' : ' mixo'),
    scaleName: st.scale,
    style: st,
    styleName: st.label,
    bars,
    sections,
    events,
    phrases,
    units,
    repeats: analysis.repeats || 1,
    lang: analysis.lang,
    hum,
    totalBeats: totalBars * 4,
    secPerBeat: 60 / bpm,
    duration: (totalBars * 4 * 60) / bpm + 3,
  };
}
