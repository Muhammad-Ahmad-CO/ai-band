// Mixer + scheduler. The same scheduling code drives live playback (with a
// look-ahead timer) and the offline WAV render (all at once).

import * as I from './instruments.js';

const DRUMS = new Set(['kick', 'snare', 'clap', 'hat', 'ohat', 'shaker', 'rim', 'tomH', 'tomL', 'dholLo', 'dholHi', 'crash']);

function impulse(ctx, seconds, decay = 3) {
  const rate = ctx.sampleRate;
  const len = Math.floor(rate * seconds);
  const buf = ctx.createBuffer(2, len, rate);
  let seed = 7;
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const r = (seed / 4294967296) * 2 - 1;
      const tt = i / len;
      // short pre-delay, smooth exponential tail, slightly darker over time
      const env = i < rate * 0.012 ? 0 : Math.pow(1 - tt, decay);
      d[i] = r * env;
    }
    // simple one-pole lowpass to darken the tail
    let y = 0;
    for (let i = 0; i < len; i++) {
      const k = 0.35 + 0.6 * (1 - i / len);
      y += k * (d[i] - y);
      d[i] = y;
    }
  }
  return buf;
}

function softClipCurve() {
  const n = 2048;
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    // linear below 0.7, smooth knee above, never exceeds ~0.98
    const ax = Math.abs(x);
    const y = ax < 0.7 ? ax : 0.7 + 0.28 * Math.tanh((ax - 0.7) / 0.28);
    c[i] = Math.sign(x) * y;
  }
  return c;
}

/** Builds the full mix graph for one song on a context. */
export function buildGraph(ctx, song, destination) {
  const mix = song.style.mix;
  const spb = song.secPerBeat;
  const out = ctx.createGain();
  out.gain.value = 1;

  // master chain: sum -> highpass -> (lowpass) -> glue compressor -> limiter -> soft clip
  const sum = ctx.createGain();
  sum.gain.value = 0.8;
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 28;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = mix.lowpass || 18000;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -16;
  comp.knee.value = 8;
  comp.ratio.value = 3;
  comp.attack.value = 0.012;
  comp.release.value = 0.2;
  const makeup = ctx.createGain();
  makeup.gain.value = 1.2 * (mix.master || 0.9);
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -3;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.1;
  const clip = ctx.createWaveShaper();
  clip.curve = softClipCurve();
  sum.connect(hp).connect(lp).connect(comp).connect(makeup).connect(limiter).connect(clip).connect(out);
  out.connect(destination);

  // reverb (synthetic impulse) + tempo-synced delay
  const verb = ctx.createConvolver();
  verb.buffer = impulse(ctx, mix.irSeconds || 2, 3.2);
  const verbIn = ctx.createGain();
  const verbOut = ctx.createGain();
  verbOut.gain.value = 0.9;
  const verbHp = ctx.createBiquadFilter();
  verbHp.type = 'highpass';
  verbHp.frequency.value = 250;
  verbIn.connect(verbHp).connect(verb).connect(verbOut).connect(sum);

  const delay = ctx.createDelay(2);
  delay.delayTime.value = Math.min(1.9, spb * 0.75); // dotted 8th
  const fb = ctx.createGain();
  fb.gain.value = 0.32;
  const dlp = ctx.createBiquadFilter();
  dlp.type = 'lowpass';
  dlp.frequency.value = 2800;
  const delayIn = ctx.createGain();
  const delayOut = ctx.createGain();
  delayOut.gain.value = 0.7;
  delayIn.connect(delay);
  delay.connect(dlp).connect(fb).connect(delay);
  dlp.connect(delayOut).connect(sum);
  delayOut.connect(verbIn);

  const bus = (gain, verbAmt, delayAmt = 0, duck = false) => {
    const g = ctx.createGain();
    g.gain.value = gain;
    let node = g;
    let duckNode = null;
    if (duck) {
      duckNode = ctx.createGain();
      duckNode.gain.value = 1;
      g.connect(duckNode);
      node = duckNode;
    }
    node.connect(sum);
    if (verbAmt) {
      const s = ctx.createGain();
      s.gain.value = verbAmt;
      node.connect(s).connect(verbIn);
    }
    if (delayAmt) {
      const s = ctx.createGain();
      s.gain.value = delayAmt;
      node.connect(s).connect(delayIn);
    }
    return { input: g, duck: duckNode };
  };

  const buses = {
    kick: bus(0.9, 0),
    drums: bus(0.7, 0.05),
    snare: bus(0.75, mix.snareVerb),
    bass: bus(0.45, 0, 0, true),
    music: bus(1.25, mix.reverb, 0, true),
    lead: bus(1.5, mix.reverb, mix.delay, true),
    vox: bus(0.95, mix.reverb * 1.1, mix.delay * 0.8),
    fx: bus(0.6, mix.reverb, 0, true),
  };

  const duckDepth = mix.duck ?? 0.5;
  const duckRelease = Math.min(0.12, spb * 0.22);
  const duckAt = (t) => {
    for (const k of ['music', 'lead', 'fx']) {
      const p = buses[k].duck.gain;
      p.setTargetAtTime(duckDepth, t, 0.004);
      p.setTargetAtTime(1, t + 0.03, duckRelease);
    }
    if (song.mood !== 'gym') {
      const p = buses.bass.duck.gain;
      p.setTargetAtTime(0.65, t, 0.004);
      p.setTargetAtTime(1, t + 0.03, duckRelease * 0.7);
    }
  };

  return { out, buses, duckAt, compressor: comp, limiter, longSources: [] };
}

/** Schedules one song event onto a graph. `t` is the context time in seconds. */
export function playEvent(ctx, graph, song, ev, t, opts = {}) {
  const spb = song.secPerBeat;
  const b = graph.buses;
  const mood = song.mood;
  switch (ev.type) {
    case 'kick':
      I.kick(ctx, b.kick.input, t, ev.vel, mood);
      graph.duckAt(t);
      break;
    case 'snare':
      I.snare(ctx, b.snare.input, t, ev.vel, mood);
      break;
    case 'clap':
      I.clap(ctx, b.snare.input, t, ev.vel);
      break;
    case 'hat':
      I.hat(ctx, b.drums.input, t, ev.vel, false);
      break;
    case 'ohat':
      I.hat(ctx, b.drums.input, t, ev.vel, true);
      break;
    case 'shaker':
      I.shaker(ctx, b.drums.input, t, ev.vel);
      break;
    case 'rim':
      I.rim(ctx, b.snare.input, t, ev.vel);
      break;
    case 'tomH':
    case 'tomL':
      I.tom(ctx, b.snare.input, t, ev.vel, ev.type === 'tomH');
      break;
    case 'dholLo':
      I.dholLo(ctx, b.kick.input, t, ev.vel);
      graph.duckAt(t);
      break;
    case 'dholHi':
      I.dholHi(ctx, b.drums.input, t, ev.vel);
      break;
    case 'crash':
      I.crash(ctx, b.snare.input, t, ev.vel);
      break;
    case 'bass':
      I.bass(ctx, b.bass.input, t, ev.d * spb, ev.midi, ev.vel, ev.inst, ev.glideFrom);
      break;
    case 'chord':
      for (const m of ev.notes) I.chordNote(ctx, b.music.input, t, ev.d * spb, m, ev.vel, ev.inst);
      break;
    case 'lead':
      I.lead(ctx, b.lead.input, t, ev.d * spb, ev.midi, ev.vel, ev.inst);
      break;
    case 'vox':
      if (opts.voiceMode === 'speak') {
        // TTS carries the words; the lead instrument carries the tune
        I.lead(ctx, b.lead.input, t, ev.d * spb, ev.midi, 0.75, song.style.lead.inst);
      } else {
        I.voice(ctx, b.vox.input, t, ev.d * spb, ev.midi, ev.vel, ev, song.style.voice);
      }
      break;
    case 'riser':
      I.riser(ctx, b.fx.input, t, ev.d * spb);
      break;
    case 'ambience':
      graph.longSources.push(...I.ambience(ctx, b.fx.input, t, ev.d * spb, ev.kind));
      break;
    default:
      break; // bar / phrase: visual + TTS only
  }
}

/** Live player with look-ahead scheduling. */
export class Player {
  constructor() {
    this.ctx = null;
    this.graph = null;
    this.song = null;
    this.state = 'stopped'; // stopped | playing | paused
    this.timer = null;
    this.listeners = {};
    this.voiceMode = 'both';
    this.analyser = null;
  }

  on(name, fn) {
    (this.listeners[name] = this.listeners[name] || []).push(fn);
  }

  emit(name, ...args) {
    (this.listeners[name] || []).forEach((fn) => fn(...args));
  }

  ensureContext() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'playback' });
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.78;
      this.analyser.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  get latency() {
    const c = this.ctx;
    if (!c) return 0;
    return (c.outputLatency || 0) + (c.baseLatency || 0);
  }

  /** Audible position in beats. */
  position() {
    if (!this.song || this.state === 'stopped' || !this.ctx) return 0;
    return (this.ctx.currentTime - this.latency - this.t0) / this.song.secPerBeat;
  }

  async play(song, fromBar = 0) {
    const ctx = this.ensureContext();
    if (ctx.state !== 'running') {
      try {
        await ctx.resume();
      } catch (_) {
        /* ignore */
      }
    }
    this._teardown(true);
    this.song = song;
    this.graph = buildGraph(ctx, song, this.analyser);
    const fromBeat = Math.max(0, Math.min(song.totalBeats - 4, fromBar * 4));
    this.t0 = ctx.currentTime + 0.12 - fromBeat * song.secPerBeat;
    this.idx = song.events.findIndex((e) => e.t >= fromBeat - 1e-6);
    if (this.idx < 0) this.idx = song.events.length;
    // long events that started before the seek point (ambience) are restarted
    for (const e of song.events) {
      if (e.type === 'ambience' && e.t < fromBeat) {
        playEvent(ctx, this.graph, song, { ...e, d: e.d - (fromBeat - e.t) }, ctx.currentTime + 0.12, { voiceMode: this.voiceMode });
      }
    }
    this.state = 'playing';
    this.emit('state', this.state);
    this._tick();
    this.timer = setInterval(() => this._tick(), 25);
  }

  _tick() {
    if (this.state !== 'playing') return;
    const ctx = this.ctx;
    const song = this.song;
    const spb = song.secPerBeat;
    // background tabs throttle timers to ~1/s, so schedule further ahead there
    const horizon = ctx.currentTime + (document.hidden ? 1.6 : 0.35);
    const ev = song.events;
    while (this.idx < ev.length) {
      const e = ev[this.idx];
      const t = this.t0 + e.t * spb;
      if (t > horizon) break;
      if (t >= ctx.currentTime - 0.05) {
        try {
          playEvent(ctx, this.graph, song, e, Math.max(t, ctx.currentTime), { voiceMode: this.voiceMode });
        } catch (err) {
          console.warn('event failed', e.type, err);
        }
        this.emit('event', e, t);
      }
      this.idx++;
    }
    if (ctx.currentTime > this.t0 + song.duration * 1 + 0.2) {
      this.stop();
      this.emit('ended');
    }
  }

  pause() {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this.ctx.suspend();
    this.emit('state', this.state);
  }

  async resume() {
    if (this.state !== 'paused') return;
    await this.ctx.resume();
    this.state = 'playing';
    this.emit('state', this.state);
  }

  stop() {
    this._teardown(false);
    this.state = 'stopped';
    this.emit('state', this.state);
  }

  _teardown(quick) {
    clearInterval(this.timer);
    this.timer = null;
    if (this.graph && this.ctx) {
      const g = this.graph;
      const now = this.ctx.currentTime;
      try {
        g.out.gain.cancelScheduledValues(now);
        g.out.gain.setValueAtTime(g.out.gain.value, now);
        g.out.gain.linearRampToValueAtTime(0, now + (quick ? 0.06 : 0.12));
      } catch (_) {
        /* ignore */
      }
      const stopAt = now + (quick ? 0.08 : 0.14);
      // Looping sources (rain bed) would otherwise run to the song's end and keep
      // the whole old graph alive. Stop them right after the fade.
      for (const src of g.longSources) {
        try {
          src.stop(stopAt);
        } catch (_) {
          /* already stopped */
        }
      }
      setTimeout(() => {
        try {
          g.out.disconnect();
        } catch (_) {
          /* ignore */
        }
      }, 250);
      if (this.ctx.state === 'suspended' && this.state === 'paused') this.ctx.resume();
    }
    this.graph = null;
  }
}

/** Renders the whole song offline. Returns an AudioBuffer. */
export async function renderOffline(song, { voiceMode = 'sing', onProgress } = {}) {
  const rate = 44100;
  const length = Math.ceil(song.duration * rate);
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new OAC(2, length, rate);
  const graph = buildGraph(ctx, song, ctx.destination);
  const spb = song.secPerBeat;
  const t0 = 0.05;
  const events = song.events;
  let idx = 0;
  const scheduleUntil = (until) => {
    while (idx < events.length && t0 + events[idx].t * spb < until) {
      playEvent(ctx, graph, song, events[idx], t0 + events[idx].t * spb, { voiceMode });
      idx++;
    }
  };
  // Schedule in chunks (like live playback) so only a few hundred nodes exist at
  // once. Scheduling everything up front makes the render several times slower.
  const CHUNK = 1;
  let chunked = typeof ctx.suspend === 'function';
  if (chunked) {
    try {
      const total = Math.ceil(song.duration / CHUNK);
      for (let i = 1; i < total; i++) {
        const at = i * CHUNK;
        ctx.suspend(at).then(() => {
          scheduleUntil(at + CHUNK * 1.5);
          if (onProgress && i % 4 === 0) onProgress(at / song.duration);
          ctx.resume();
        });
      }
      scheduleUntil(CHUNK * 1.5);
    } catch (_) {
      chunked = false;
    }
  }
  if (!chunked) scheduleUntil(Infinity);
  const buf = await ctx.startRendering();
  return buf;
}

export function analyzeBuffer(buf) {
  let peak = 0;
  let sumSq = 0;
  let count = 0;
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < d.length; i++) {
      const a = Math.abs(d[i]);
      if (a > peak) peak = a;
      sumSq += d[i] * d[i];
    }
    count += d.length;
  }
  return { peak, rms: Math.sqrt(sumSq / count) };
}

/** 16-bit PCM WAV, peak-normalized to -1 dBFS so it can never clip. */
export function encodeWav(buf) {
  const { peak } = analyzeBuffer(buf);
  const target = 0.891; // -1 dBFS
  const gain = peak > 0 ? Math.min(target / peak, 4) : 1;
  const chs = buf.numberOfChannels;
  const len = buf.length;
  const data = new DataView(new ArrayBuffer(44 + len * chs * 2));
  const w = (o, s) => {
    for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i));
  };
  w(0, 'RIFF');
  data.setUint32(4, 36 + len * chs * 2, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, chs, true);
  data.setUint32(24, buf.sampleRate, true);
  data.setUint32(28, buf.sampleRate * chs * 2, true);
  data.setUint16(32, chs * 2, true);
  data.setUint16(34, 16, true);
  w(36, 'data');
  data.setUint32(40, len * chs * 2, true);
  const channels = [];
  for (let c = 0; c < chs; c++) channels.push(buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < chs; c++) {
      let s = channels[c][i] * gain;
      s = s < -1 ? -1 : s > 1 ? 1 : s;
      data.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      o += 2;
    }
  }
  return new Blob([data], { type: 'audio/wav' });
}

export { DRUMS };
