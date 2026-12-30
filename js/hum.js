// Hum-to-melody: records a few seconds from the mic, tracks pitch with
// autocorrelation, segments it into notes and returns a scale-degree contour.

function autoCorrelate(buf, sampleRate) {
  const SIZE = buf.length;
  let rms = 0;
  for (let i = 0; i < SIZE; i++) rms += buf[i] * buf[i];
  rms = Math.sqrt(rms / SIZE);
  if (rms < 0.012) return { freq: -1, rms };
  // trim to the region between first/last threshold crossings
  let r1 = 0;
  let r2 = SIZE - 1;
  const thres = 0.2;
  for (let i = 0; i < SIZE / 2; i++) if (Math.abs(buf[i]) < thres) { r1 = i; break; }
  for (let i = 1; i < SIZE / 2; i++) if (Math.abs(buf[SIZE - i]) < thres) { r2 = SIZE - i; break; }
  const b = buf.slice(r1, r2);
  const n = b.length;
  const minLag = Math.floor(sampleRate / 1000);
  const maxLag = Math.min(n - 1, Math.floor(sampleRate / 75));
  const c = new Float32Array(maxLag + 1);
  for (let lag = 0; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = 0; i < n - lag; i++) s += b[i] * b[i + lag];
    c[lag] = s;
  }
  let d = minLag;
  while (d < maxLag && c[d] > c[d + 1]) d++;
  let maxv = -1;
  let maxpos = -1;
  for (let i = d; i <= maxLag; i++) {
    if (c[i] > maxv) {
      maxv = c[i];
      maxpos = i;
    }
  }
  if (maxpos <= 0 || maxv < c[0] * 0.3) return { freq: -1, rms };
  let T0 = maxpos;
  const x1 = c[T0 - 1] || 0;
  const x2 = c[T0];
  const x3 = c[T0 + 1] || 0;
  const a = (x1 + x3 - 2 * x2) / 2;
  const bb = (x3 - x1) / 2;
  if (a) T0 = T0 - bb / (2 * a);
  return { freq: sampleRate / T0, rms };
}

const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/** Converts a raw per-frame MIDI track into a short list of note pitches. */
export function segmentNotes(frames) {
  // frames: array of midi floats or null (silence)
  const voiced = frames.filter((m) => m != null);
  if (voiced.length < 5) return [];
  const med = median(voiced);
  // fold octave errors toward the median
  const folded = frames.map((m) => {
    if (m == null) return null;
    let x = m;
    while (x - med > 9) x -= 12;
    while (med - x > 9) x += 12;
    return x;
  });
  // median smoothing
  const smooth = folded.map((m, i) => {
    if (m == null) return null;
    const win = folded.slice(Math.max(0, i - 2), i + 3).filter((x) => x != null);
    return median(win);
  });
  const notes = [];
  let cur = [];
  const flush = () => {
    if (cur.length >= 3) notes.push(cur.reduce((a, b) => a + b, 0) / cur.length);
    cur = [];
  };
  for (const m of smooth) {
    if (m == null) {
      flush();
      continue;
    }
    if (cur.length && Math.abs(m - cur.reduce((a, b) => a + b, 0) / cur.length) > 0.85) flush();
    cur.push(m);
  }
  flush();
  // merge near-identical neighbours
  const merged = [];
  for (const n of notes) {
    if (merged.length && Math.abs(merged[merged.length - 1] - n) < 0.6) continue;
    merged.push(n);
  }
  return merged.slice(0, 16);
}

/** Semitone offsets -> diatonic degree offsets relative to the first note. */
export function toDegrees(notes) {
  if (!notes.length) return [];
  const first = notes[0];
  return notes.map((m) => Math.max(-5, Math.min(7, Math.round(((m - first) * 7) / 12))));
}

/**
 * Records `seconds` of humming. Calls onFrame({rms, midi}) for live UI.
 * Resolves to { notes, degrees } or throws Error('denied' | 'unsupported' | 'quiet').
 */
export async function recordHum(ctx, { seconds = 4, onFrame } = {}) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('unsupported');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true },
    });
  } catch (e) {
    throw new Error('denied');
  }
  if (ctx.state !== 'running') await ctx.resume();
  const src = ctx.createMediaStreamSource(stream);
  const an = ctx.createAnalyser();
  an.fftSize = 2048;
  src.connect(an);
  const buf = new Float32Array(an.fftSize);
  const half = new Float32Array(an.fftSize / 2);
  const frames = [];
  const start = performance.now();
  await new Promise((resolve) => {
    const id = setInterval(() => {
      an.getFloatTimeDomainData(buf);
      // decimate by 2 (cheap lowpass) to keep autocorrelation light on phones
      for (let i = 0; i < half.length; i++) half[i] = 0.5 * (buf[2 * i] + buf[2 * i + 1]);
      const { freq, rms } = autoCorrelate(half, ctx.sampleRate / 2);
      const midi = freq > 70 && freq < 1100 ? 69 + 12 * Math.log2(freq / 440) : null;
      frames.push(midi);
      onFrame && onFrame({ rms, midi, elapsed: (performance.now() - start) / 1000 });
      if (performance.now() - start > seconds * 1000) {
        clearInterval(id);
        resolve();
      }
    }, 30);
  });
  stream.getTracks().forEach((t) => t.stop());
  try {
    src.disconnect();
  } catch (_) {
    /* ignore */
  }
  const notes = segmentNotes(frames);
  if (notes.length < 3) throw new Error('quiet');
  return { notes, degrees: toDegrees(notes) };
}
