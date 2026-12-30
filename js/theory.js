// Music theory helpers: scales, diatonic chords, voice leading.

export const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

/** Note names spelled for a key: flat keys use flats, sharp keys use sharps. */
export function spellingFor(scaleName, tonicPc) {
  const shift = scaleName === 'minor' || scaleName === 'dorian' ? 3 : scaleName === 'mixolydian' ? 5 : 0;
  const majorPc = (tonicPc + shift) % 12;
  return [5, 10, 3, 8, 1].includes(majorPc) ? FLATS : SHARPS;
}

export const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
};

export const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

const mod = (n, m) => ((n % m) + m) % m;

/** Scale degree (0-based, can be negative or >6) to MIDI note. */
export function degToMidi(scale, tonicMidi, deg) {
  const oct = Math.floor(deg / 7);
  return tonicMidi + scale[mod(deg, 7)] + 12 * oct;
}

/** Chord tone degrees (mod 7) of the diatonic chord built on `root`. */
export function chordDegrees(root, seventh = false) {
  const d = [root, root + 2, root + 4];
  if (seventh) d.push(root + 6);
  return d.map((x) => mod(x, 7));
}

/** Snap a melody degree to the nearest chord tone degree. */
export function snapToChord(deg, chordDegs, prefer = null) {
  let best = deg;
  let bestDist = Infinity;
  for (let off = -3; off <= 3; off++) {
    const cand = deg + off;
    if (chordDegs.includes(mod(cand, 7))) {
      let dist = Math.abs(off);
      if (prefer !== null && mod(cand, 7) === prefer) dist -= 0.6;
      if (dist < bestDist) {
        bestDist = dist;
        best = cand;
      }
    }
  }
  return best;
}

/** Voice a chord near the previous voicing (smooth voice leading). */
export function voiceChord(pcs, prev, lo = 52, hi = 74) {
  // build all candidate notes for each pitch class in range
  const options = pcs.map((pc) => {
    const out = [];
    for (let m = lo; m <= hi; m++) if (mod(m, 12) === pc) out.push(m);
    return out;
  });
  const center = prev && prev.length ? prev.reduce((a, b) => a + b, 0) / prev.length : (lo + hi) / 2 - 2;
  let best = null;
  let bestCost = Infinity;
  // brute force small search (<= 4 notes, ~2 options each)
  const rec = (i, acc) => {
    if (i === options.length) {
      const sorted = [...acc].sort((a, b) => a - b);
      const span = sorted[sorted.length - 1] - sorted[0];
      if (span > 14) return;
      let cost = 0;
      if (prev && prev.length) {
        const ps = [...prev].sort((a, b) => a - b);
        for (let k = 0; k < sorted.length; k++) cost += Math.abs(sorted[k] - (ps[k] ?? ps[ps.length - 1]));
      } else {
        cost = Math.abs(sorted.reduce((a, b) => a + b, 0) / sorted.length - center) * 2;
      }
      // avoid muddy close intervals in low register
      for (let k = 1; k < sorted.length; k++) if (sorted[k] - sorted[k - 1] < 2) cost += 6;
      if (cost < bestCost) {
        bestCost = cost;
        best = sorted;
      }
      return;
    }
    for (const m of options[i]) {
      acc.push(m);
      rec(i + 1, acc);
      acc.pop();
    }
  };
  rec(0, []);
  return best || pcs.map((pc) => 60 + pc);
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];

/** Human readable chord name, e.g. "Am7" */
export function chordName(scale, tonicPc, rootDeg, seventh, names = NOTE_NAMES) {
  const tones = [0, 2, 4, 6].map((o) => degToMidi(scale, tonicPc, rootDeg + o));
  const third = tones[1] - tones[0];
  const fifth = tones[2] - tones[0];
  const sev = tones[3] - tones[0];
  let q = third === 4 ? '' : 'm';
  if (fifth === 6) q = 'dim';
  let s = '';
  if (seventh) s = sev === 11 ? (q === '' ? 'maj7' : 'maj7') : '7';
  const name = names[mod(tones[0], 12)] + (q === 'dim' && seventh ? 'm7b5' : q + s);
  const roman = third === 4 ? ROMAN[rootDeg % 7] : ROMAN[rootDeg % 7].toLowerCase();
  return { name, roman };
}
