// Live stage: an abstract glowing band that reacts to the actual scheduled notes,
// plus spectrum + waveform and particle bursts. Canvas 2D, no shadowBlur
// (pre-rendered glow sprites + additive blending keep cheap phones at 60fps).

const TAU = Math.PI * 2;

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const rgba = (rgb, a) => `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;

function makeGlow(rgb, size = 64) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grd.addColorStop(0, rgba(rgb, 1));
  grd.addColorStop(0.25, rgba(rgb, 0.55));
  grd.addColorStop(1, rgba(rgb, 0));
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  return c;
}

function roundRect(g, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  g.beginPath();
  g.moveTo(x + rr, y);
  g.arcTo(x + w, y, x + w, y + h, rr);
  g.arcTo(x + w, y + h, x, y + h, rr);
  g.arcTo(x, y + h, x, y, rr);
  g.arcTo(x, y, x + w, y, rr);
  g.closePath();
}

export class Stage {
  constructor(canvas, player) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d', { alpha: false });
    this.player = player;
    this.queue = [];
    this.particles = [];
    this.maxParticles = 200;
    this.e = { kick: 0, snare: 0, hat: 0, bass: 0, chord: 0, lead: 0, vox: 0, crash: 0 };
    this.keysLit = new Array(12).fill(0);
    this.voxMidi = 64;
    this.voxTarget = 64;
    this.section = 'intro';
    this.lastT = performance.now();
    this.frameTimes = [];
    this.quality = 1;
    this.freq = null;
    this.wave = null;
    this.blink = 0;
    // prefers-reduced-motion: no particles, flashes, sweeping beams or scrolling floor
    const mq = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : null;
    this.reduced = !!(mq && mq.matches);
    if (mq && mq.addEventListener) mq.addEventListener('change', (e) => (this.reduced = e.matches));
    this.setPalette({ bg1: '#120a24', bg2: '#ff6a3d', a: '#ffd166', b: '#ff6ad5', c: '#4df0c0', glow: '#ffe8a3' });
    this.resize();
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.resize()).observe(canvas);
    else window.addEventListener('resize', () => this.resize());
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }

  setPalette(p) {
    this.pal = p;
    this.rgb = { a: hexToRgb(p.a), b: hexToRgb(p.b), c: hexToRgb(p.c), glow: hexToRgb(p.glow), bg1: hexToRgb(p.bg1), bg2: hexToRgb(p.bg2) };
    this.sprites = { a: makeGlow(this.rgb.a), b: makeGlow(this.rgb.b), c: makeGlow(this.rgb.c), glow: makeGlow(this.rgb.glow) };
    this.bgGrad = null;
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const lowPower = (navigator.hardwareConcurrency || 4) <= 4 || rect.width < 520;
    const cap = this.quality < 1 ? 1 : lowPower ? 1.5 : 2;
    this.dpr = Math.min(window.devicePixelRatio || 1, cap);
    this.W = Math.max(1, rect.width);
    this.H = Math.max(1, rect.height);
    this.canvas.width = Math.round(this.W * this.dpr);
    this.canvas.height = Math.round(this.H * this.dpr);
    this.bgGrad = null;
  }

  push(e, t) {
    this.queue.push({ e, t });
  }

  clear() {
    this.queue = [];
  }

  handle(e) {
    const W = this.W;
    const H = this.H;
    const floor = H * 0.8;
    switch (e.type) {
      case 'kick':
      case 'dholLo':
        this.e.kick = Math.min(1.2, 0.6 + e.vel * 0.6);
        this.burst(W * 0.14, floor - H * 0.16, 7, this.sprites.a, 120, -60);
        break;
      case 'snare':
      case 'clap':
      case 'rim':
        this.e.snare = Math.min(1, 0.5 + e.vel * 0.5);
        if (e.vel > 0.5) this.burst(W * 0.5, H * 0.32, 9, this.sprites.b, 160, -90);
        break;
      case 'tomH':
      case 'tomL':
      case 'dholHi':
        this.e.snare = Math.max(this.e.snare, 0.5 * e.vel);
        break;
      case 'hat':
      case 'ohat':
      case 'shaker':
        this.e.hat = Math.max(this.e.hat, 0.4 + e.vel * 0.6);
        break;
      case 'crash':
        this.e.crash = 1;
        this.burst(W * 0.5, H * 0.45, 26, this.sprites.glow, 260, -120);
        break;
      case 'bass':
        this.e.bass = 0.5 + e.vel * 0.5;
        break;
      case 'chord':
        this.e.chord = Math.max(this.e.chord, 0.5 + e.vel * 0.6);
        for (const m of e.notes) this.keysLit[((m % 12) + 12) % 12] = 1;
        break;
      case 'lead':
        this.e.lead = Math.max(this.e.lead, 0.4 + e.vel);
        break;
      case 'vox':
        this.e.vox = 1;
        this.voxTarget = e.midi;
        if (this.quality === 1) this.burst(W * 0.5, H * 0.42, 2, this.sprites.c, 70, -40);
        this.onVox && this.onVox(e);
        break;
      case 'phrase':
        this.onPhrase && this.onPhrase(e);
        break;
      case 'bar':
        this.section = e.section;
        this.onBar && this.onBar(e);
        break;
      default:
    }
  }

  burst(x, y, n, sprite, speed, lift) {
    if (this.reduced) return;
    const count = this.quality < 1 ? Math.ceil(n / 2) : n;
    for (let i = 0; i < count; i++) {
      if (this.particles.length >= this.maxParticles) this.particles.shift();
      const a = Math.random() * TAU;
      const s = speed * (0.3 + Math.random() * 0.7);
      this.particles.push({
        x,
        y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s + lift,
        life: 1,
        decay: 0.9 + Math.random() * 0.9,
        size: 6 + Math.random() * 12,
        sprite,
      });
    }
  }

  loop(now) {
    requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, (now - this.lastT) / 1000);
    this.lastT = now;
    this.trackPerf(dt);

    const p = this.player;
    const playing = p.state === 'playing';
    if (p.ctx && p.state !== 'stopped') {
      const audible = p.ctx.currentTime - p.latency;
      while (this.queue.length && this.queue[0].t <= audible) this.handle(this.queue.shift().e);
    } else if (this.queue.length) this.queue = [];

    // decay energies
    const k = (rate) => Math.exp(-dt * rate);
    this.e.kick *= k(9);
    this.e.snare *= k(8);
    this.e.hat *= k(14);
    this.e.bass *= k(5);
    this.e.chord *= k(2.2);
    this.e.lead *= k(6);
    this.e.vox *= k(3);
    this.e.crash *= k(1.5);
    for (let i = 0; i < 12; i++) this.keysLit[i] *= k(2.5);
    this.voxMidi += (this.voxTarget - this.voxMidi) * Math.min(1, dt * 10);

    const beat = playing || p.state === 'paused' ? p.position() : now / 1000;
    this.draw(now / 1000, beat, playing, dt);
  }

  trackPerf(dt) {
    this.frameTimes.push(dt);
    if (this.frameTimes.length > 120) {
      const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
      this.frameTimes = [];
      if (avg > 0.024 && this.quality === 1) {
        this.quality = 0.5;
        this.maxParticles = 90;
        this.resize();
      }
    }
  }

  draw(time, beat, playing, dt) {
    const g = this.g;
    const { W, H, rgb, sprites } = this;
    const dpr = this.dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;

    // ---- background
    if (!this.bgGrad) {
      const grd = g.createLinearGradient(0, 0, 0, H);
      grd.addColorStop(0, this.pal.bg1);
      grd.addColorStop(0.62, rgba(rgb.bg2.map((c, i) => Math.round(c * 0.35 + rgb.bg1[i] * 0.65)), 1));
      grd.addColorStop(1, this.pal.bg1);
      this.bgGrad = grd;
    }
    g.fillStyle = this.bgGrad;
    g.fillRect(0, 0, W, H);

    const chorus = this.section === 'chorus' ? 1 : 0;
    const phase = ((beat % 1) + 1) % 1;
    const pulse = playing ? Math.pow(1 - phase, 3) : 0.15 + 0.1 * Math.sin(time * 2);
    const floor = H * 0.8;

    g.globalCompositeOperation = 'lighter';
    // sun / stage light
    g.globalAlpha = 0.28 + 0.25 * this.e.kick + 0.2 * chorus;
    const sun = H * (0.9 + 0.12 * this.e.kick);
    g.drawImage(sprites.b, W / 2 - sun, floor - sun * 1.05, sun * 2, sun * 2);

    // light beams
    const beams = 3;
    for (let i = 0; i < beams; i++) {
      const sx = W * (0.2 + 0.3 * i);
      const ang = this.reduced ? (i - 1) * 0.25 : Math.sin(time * 0.5 + i * 1.7) * 0.35;
      const len = H * 1.1;
      const spread = 0.13;
      g.globalAlpha = 0.05 + 0.06 * chorus + 0.05 * this.e.snare;
      g.fillStyle = rgba(i === 1 ? rgb.a : rgb.c, 1);
      g.beginPath();
      g.moveTo(sx, -10);
      g.lineTo(sx + Math.sin(ang - spread) * len, Math.cos(ang - spread) * len);
      g.lineTo(sx + Math.sin(ang + spread) * len, Math.cos(ang + spread) * len);
      g.closePath();
      g.fill();
    }

    // perspective floor grid
    g.globalAlpha = 0.35 + 0.25 * this.e.kick;
    g.strokeStyle = rgba(rgb.b, 0.6);
    g.lineWidth = 1;
    g.beginPath();
    const vpY = floor - H * 0.06;
    for (let i = -7; i <= 7; i++) {
      g.moveTo(W / 2 + i * W * 0.02, vpY + 4);
      g.lineTo(W / 2 + i * W * 0.22, H);
    }
    const scroll = this.reduced ? 0 : playing ? beat % 1 : (time * 0.5) % 1;
    for (let i = 0; i < 7; i++) {
      const z = (i + 1 - scroll) / 7;
      const y = vpY + (H - vpY) * z * z;
      g.moveTo(0, y);
      g.lineTo(W, y);
    }
    g.stroke();

    // ---- spectrum + waveform
    const an = this.player.analyser;
    if (an) {
      if (!this.freq) {
        this.freq = new Uint8Array(an.frequencyBinCount);
        this.wave = new Uint8Array(256);
      }
      const active = this.player.state !== 'stopped';
      if (active) an.getByteFrequencyData(this.freq);
      else this.freq.fill(0);
      const bars = this.quality < 1 ? 24 : 40;
      const bw = W / bars;
      const bins = this.freq.length;
      g.globalAlpha = 0.55;
      for (let i = 0; i < bars; i++) {
        // log-spaced bins
        const lo = Math.floor(Math.pow(bins * 0.7, i / bars));
        const hi = Math.max(lo + 1, Math.floor(Math.pow(bins * 0.7, (i + 1) / bars)));
        let m = 0;
        for (let j = lo; j < hi && j < bins; j++) m = Math.max(m, this.freq[j]);
        const v = m / 255;
        const h = (0.02 + v * v * 0.24) * H;
        g.fillStyle = rgba(i % 2 ? rgb.a : rgb.b, 0.35 + v * 0.5);
        g.fillRect(i * bw + 1, H - h, bw - 2, h);
      }
      if (active) {
        an.getByteTimeDomainData(this.wave);
        g.globalAlpha = 0.65;
        g.strokeStyle = rgba(rgb.c, 0.8);
        g.lineWidth = 1.5;
        g.beginPath();
        const wy = H * 0.14;
        for (let i = 0; i < this.wave.length; i += 2) {
          const x = (i / (this.wave.length - 1)) * W;
          const y = wy + ((this.wave[i] - 128) / 128) * H * 0.09;
          if (i === 0) g.moveTo(x, y);
          else g.lineTo(x, y);
        }
        g.stroke();
      }
    }

    // ---- band
    const u = Math.min(W / 5.2, H * 0.34);
    this.blink = (this.blink + dt) % 4.2;
    const eyesOpen = this.blink < 4.05 ? 1 : 0.15;
    const bounceAmp = this.reduced ? 0.15 : playing ? 1 : 0.25;
    this.drawDrummer(W * 0.14, floor, u * 0.9, pulse * bounceAmp, eyesOpen);
    this.drawBassist(W * 0.32, floor, u * 0.85, pulse * bounceAmp, time, eyesOpen);
    this.drawKeys(W * 0.68, floor, u * 0.85, pulse * bounceAmp, eyesOpen);
    this.drawLead(W * 0.86, floor, u * 0.85, pulse * bounceAmp, time, eyesOpen);
    this.drawSinger(W * 0.5, floor, u * 1.05, pulse * bounceAmp, time, eyesOpen);

    // ---- particles
    g.globalCompositeOperation = 'lighter';
    const parts = this.particles;
    for (let i = parts.length - 1; i >= 0; i--) {
      const q = parts[i];
      q.life -= dt * q.decay;
      if (q.life <= 0) {
        parts.splice(i, 1);
        continue;
      }
      q.vy += 120 * dt;
      q.x += q.vx * dt;
      q.y += q.vy * dt;
      g.globalAlpha = q.life * 0.9;
      const s = q.size * (0.5 + q.life * 0.5);
      g.drawImage(q.sprite, q.x - s, q.y - s, s * 2, s * 2);
    }

    // crash flash
    if (this.e.crash > 0.02 && !this.reduced) {
      g.globalAlpha = this.e.crash * 0.25;
      g.fillStyle = rgba(rgb.glow, 1);
      g.fillRect(0, 0, W, H);
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
  }

  glow(sprite, x, y, r, a) {
    const g = this.g;
    g.globalCompositeOperation = 'lighter';
    g.globalAlpha = Math.max(0, Math.min(1, a));
    g.drawImage(sprite, x - r, y - r, r * 2, r * 2);
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
  }

  shadow(x, floor, w) {
    const g = this.g;
    g.globalAlpha = 0.45;
    g.fillStyle = '#000';
    g.beginPath();
    g.ellipse(x, floor + 2, w, w * 0.18, 0, 0, TAU);
    g.fill();
    g.globalAlpha = 1;
  }

  head(x, y, r, color, eyesOpen, look = 0) {
    const g = this.g;
    g.fillStyle = color;
    g.beginPath();
    g.arc(x, y, r, 0, TAU);
    g.fill();
    g.fillStyle = 'rgba(10,6,20,0.85)';
    const ey = r * 0.18 * eyesOpen + 0.6;
    for (const s of [-1, 1]) {
      g.beginPath();
      g.ellipse(x + s * r * 0.36 + look * r * 0.12, y - r * 0.05, r * 0.12, ey, 0, 0, TAU);
      g.fill();
    }
  }

  drawDrummer(x, floor, u, pulse, eyes) {
    const g = this.g;
    const { rgb, sprites } = this;
    const k = this.e.kick;
    this.shadow(x, floor, u * 0.45);
    const R = u * 0.3 * (1 + k * 0.1);
    const cy = floor - R;
    // drummer head behind kit
    const hy = cy - R - u * 0.14 - pulse * u * 0.08;
    this.glow(sprites.a, x, hy, u * 0.5, 0.25 + k * 0.3);
    this.head(x, hy, u * 0.13, rgba(rgb.a, 1), eyes);
    // kick drum
    this.glow(sprites.a, x, cy, R * 2.2, 0.25 + k * 0.6);
    g.fillStyle = rgba(rgb.bg1, 0.92);
    g.beginPath();
    g.arc(x, cy, R, 0, TAU);
    g.fill();
    g.lineWidth = 3;
    g.strokeStyle = rgba(rgb.a, 0.7 + k * 0.3);
    g.stroke();
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(x, cy, R * (0.55 + k * 0.2), 0, TAU);
    g.stroke();
    // toms
    const s = this.e.snare;
    for (const side of [-1, 1]) {
      const tx = x + side * R * 0.95;
      const ty = cy - R * 0.95 - (side > 0 ? s : 0) * u * 0.04;
      g.fillStyle = rgba(side > 0 ? rgb.b : rgb.c, 0.35 + 0.6 * (side > 0 ? s : this.e.hat * 0.5));
      g.beginPath();
      g.ellipse(tx, ty, R * 0.38, R * 0.17, 0, 0, TAU);
      g.fill();
    }
    // cymbal
    const tilt = -0.25 + this.e.hat * 0.25 + this.e.crash * 0.3;
    g.strokeStyle = rgba(rgb.glow, 0.6 + this.e.hat * 0.4);
    g.lineWidth = 3;
    g.beginPath();
    const cx = x - R * 1.35;
    const cyy = cy - R * 1.5;
    g.moveTo(cx - R * 0.45 * Math.cos(tilt), cyy - R * 0.45 * Math.sin(tilt));
    g.lineTo(cx + R * 0.45 * Math.cos(tilt), cyy + R * 0.45 * Math.sin(tilt));
    g.stroke();
  }

  drawBassist(x, floor, u, pulse, time, eyes) {
    const g = this.g;
    const { rgb, sprites } = this;
    const b = this.e.bass;
    this.shadow(x, floor, u * 0.3);
    const lift = pulse * u * 0.1;
    const bw = u * 0.32;
    const bh = u * 0.55;
    const top = floor - bh - lift;
    this.glow(sprites.c, x, top + bh * 0.4, u * 0.6, 0.2 + b * 0.5);
    g.fillStyle = rgba(rgb.c, 0.85);
    roundRect(g, x - bw / 2, top, bw, bh, bw * 0.5);
    g.fill();
    this.head(x, top - u * 0.12, u * 0.13, rgba(rgb.c, 1), eyes, 0.5);
    // bass guitar neck with vibrating strings
    const nx1 = x - bw * 0.9;
    const ny1 = top + bh * 0.78;
    const nx2 = x + bw * 1.25;
    const ny2 = top + bh * 0.05;
    g.strokeStyle = rgba(rgb.bg1, 0.9);
    g.lineWidth = u * 0.07;
    g.beginPath();
    g.moveTo(nx1, ny1);
    g.lineTo(nx2, ny2);
    g.stroke();
    g.strokeStyle = rgba(rgb.glow, 0.5 + b * 0.5);
    g.lineWidth = 1;
    const dx = nx2 - nx1;
    const dy = ny2 - ny1;
    const len = Math.hypot(dx, dy);
    const nxp = -dy / len;
    const nyp = dx / len;
    for (let sIdx = 0; sIdx < 4; sIdx++) {
      const off = (sIdx - 1.5) * u * 0.014;
      g.beginPath();
      for (let i = 0; i <= 10; i++) {
        const tt = i / 10;
        const vib = this.reduced ? 0 : Math.sin(tt * Math.PI) * Math.sin(time * 60 + sIdx) * b * u * 0.025;
        const px = nx1 + dx * tt + nxp * (off + vib);
        const py = ny1 + dy * tt + nyp * (off + vib);
        if (i === 0) g.moveTo(px, py);
        else g.lineTo(px, py);
      }
      g.stroke();
    }
  }

  drawKeys(x, floor, u, pulse, eyes) {
    const g = this.g;
    const { rgb, sprites } = this;
    const c = this.e.chord;
    const lift = pulse * u * 0.06;
    const dw = u * 0.95;
    const dh = u * 0.16;
    const dy = floor - u * 0.42;
    this.shadow(x, floor, u * 0.45);
    // player behind
    const hy = dy - u * 0.2 - lift * 1.5;
    this.glow(sprites.b, x, hy, u * 0.45, 0.2 + c * 0.25);
    g.fillStyle = rgba(rgb.b, 0.85);
    roundRect(g, x - u * 0.16, hy + u * 0.08, u * 0.32, u * 0.3, u * 0.1);
    g.fill();
    this.head(x, hy, u * 0.13, rgba(rgb.b, 1), eyes, -0.4);
    // stand
    g.strokeStyle = rgba(rgb.glow, 0.35);
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(x - dw * 0.35, floor);
    g.lineTo(x + dw * 0.35, dy + dh);
    g.moveTo(x + dw * 0.35, floor);
    g.lineTo(x - dw * 0.35, dy + dh);
    g.stroke();
    // keyboard
    g.fillStyle = rgba(rgb.bg1, 0.95);
    roundRect(g, x - dw / 2, dy, dw, dh, 4);
    g.fill();
    const kw = dw / 12;
    for (let i = 0; i < 12; i++) {
      const lit = this.keysLit[i];
      const black = [1, 3, 6, 8, 10].includes(i);
      g.fillStyle = lit > 0.05 ? rgba(black ? rgb.b : rgb.a, 0.35 + lit * 0.65) : black ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.2)';
      g.fillRect(x - dw / 2 + i * kw + 1, dy + (black ? 2 : dh * 0.35), kw - 2, black ? dh * 0.55 : dh * 0.58);
      if (lit > 0.3 && this.quality === 1) this.glow(black ? sprites.b : sprites.a, x - dw / 2 + (i + 0.5) * kw, dy, kw * 1.6, lit * 0.5);
    }
  }

  drawLead(x, floor, u, pulse, time, eyes) {
    const g = this.g;
    const { rgb, sprites } = this;
    const l = this.e.lead;
    this.shadow(x, floor, u * 0.25);
    const cy = floor - u * 0.55 - pulse * u * 0.12 - Math.sin(time * 1.6) * u * 0.04;
    const r = u * 0.22 * (1 + l * 0.15);
    this.glow(sprites.glow, x, cy, r * 3, 0.2 + l * 0.5);
    const rot = this.reduced ? 0 : time * 0.8 + l;
    g.fillStyle = rgba(rgb.glow, 0.9);
    g.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = rot + (i * TAU) / 6;
      const px = x + Math.cos(a) * r;
      const py = cy + Math.sin(a) * r;
      if (i === 0) g.moveTo(px, py);
      else g.lineTo(px, py);
    }
    g.closePath();
    g.fill();
    // face
    g.fillStyle = 'rgba(10,6,20,0.85)';
    for (const s of [-1, 1]) {
      g.beginPath();
      g.ellipse(x + s * r * 0.32, cy - r * 0.05, r * 0.1, r * 0.16 * eyes + 0.6, 0, 0, TAU);
      g.fill();
    }
    // orbiting notes
    for (let i = 0; i < 3; i++) {
      const a = time * 1.5 + (i * TAU) / 3;
      this.glow(sprites.a, x + Math.cos(a) * r * 1.6, cy + Math.sin(a) * r * 0.6, r * 0.35, 0.3 + l * 0.6);
    }
  }

  drawSinger(x, floor, u, pulse, time, eyes) {
    const g = this.g;
    const { rgb, sprites } = this;
    const v = this.e.vox;
    const chorus = this.section === 'chorus';
    const pitchLift = Math.max(-1, Math.min(1, (this.voxMidi - 64) / 10)) * u * 0.06;
    this.shadow(x, floor, u * 0.38);
    const bodyTop = floor - u * 0.58 - pulse * u * 0.1 - pitchLift;
    // mic stand
    g.strokeStyle = rgba(rgb.glow, 0.45);
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(x + u * 0.28, floor);
    g.lineTo(x + u * 0.28, bodyTop + u * 0.02);
    g.lineTo(x + u * 0.12, bodyTop - u * 0.06);
    g.stroke();
    // body (cape)
    this.glow(sprites.glow, x, bodyTop, u * (0.9 + v * 0.3), 0.3 + v * 0.4 + (chorus ? 0.15 : 0));
    g.fillStyle = rgba(rgb.b, 0.9);
    g.beginPath();
    g.moveTo(x, bodyTop);
    g.quadraticCurveTo(x + u * 0.32, floor - u * 0.1, x + u * 0.26, floor - 2);
    g.lineTo(x - u * 0.26, floor - 2);
    g.quadraticCurveTo(x - u * 0.32, floor - u * 0.1, x, bodyTop);
    g.fill();
    // head
    const hr = u * 0.19;
    const hy = bodyTop - hr * 0.9;
    if (chorus || v > 0.3) {
      g.strokeStyle = rgba(rgb.glow, 0.25 + v * 0.5);
      g.lineWidth = 2;
      g.beginPath();
      g.arc(x, hy, hr * (1.45 + 0.15 * Math.sin(time * 4)), 0, TAU);
      g.stroke();
    }
    this.head(x, hy, hr, rgba(rgb.glow, 1), eyes);
    // mouth opens with the voice
    g.fillStyle = 'rgba(10,6,20,0.9)';
    g.beginPath();
    g.ellipse(x, hy + hr * 0.45, hr * 0.22, hr * (0.04 + 0.22 * v), 0, 0, TAU);
    g.fill();
    // mic head
    g.fillStyle = rgba(rgb.c, 0.95);
    g.beginPath();
    g.arc(x + u * 0.12, bodyTop - u * 0.07, u * 0.035, 0, TAU);
    g.fill();
  }
}
