// Every sound in AI BAND is synthesized here from oscillators, noise and filters.
// All functions work on any BaseAudioContext (live AudioContext or OfflineAudioContext).

import { mtof } from './theory.js';

const cache = new WeakMap();
function store(ctx) {
  let s = cache.get(ctx);
  if (!s) {
    s = {};
    cache.set(ctx, s);
  }
  return s;
}

export function noiseBuffer(ctx) {
  const s = store(ctx);
  if (!s.noise) {
    const len = Math.floor(ctx.sampleRate * 2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let seed = 12345;
    for (let i = 0; i < len; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      d[i] = (seed / 4294967296) * 2 - 1;
    }
    s.noise = buf;
  }
  return s.noise;
}

function wave(ctx, name) {
  const s = store(ctx);
  s.waves = s.waves || {};
  if (s.waves[name]) return s.waves[name];
  const N = 24;
  const real = new Float32Array(N);
  const imag = new Float32Array(N);
  for (let h = 1; h < N; h++) {
    let a = 0;
    if (name === 'piano') a = [0, 1, 0.55, 0.32, 0.22, 0.12, 0.08, 0.05, 0.03][h] || 0.01 / h;
    if (name === 'reed') a = (h % 2 ? 1 : 0.55) / Math.pow(h, 0.9) * (h < 14 ? 1 : 0.3);
    if (name === 'organ') a = [0, 1, 0.7, 0.35, 0.4, 0.15, 0.2, 0, 0.12][h] || 0;
    if (name === 'warm') a = 1 / (h * h) + (h === 2 ? 0.2 : 0);
    imag[h] = a;
  }
  s.waves[name] = ctx.createPeriodicWave(real, imag, { disableNormalization: false });
  return s.waves[name];
}

function shaperCurve(ctx, amount) {
  const s = store(ctx);
  s.curves = s.curves || {};
  if (s.curves[amount]) return s.curves[amount];
  const n = 1024;
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    c[i] = Math.tanh(x * amount) / Math.tanh(amount);
  }
  s.curves[amount] = c;
  return c;
}

function osc(ctx, type, freq, t) {
  const o = ctx.createOscillator();
  if (typeof type === 'string') o.type = type;
  else o.setPeriodicWave(type);
  o.frequency.setValueAtTime(freq, t);
  return o;
}

function gainNode(ctx, v = 0) {
  const g = ctx.createGain();
  g.gain.value = v;
  return g;
}

function noiseSrc(ctx, t) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer(ctx);
  src.loop = true;
  src._offset = (t * 7.31) % 1.5;
  return src;
}

/** ADSR-ish envelope on a gain param. Returns the time when the sound is silent. */
function adsr(param, t, dur, { a = 0.005, peak = 1, d = 0.1, s = 0.6, r = 0.1 }) {
  param.setValueAtTime(0, t);
  param.linearRampToValueAtTime(peak, t + a);
  param.setTargetAtTime(peak * s, t + a, Math.max(0.001, d / 3));
  const end = t + Math.max(dur, a + 0.01);
  param.setTargetAtTime(0, end, Math.max(0.001, r / 3));
  return end + r * 1.6;
}

function perc(param, t, peak, decay, a = 0.002) {
  param.setValueAtTime(0, t);
  param.linearRampToValueAtTime(peak, t + a);
  param.exponentialRampToValueAtTime(0.0008, t + a + decay);
  param.setValueAtTime(0, t + a + decay + 0.01);
  return t + a + decay + 0.02;
}

// ------------------------------------------------------------------ drums

export function kick(ctx, out, t, vel, mood) {
  const big = mood === 'gym';
  const soft = mood === 'sad' || mood === 'rain';
  const o = osc(ctx, 'sine', big ? 170 : 150, t);
  o.frequency.exponentialRampToValueAtTime(big ? 42 : 50, t + (big ? 0.16 : 0.11));
  const g = gainNode(ctx);
  const end = perc(g.gain, t, 0.95 * vel, big ? 0.55 : soft ? 0.3 : 0.38);
  o.connect(g).connect(out);
  o.start(t);
  o.stop(end);
  // click / beater
  if (!soft) {
    const n = noiseSrc(ctx, t);
    const f = ctx.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = 2500;
    const ng = gainNode(ctx);
    const e2 = perc(ng.gain, t, 0.18 * vel, 0.012, 0.001);
    n.connect(f).connect(ng).connect(out);
    n.start(t, n._offset);
    n.stop(e2);
  }
}

export function snare(ctx, out, t, vel, mood) {
  const lofi = mood === 'rain';
  const n = noiseSrc(ctx, t);
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = lofi ? 1200 : 1800;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = lofi ? 5000 : 9000;
  const ng = gainNode(ctx);
  const e1 = perc(ng.gain, t, 0.42 * vel, mood === 'night' ? 0.24 : 0.17);
  n.connect(hp).connect(lp).connect(ng).connect(out);
  n.start(t, n._offset);
  n.stop(e1);
  const o = osc(ctx, 'triangle', 200, t);
  o.frequency.exponentialRampToValueAtTime(160, t + 0.08);
  const og = gainNode(ctx);
  const e2 = perc(og.gain, t, 0.45 * vel, 0.09);
  o.connect(og).connect(out);
  o.start(t);
  o.stop(e2);
}

export function clap(ctx, out, t, vel) {
  const n = noiseSrc(ctx, t);
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 1300;
  bp.Q.value = 0.9;
  const g = gainNode(ctx);
  const p = g.gain;
  p.setValueAtTime(0, t);
  for (let i = 0; i < 3; i++) {
    const tt = t + i * 0.011;
    p.setValueAtTime(0.55 * vel, tt);
    p.exponentialRampToValueAtTime(0.05 * vel, tt + 0.009);
  }
  p.setValueAtTime(0.5 * vel, t + 0.034);
  p.exponentialRampToValueAtTime(0.0008, t + 0.22);
  n.connect(bp).connect(g).connect(out);
  n.start(t, n._offset);
  n.stop(t + 0.25);
}

export function hat(ctx, out, t, vel, open = false) {
  const n = noiseSrc(ctx, t);
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 7200;
  const g = gainNode(ctx);
  const end = perc(g.gain, t, (open ? 0.16 : 0.2) * vel, open ? 0.22 : 0.035, 0.001);
  n.connect(hp).connect(g).connect(out);
  n.start(t, n._offset);
  n.stop(end);
}

export function shaker(ctx, out, t, vel) {
  const n = noiseSrc(ctx, t);
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 6500;
  bp.Q.value = 1.2;
  const g = gainNode(ctx);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(0.14 * vel, t + 0.018);
  g.gain.exponentialRampToValueAtTime(0.0008, t + 0.075);
  n.connect(bp).connect(g).connect(out);
  n.start(t, n._offset);
  n.stop(t + 0.09);
}

export function rim(ctx, out, t, vel) {
  const o = osc(ctx, 'triangle', 820, t);
  const g = gainNode(ctx);
  const end = perc(g.gain, t, 0.28 * vel, 0.04);
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 1600;
  o.connect(bp).connect(g).connect(out);
  o.start(t);
  o.stop(end);
}

export function tom(ctx, out, t, vel, high) {
  const f0 = high ? 210 : 130;
  const o = osc(ctx, 'sine', f0, t);
  o.frequency.exponentialRampToValueAtTime(f0 * 0.62, t + 0.25);
  const g = gainNode(ctx);
  const end = perc(g.gain, t, 0.6 * vel, 0.32);
  o.connect(g).connect(out);
  o.start(t);
  o.stop(end);
}

export function dholLo(ctx, out, t, vel) {
  const o = osc(ctx, 'sine', 115, t);
  o.frequency.exponentialRampToValueAtTime(68, t + 0.18);
  const g = gainNode(ctx);
  const end = perc(g.gain, t, 0.8 * vel, 0.34);
  o.connect(g).connect(out);
  o.start(t);
  o.stop(end);
  const o2 = osc(ctx, 'triangle', 230, t);
  o2.frequency.exponentialRampToValueAtTime(140, t + 0.06);
  const g2 = gainNode(ctx);
  const e2 = perc(g2.gain, t, 0.25 * vel, 0.07);
  o2.connect(g2).connect(out);
  o2.start(t);
  o2.stop(e2);
}

export function dholHi(ctx, out, t, vel) {
  const o = osc(ctx, 'triangle', 420, t);
  o.frequency.exponentialRampToValueAtTime(330, t + 0.06);
  const g = gainNode(ctx);
  const end = perc(g.gain, t, 0.3 * vel, 0.1);
  o.connect(g).connect(out);
  o.start(t);
  o.stop(end);
  const n = noiseSrc(ctx, t);
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 2600;
  bp.Q.value = 1.4;
  const ng = gainNode(ctx);
  const e2 = perc(ng.gain, t, 0.32 * vel, 0.035, 0.001);
  n.connect(bp).connect(ng).connect(out);
  n.start(t, n._offset);
  n.stop(e2);
}

export function crash(ctx, out, t, vel) {
  const n = noiseSrc(ctx, t);
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 4200;
  const g = gainNode(ctx);
  const end = perc(g.gain, t, 0.22 * vel, 1.9, 0.003);
  n.connect(hp).connect(g).connect(out);
  n.start(t, n._offset);
  n.stop(end);
}

export function riser(ctx, out, t, dur) {
  const n = noiseSrc(ctx, t);
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.value = 2.5;
  bp.frequency.setValueAtTime(300, t);
  bp.frequency.exponentialRampToValueAtTime(7000, t + dur);
  const g = gainNode(ctx);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(0.16, t + dur * 0.95);
  g.gain.linearRampToValueAtTime(0, t + dur);
  n.connect(bp).connect(g).connect(out);
  n.start(t, n._offset);
  n.stop(t + dur + 0.02);
}

export function ambience(ctx, out, t, dur, kind) {
  if (kind !== 'rain') return [];
  // rain: filtered noise bed + sparse droplets (crackle)
  const n = noiseSrc(ctx, t);
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 500;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 3800;
  const g = gainNode(ctx);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(0.05, t + 2);
  g.gain.setValueAtTime(0.05, t + dur - 3);
  g.gain.linearRampToValueAtTime(0, t + dur);
  n.connect(hp).connect(lp).connect(g).connect(out);
  n.start(t, 0);
  n.stop(t + dur);
  // vinyl crackle buffer
  const s = store(ctx);
  if (!s.crackle) {
    const len = ctx.sampleRate * 3;
    const b = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = b.getChannelData(0);
    let seed = 99;
    for (let i = 0; i < len; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const r = seed / 4294967296;
      if (r < 0.0009) d[i] = (r * 1000 - 0.45) * 1.4;
    }
    s.crackle = b;
  }
  const c = ctx.createBufferSource();
  c.buffer = s.crackle;
  c.loop = true;
  const cg = gainNode(ctx, 0.25);
  const cf = ctx.createBiquadFilter();
  cf.type = 'bandpass';
  cf.frequency.value = 2500;
  c.connect(cf).connect(cg).connect(out);
  c.start(t);
  c.stop(t + dur);
  return [n, c]; // long-lived: the player stops these explicitly on teardown
}

// ------------------------------------------------------------------ bass

export function bass(ctx, out, t, dur, midi, vel, inst, glideFrom) {
  const f = mtof(midi);
  const g = gainNode(ctx);
  g.connect(out);
  let stopAt;
  const nodes = [];
  if (inst === '808') {
    const o = osc(ctx, 'sine', glideFrom ? mtof(glideFrom) : f * 1.03, t);
    o.frequency.exponentialRampToValueAtTime(f, t + (glideFrom ? 0.12 : 0.04));
    const sh = ctx.createWaveShaper();
    sh.curve = shaperCurve(ctx, 2.5);
    const pre = gainNode(ctx, 0.9);
    o.connect(pre).connect(sh).connect(g);
    stopAt = adsr(g.gain, t, Math.min(dur, 1.6), { a: 0.004, peak: 0.55 * vel, d: 0.9, s: 0.55, r: 0.12 });
    nodes.push(o);
  } else if (inst === 'sine') {
    const o = osc(ctx, 'sine', f, t);
    const o2 = osc(ctx, 'triangle', f * 2, t);
    const g2 = gainNode(ctx, 0.18);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 700;
    o.connect(g);
    o2.connect(g2).connect(lp).connect(g);
    stopAt = adsr(g.gain, t, dur, { a: 0.03, peak: 0.5 * vel, d: 0.6, s: 0.7, r: 0.25 });
    nodes.push(o, o2);
  } else {
    // pluck / saw8 / round
    const type = inst === 'round' ? 'triangle' : 'sawtooth';
    const o = osc(ctx, type, f, t);
    const sub = osc(ctx, 'sine', f, t);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = inst === 'saw8' ? 4 : 1;
    const top = inst === 'saw8' ? 1600 : inst === 'round' ? 900 : 1300;
    const bottom = inst === 'saw8' ? 380 : inst === 'round' ? 420 : 320;
    lp.frequency.setValueAtTime(top, t);
    lp.frequency.setTargetAtTime(bottom, t + 0.005, inst === 'saw8' ? 0.05 : 0.09);
    const og = gainNode(ctx, inst === 'round' ? 0.55 : 0.35);
    const sg = gainNode(ctx, 0.55);
    o.connect(og).connect(lp).connect(g);
    sub.connect(sg).connect(g);
    stopAt = adsr(g.gain, t, dur, { a: 0.004, peak: 0.6 * vel, d: 0.25, s: inst === 'saw8' ? 0.55 : 0.7, r: 0.06 });
    nodes.push(o, sub);
  }
  nodes.forEach((o) => {
    o.start(t);
    o.stop(stopAt);
  });
}

// ------------------------------------------------------------------ chords

export function chordNote(ctx, out, t, dur, midi, vel, inst) {
  const f = mtof(midi);
  const g = gainNode(ctx);
  g.connect(out);
  const nodes = [];
  let stopAt;
  switch (inst) {
    case 'piano': {
      const o = osc(ctx, wave(ctx, 'piano'), f, t);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(Math.min(6000, f * 8), t);
      lp.frequency.setTargetAtTime(Math.min(2400, f * 3), t, 0.4);
      o.connect(lp).connect(g);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.22 * vel, t + 0.004);
      g.gain.setTargetAtTime(0.0, t + 0.004, 0.9);
      g.gain.setTargetAtTime(0, t + dur, 0.12);
      stopAt = t + dur + 0.6;
      nodes.push(o);
      break;
    }
    case 'rhodes': {
      const o = osc(ctx, 'sine', f, t);
      const m = osc(ctx, 'sine', f, t);
      const mg = gainNode(ctx);
      mg.gain.setValueAtTime(f * 1.4, t);
      mg.gain.setTargetAtTime(f * 0.15, t, 0.25);
      m.connect(mg).connect(o.frequency);
      o.connect(g);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.2 * vel, t + 0.006);
      g.gain.setTargetAtTime(0.07 * vel, t + 0.006, 0.6);
      g.gain.setTargetAtTime(0, t + dur, 0.15);
      stopAt = t + dur + 0.8;
      nodes.push(o, m);
      break;
    }
    case 'pluckKeys': {
      const o = osc(ctx, 'sawtooth', f, t);
      const o2 = osc(ctx, 'triangle', f * 2, t);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(3800, t);
      lp.frequency.setTargetAtTime(900, t, 0.08);
      const g2 = gainNode(ctx, 0.3);
      o.connect(lp);
      o2.connect(g2).connect(lp);
      lp.connect(g);
      stopAt = adsr(g.gain, t, dur, { a: 0.003, peak: 0.12 * vel, d: 0.3, s: 0.35, r: 0.12 });
      nodes.push(o, o2);
      break;
    }
    case 'harmonium': {
      const o = osc(ctx, wave(ctx, 'reed'), f, t);
      const o2 = osc(ctx, wave(ctx, 'reed'), f * 1.004, t);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 2600;
      o.connect(lp);
      o2.connect(lp);
      lp.connect(g);
      stopAt = adsr(g.gain, t, dur, { a: 0.06, peak: 0.075 * vel, d: 0.3, s: 0.85, r: 0.18 });
      nodes.push(o, o2);
      break;
    }
    case 'supersaw': {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(4500, t);
      lp.frequency.setTargetAtTime(1800, t, 0.15);
      lp.connect(g);
      for (const det of [-14, 0, 13]) {
        const o = osc(ctx, 'sawtooth', f, t);
        o.detune.value = det;
        o.connect(lp);
        nodes.push(o);
      }
      stopAt = adsr(g.gain, t, dur, { a: 0.008, peak: 0.06 * vel, d: 0.2, s: 0.7, r: 0.15 });
      break;
    }
    case 'strings':
    case 'pad':
    default: {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = inst === 'strings' ? 1600 : 1300;
      lp.Q.value = 0.7;
      lp.connect(g);
      for (const det of [-9, 9]) {
        const o = osc(ctx, 'sawtooth', f, t);
        o.detune.value = det;
        o.connect(lp);
        nodes.push(o);
      }
      const a = inst === 'strings' ? 0.45 : 0.25;
      stopAt = adsr(g.gain, t, dur, { a, peak: 0.075 * vel, d: 0.5, s: 0.85, r: 0.5 });
      break;
    }
  }
  nodes.forEach((o) => {
    o.start(t);
    o.stop(stopAt);
  });
}

// ------------------------------------------------------------------ lead

export function lead(ctx, out, t, dur, midi, vel, inst) {
  const f = mtof(midi);
  const g = gainNode(ctx);
  g.connect(out);
  const nodes = [];
  let stopAt;
  const vibrato = (o, rate, cents, delay) => {
    const l = osc(ctx, 'sine', rate, t);
    const lg = gainNode(ctx);
    lg.gain.setValueAtTime(0, t);
    lg.gain.linearRampToValueAtTime(cents, t + delay + 0.25);
    l.connect(lg).connect(o.detune);
    nodes.push(l);
  };
  switch (inst) {
    case 'bell': {
      const o = osc(ctx, 'sine', f, t);
      const m = osc(ctx, 'sine', f * 3.5, t);
      const mg = gainNode(ctx);
      mg.gain.setValueAtTime(f * 1.2, t);
      mg.gain.setTargetAtTime(f * 0.05, t, 0.18);
      m.connect(mg).connect(o.frequency);
      o.connect(g);
      stopAt = adsr(g.gain, t, dur, { a: 0.003, peak: 0.2 * vel, d: 0.5, s: 0.25, r: 0.3 });
      nodes.push(o, m);
      break;
    }
    case 'softsine': {
      const o = osc(ctx, 'sine', f, t);
      const o2 = osc(ctx, 'triangle', f, t);
      const g2 = gainNode(ctx, 0.3);
      o.connect(g);
      o2.connect(g2).connect(g);
      vibrato(o, 5, 12, 0.2);
      stopAt = adsr(g.gain, t, dur, { a: 0.05, peak: 0.2 * vel, d: 0.3, s: 0.8, r: 0.25 });
      nodes.push(o, o2);
      break;
    }
    case 'sawlead': {
      const o = osc(ctx, 'sawtooth', f, t);
      const o2 = osc(ctx, 'square', f, t);
      o2.detune.value = 7;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(3200, t);
      lp.frequency.setTargetAtTime(1800, t, 0.2);
      const g2 = gainNode(ctx, 0.4);
      o.connect(lp);
      o2.connect(g2).connect(lp);
      lp.connect(g);
      vibrato(o, 5.5, 14, 0.25);
      stopAt = adsr(g.gain, t, dur, { a: 0.01, peak: 0.08 * vel, d: 0.3, s: 0.8, r: 0.2 });
      nodes.push(o, o2);
      break;
    }
    case 'shehnai': {
      const o = osc(ctx, wave(ctx, 'reed'), f, t);
      const bp = ctx.createBiquadFilter();
      bp.type = 'peaking';
      bp.frequency.value = 1400;
      bp.gain.value = 9;
      bp.Q.value = 1.2;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 4200;
      o.connect(bp).connect(lp).connect(g);
      o.frequency.setValueAtTime(f * 0.97, t);
      o.frequency.exponentialRampToValueAtTime(f, t + 0.06);
      vibrato(o, 6.2, 22, 0.12);
      stopAt = adsr(g.gain, t, dur, { a: 0.03, peak: 0.075 * vel, d: 0.2, s: 0.85, r: 0.1 });
      nodes.push(o);
      break;
    }
    case 'lofiKeys': {
      const o = osc(ctx, 'triangle', f, t);
      const wob = osc(ctx, 'sine', 0.7, t);
      const wg = gainNode(ctx, 9);
      wob.connect(wg).connect(o.detune);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 2200;
      o.connect(lp).connect(g);
      stopAt = adsr(g.gain, t, dur, { a: 0.006, peak: 0.2 * vel, d: 0.4, s: 0.35, r: 0.3 });
      nodes.push(o, wob);
      break;
    }
    case 'arpPluck': {
      const o = osc(ctx, 'square', f, t);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(3500, t);
      lp.frequency.setTargetAtTime(700, t, 0.05);
      o.connect(lp).connect(g);
      stopAt = adsr(g.gain, t, dur, { a: 0.002, peak: 0.14 * vel, d: 0.12, s: 0.2, r: 0.08 });
      nodes.push(o);
      break;
    }
    case 'pluckLead':
    default: {
      const o = osc(ctx, 'square', f, t);
      const o2 = osc(ctx, 'sawtooth', f * 2, t);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(5000, t);
      lp.frequency.setTargetAtTime(1500, t, 0.1);
      const g2 = gainNode(ctx, 0.25);
      o.connect(lp);
      o2.connect(g2).connect(lp);
      lp.connect(g);
      stopAt = adsr(g.gain, t, dur, { a: 0.003, peak: 0.1 * vel, d: 0.25, s: 0.45, r: 0.15 });
      nodes.push(o, o2);
    }
  }
  nodes.forEach((o) => {
    o.start(t);
    o.stop(stopAt);
  });
}

// ------------------------------------------------------------------ voice

const FORMANTS = {
  a: [[800, 1], [1200, 0.5], [2800, 0.18]],
  e: [[420, 1], [1900, 0.35], [2650, 0.18]],
  i: [[300, 1], [2250, 0.25], [3000, 0.14]],
  o: [[480, 1], [820, 0.5], [2750, 0.1]],
  u: [[330, 1], [720, 0.3], [2600, 0.08]],
};

/** Formant "vocal" synth: sings a vowel at a pitch with vibrato, glide and a consonant onset. */
export function voice(ctx, out, t, dur, midi, vel, ev, timbre = 'bright') {
  const f = mtof(midi);
  const g = gainNode(ctx);
  g.connect(out);
  const src = osc(ctx, 'sawtooth', f, t);
  const src2 = osc(ctx, 'triangle', f, t);
  src2.detune.value = 6;
  if (ev.glideFrom) {
    const from = mtof(ev.glideFrom);
    src.frequency.setValueAtTime(from, t);
    src.frequency.exponentialRampToValueAtTime(f, t + 0.07);
    src2.frequency.setValueAtTime(from, t);
    src2.frequency.exponentialRampToValueAtTime(f, t + 0.07);
  } else {
    // natural scoop into the note
    src.detune.setValueAtTime(-35, t);
    src.detune.linearRampToValueAtTime(0, t + 0.06);
  }
  // vibrato grows on long notes
  const lfo = osc(ctx, 'sine', 5.4, t);
  const lg = gainNode(ctx);
  lg.gain.setValueAtTime(0, t);
  lg.gain.linearRampToValueAtTime(dur > 0.35 ? 22 : 6, t + Math.min(0.5, dur * 0.8));
  lfo.connect(lg);
  lg.connect(src.detune);
  lg.connect(src2.detune);

  const mix = gainNode(ctx, 1);
  src.connect(mix);
  const s2g = gainNode(ctx, 0.5);
  src2.connect(s2g).connect(mix);

  const formants = FORMANTS[ev.vowel] || FORMANTS.a;
  const shift = timbre === 'airy' ? 1.08 : timbre === 'soft' ? 0.97 : 1.04;
  const sum = gainNode(ctx, timbre === 'soft' ? 2.6 : 3);
  for (const [ff, amp] of formants) {
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = ff * shift;
    bp.Q.value = ff < 1000 ? 6 : 9;
    const fg = gainNode(ctx, amp);
    mix.connect(bp).connect(fg).connect(sum);
  }
  // a touch of breath for presence
  const br = noiseSrc(ctx, t);
  const brf = ctx.createBiquadFilter();
  brf.type = 'bandpass';
  brf.frequency.value = 3000;
  brf.Q.value = 0.8;
  const brg = gainNode(ctx, timbre === 'airy' ? 0.05 : 0.025);
  br.connect(brf).connect(brg).connect(sum);
  sum.connect(g);

  const a = ev.glideFrom ? 0.02 : 0.035;
  const stopAt = adsr(g.gain, t, dur, { a, peak: 0.3 * vel, d: 0.2, s: 0.85, r: 0.09 });

  // consonant burst
  if (ev.onset !== 'soft' && !ev.glideFrom) {
    const c = noiseSrc(ctx, t + 0.5);
    const cf = ctx.createBiquadFilter();
    cf.type = ev.onset === 'fric' ? 'highpass' : 'bandpass';
    cf.frequency.value = ev.onset === 'fric' ? 4500 : 1800;
    const cg = gainNode(ctx);
    const cEnd = perc(cg.gain, t - 0.01 > 0 ? t - 0.01 : t, ev.onset === 'fric' ? 0.06 : 0.09, ev.onset === 'fric' ? 0.06 : 0.02, 0.003);
    c.connect(cf).connect(cg).connect(out);
    c.start(Math.max(0, t - 0.01), c._offset);
    c.stop(cEnd);
  }

  [src, src2, lfo].forEach((o) => {
    o.start(t);
    o.stop(stopAt);
  });
  br.start(t, br._offset);
  br.stop(stopAt);
}
