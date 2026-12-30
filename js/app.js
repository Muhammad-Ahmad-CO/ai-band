import { compose, normLine } from './composer.js';
import { STYLES, MOODS } from './styles.js';
import { NOTE_NAMES } from './theory.js';
import { Player, renderOffline, encodeWav } from './engine.js';
import { Stage } from './stage.js';
import { ttsAvailable, unlockTTS, speakAt, cancelTTS } from './voice.js';
import { recordHum } from './hum.js';

const $ = (id) => document.getElementById(id);
const reducedMotion = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

const DEMOS = [
  { line: 'Mehndi ki raat hai, dil mein baraat hai', mood: 'wedding', tag: 'Roman Urdu · Wedding' },
  { line: 'We drove all night chasing the city lights', mood: 'night', tag: 'English · Night Drive' },
  { line: 'My protein shake has more muscles than me', mood: 'gym', tag: 'Funny · Gym' },
];

const state = {
  line: DEMOS[0].line,
  mood: DEMOS[0].mood,
  v: 0,
  bpm: null, // null = mood default
  key: null, // null = auto
  hum: null,
  voiceMode: ttsAvailable() ? 'both' : 'sing',
};

const player = new Player();
const stage = new Stage($('stage'), player);
let song = null;
let ttsUnlocked = false;

// ------------------------------------------------------------------ URL state

function readHash() {
  const h = location.hash.replace(/^#/, '');
  if (!h) return false;
  const p = new URLSearchParams(h);
  const line = normLine(p.get('l')).slice(0, 120);
  if (!line) return false;
  state.line = line;
  state.mood = MOODS.includes(p.get('m')) ? p.get('m') : 'happy';
  state.v = Math.max(0, parseInt(p.get('v') || '0', 10) || 0);
  const t = parseInt(p.get('t') || '', 10);
  state.bpm = t >= 60 && t <= 160 ? t : null;
  const k = parseInt(p.get('k') || '', 10);
  state.key = k >= 0 && k < 12 ? k : null;
  const hum = (p.get('h') || '')
    .split('.')
    .map((x) => parseInt(x, 10))
    .filter((x) => Number.isFinite(x) && x >= -7 && x <= 9);
  state.hum = hum.length >= 3 ? hum.slice(0, 16) : null;
  const vm = p.get('vm');
  if (['both', 'sing', 'speak'].includes(vm) && (vm === 'sing' || ttsAvailable())) state.voiceMode = vm;
  return true;
}

function shareUrl() {
  const p = new URLSearchParams();
  p.set('l', state.line);
  p.set('m', state.mood);
  p.set('v', String(state.v));
  if (state.bpm != null) p.set('t', String(state.bpm));
  if (state.key != null) p.set('k', String(state.key));
  if (state.hum) p.set('h', state.hum.join('.'));
  if (state.voiceMode !== 'both') p.set('vm', state.voiceMode);
  return `${location.origin}${location.pathname}#${p.toString()}`;
}

// ------------------------------------------------------------------ UI build

function buildMoodChips() {
  const wrap = $('moods');
  wrap.innerHTML = '';
  for (const m of MOODS) {
    const st = STYLES[m];
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.dataset.mood = m;
    b.innerHTML = `<span class="dot" style="background:linear-gradient(135deg,${st.palette.a},${st.palette.b})"></span><span>${st.label}</span>`;
    b.addEventListener('click', () => setMood(m));
    wrap.appendChild(b);
  }
}

function buildKeySelect() {
  const sel = $('key');
  NOTE_NAMES.forEach((n, i) => {
    const o = document.createElement('option');
    o.value = String(i);
    o.textContent = n;
    sel.appendChild(o);
  });
}

function buildDemos() {
  const wrap = $('demos');
  DEMOS.forEach((d, i) => {
    const st = STYLES[d.mood];
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'demo';
    b.dataset.idx = String(i);
    b.innerHTML = `<span class="disc" style="background:linear-gradient(135deg,${st.palette.a},${st.palette.b})"><svg class="ic"><use href="#i-play"/></svg></span><span><b></b><small>${d.tag}</small></span>`;
    b.querySelector('b').textContent = `“${d.line}”`;
    b.addEventListener('click', () => {
      state.line = d.line;
      state.mood = d.mood;
      state.v = 0;
      state.bpm = null;
      state.key = null;
      state.hum = null;
      $('line').value = d.line;
      updateCount();
      rebuild({ play: true, from: 0 });
      $('stageWrap').scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
    });
    wrap.appendChild(b);
  });
}

function applyTheme(p) {
  const r = document.documentElement.style;
  r.setProperty('--bg1', p.bg1);
  r.setProperty('--bg2', p.bg2);
  r.setProperty('--a', p.a);
  r.setProperty('--b', p.b);
  r.setProperty('--c', p.c);
  r.setProperty('--glow', p.glow);
  document.querySelector('meta[name=theme-color]').setAttribute('content', p.bg1);
  stage.setPalette(p);
}

function syncControls() {
  document.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.mood === state.mood)));
  $('tempo').value = String(song.bpm);
  $('tempoOut').textContent = String(song.bpm);
  $('key').value = state.key == null ? 'auto' : String(state.key);
  $('voiceMode').value = state.voiceMode;
  $('humPill').hidden = !state.hum;
  document.querySelectorAll('.demo').forEach((d) => {
    const demo = DEMOS[+d.dataset.idx];
    d.classList.toggle('active', demo.line === state.line && demo.mood === state.mood);
  });
}

function renderKaraoke() {
  const k = $('karaoke');
  k.innerHTML = '';
  const chars = song.units.reduce((n, u) => n + u.text.length + (u.wordEnd ? 1 : 0), 0);
  k.classList.toggle('long', chars > 50 && chars <= 90);
  k.classList.toggle('xlong', chars > 90);
  // syllables of one word share a no-wrap group, so a line break never splits a word
  let wordEl = null;
  let lastWord = -1;
  song.units.forEach((u, i) => {
    if (u.word !== lastWord) {
      if (wordEl) k.appendChild(document.createTextNode(' '));
      wordEl = document.createElement('span');
      wordEl.className = 'w';
      k.appendChild(wordEl);
      lastWord = u.word;
    }
    const s = document.createElement('span');
    s.className = 'u';
    s.textContent = u.text;
    s.dataset.i = String(i);
    wordEl.appendChild(s);
  });
  karaokeSpans = Array.from(k.querySelectorAll('.u'));
}
let karaokeSpans = [];

function renderSegments() {
  const segs = $('segs');
  segs.innerHTML = '';
  for (const s of song.sections) {
    const e = document.createElement('span');
    e.style.flex = String(s.bars);
    e.className = s.name;
    e.title = s.name;
    segs.appendChild(e);
  }
}

function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

function updateInfo() {
  $('meta').textContent = `${song.bpm} BPM · ${song.keyName} · ${song.styleName}`;
  const chords = [...new Set(song.bars.slice(2, 6).map((b) => b.name))].join(' – ');
  $('songinfo').textContent = `Variation ${song.v + 1} · verse ${chords} · ${song.units.length} sung syllables · ${fmtTime(song.duration - 3)}`;
  $('section').textContent = player.state === 'stopped' ? 'Ready' : $('section').textContent;
  $('chord').textContent = '';
}

// ------------------------------------------------------------------ core

let resumeBar = 0; // where play starts after a paused song was rebuilt

function rebuild({ play = false, from = null } = {}) {
  const wasPlaying = player.state === 'playing';
  const wasPaused = player.state === 'paused';
  const bar = from != null ? from : wasPlaying || wasPaused ? Math.floor(player.position() / 4) : 0;
  if (wasPaused && !play) {
    // the paused audio belongs to the old song: drop it, resume the new one from the same bar
    player.stop();
    cancelTTS();
    resumeBar = Math.max(0, bar);
  }
  song = compose({ line: state.line, mood: state.mood, v: state.v, bpm: state.bpm, key: state.key, hum: state.hum });
  applyTheme(song.style.palette);
  syncControls();
  renderKaraoke();
  renderSegments();
  updateInfo();
  history.replaceState(null, '', shareUrl());
  if (play || wasPlaying) startPlayback(Math.max(0, Math.min(bar, song.bars.length - 2)));
}

async function startPlayback(fromBar = 0) {
  resumeBar = 0;
  if (!ttsUnlocked && state.voiceMode !== 'sing') {
    unlockTTS();
    ttsUnlocked = true;
  }
  cancelTTS();
  stage.clear();
  player.voiceMode = state.voiceMode;
  $('bigplay').hidden = true;
  try {
    await player.play(song, fromBar);
  } catch (err) {
    console.error(err);
    toast('Audio could not start on this device.');
  }
}

function togglePlay() {
  if (player.state === 'playing') {
    player.pause();
    cancelTTS();
  } else if (player.state === 'paused') {
    player.resume();
  } else {
    startPlayback(Math.min(resumeBar, song.bars.length - 2));
  }
}

function setMood(m) {
  if (m === state.mood) return;
  state.mood = m;
  state.bpm = null; // tempo follows the mood unless the user moves the slider again
  rebuild();
}

function makeSong() {
  const val = normLine($('line').value);
  if (!val) {
    const lw = $('line');
    lw.classList.remove('shake');
    void lw.offsetWidth;
    lw.classList.add('shake');
    lw.focus();
    toast('Type a line first, or tap a demo below.');
    return;
  }
  $('toast').classList.remove('show'); // drop a stale "type a line first" hint
  const changed = val !== state.line;
  state.line = val;
  if (changed) {
    state.v = 0;
  }
  rebuild({ play: true, from: 0 });
}

// ------------------------------------------------------------------ player hooks

player.on('event', (e, t) => {
  stage.push(e, t);
  if (e.type === 'phrase' && state.voiceMode !== 'sing') {
    if (state.voiceMode === 'speak' || e.speak) {
      const ctx = player.ctx;
      const delay = t - ctx.currentTime + (ctx.outputLatency || 0) - 0.08;
      speakAt(song.line, {
        delaySec: delay,
        targetSec: e.d * song.secPerBeat,
        midi: e.avgMidi,
        lang: song.lang,
        syllables: song.units.length / (song.repeats || 1),
        volume: state.voiceMode === 'speak' ? 1 : 0.85,
      });
    }
  }
});

player.on('state', (s) => {
  const icon = s === 'playing' ? '#i-pause' : '#i-play';
  $('play').querySelector('use').setAttribute('href', icon);
  $('play').setAttribute('aria-label', s === 'playing' ? 'Pause' : 'Play');
  if (s === 'stopped') {
    $('section').textContent = 'Ready';
    karaokeSpans.forEach((sp) => sp.classList.remove('on', 'done'));
  }
});

player.on('ended', () => {
  $('bigplay').hidden = false;
  $('bigplay').querySelector('span').textContent = 'Play again';
  setFill(0);
});

let activeUnit = -1;
stage.onPhrase = () => {
  karaokeSpans.forEach((sp) => sp.classList.remove('on', 'done'));
  activeUnit = -1;
};
stage.onVox = (e) => {
  if (activeUnit >= 0 && karaokeSpans[activeUnit]) {
    karaokeSpans[activeUnit].classList.remove('on');
    karaokeSpans[activeUnit].classList.add('done');
  }
  for (let i = 0; i < e.unit; i++) karaokeSpans[i] && karaokeSpans[i].classList.add('done');
  activeUnit = e.unit;
  karaokeSpans[e.unit] && karaokeSpans[e.unit].classList.add('on');
};
stage.onBar = (e) => {
  const names = { intro: 'Intro', verse: 'Verse', chorus: 'Chorus', outro: 'Outro' };
  $('section').textContent = names[e.section] || e.section;
  const bar = song.bars[e.bar];
  if (bar) $('chord').textContent = bar.name;
};

function setFill(frac) {
  $('fill').style.transform = `scaleX(${Math.max(0, Math.min(1, frac))})`;
}

(function progressLoop() {
  requestAnimationFrame(progressLoop);
  if (!song || player.state === 'stopped') return;
  const pos = player.position();
  const frac = pos / song.totalBeats;
  setFill(frac);
  $('time').textContent = fmtTime(Math.max(0, pos * song.secPerBeat));
  const pct = String(Math.max(0, Math.min(100, Math.round(frac * 100))));
  if ($('progress').getAttribute('aria-valuenow') !== pct) {
    $('progress').setAttribute('aria-valuenow', pct);
    $('progress').setAttribute('aria-valuetext', `${$('time').textContent} of ${fmtTime(song.duration - 3)}`);
  }
})();

function seekFromEvent(ev) {
  const r = $('progress').getBoundingClientRect();
  const frac = Math.max(0, Math.min(0.999, (ev.clientX - r.left) / r.width));
  const bar = Math.floor(frac * song.bars.length);
  startPlayback(Math.min(bar, song.bars.length - 2));
}

// ------------------------------------------------------------------ downloads / share

async function downloadWav() {
  const btn = $('wav');
  if (btn.disabled) return;
  btn.disabled = true;
  const label = btn.querySelector('span');
  label.textContent = '0%';
  try {
    const buf = await renderOffline(song, {
      voiceMode: state.voiceMode === 'speak' ? 'speak' : 'sing',
      onProgress: (p) => (label.textContent = `${Math.round(p * 100)}%`),
    });
    const blob = encodeWav(buf);
    const slug = song.line.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'song';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ai-band-${slug}-${song.mood}-v${song.v + 1}.wav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    toast(`WAV ready (${(blob.size / 1048576).toFixed(1)} MB)`);
    window.__lastWav = { size: blob.size, duration: buf.duration };
  } catch (err) {
    console.error(err);
    toast('Could not render the WAV on this browser.');
  } finally {
    btn.disabled = false;
    label.textContent = 'WAV';
  }
}

async function copyShare() {
  const url = shareUrl();
  let ok = false;
  try {
    await navigator.clipboard.writeText(url);
    ok = true;
  } catch (_) {
    const ta = document.createElement('textarea');
    ta.value = url;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      ok = document.execCommand('copy');
    } catch (_) {
      ok = false;
    }
    ta.remove();
  }
  toast(ok ? 'Link copied. Anyone who opens it hears this exact song.' : url);
}

// ------------------------------------------------------------------ hum

let humAbort = false;
async function startHum() {
  const ctx = player.ensureContext();
  if (player.state === 'playing') {
    player.pause();
    cancelTTS();
  }
  const modal = $('humModal');
  const cv = $('humCanvas');
  const g = cv.getContext('2d');
  const W = cv.width;
  const H = cv.height;
  g.clearRect(0, 0, W, H);
  $('humHint').textContent = 'Hum or sing a short tune for 4 seconds.';
  $('humProgress').style.transform = 'scaleX(0)';
  modal.hidden = false;
  humAbort = false;
  const returnFocus = document.activeElement;
  $('humCancel').focus();
  const restoreFocus = () => returnFocus && returnFocus.focus && returnFocus.focus();
  const seconds = 4;
  const pal = song.style.palette;
  let lastX = null;
  let lastY = null;
  try {
    const res = await recordHum(ctx, {
      seconds,
      onFrame: ({ rms, midi, elapsed }) => {
        const x = (elapsed / seconds) * W;
        $('humProgress').style.transform = `scaleX(${Math.min(1, elapsed / seconds)})`;
        g.fillStyle = pal.c;
        g.globalAlpha = 0.25;
        const lh = Math.min(H, rms * H * 6);
        g.fillRect(x, H - lh, 2, lh);
        g.globalAlpha = 1;
        if (midi != null) {
          const y = H - ((midi - 40) / 40) * H;
          g.strokeStyle = pal.a;
          g.lineWidth = 3;
          g.beginPath();
          g.moveTo(lastX ?? x, lastY ?? y);
          g.lineTo(x, y);
          g.stroke();
          lastX = x;
          lastY = y;
        } else {
          lastX = null;
          lastY = null;
        }
      },
    });
    modal.hidden = true;
    restoreFocus();
    if (humAbort) return;
    state.hum = res.degrees;
    if (!normLine($('line').value)) {
      $('line').value = 'la la la la la la';
      updateCount();
    }
    state.line = normLine($('line').value);
    toast(`Got it: ${res.notes.length} notes. Your hum is now the verse melody.`);
    rebuild({ play: true, from: 0 });
  } catch (err) {
    modal.hidden = true;
    restoreFocus();
    if (humAbort) return;
    const msg =
      err.message === 'denied'
        ? 'Mic blocked. No problem: your line and mood still make the song.'
        : err.message === 'unsupported'
          ? 'This browser has no mic access here (needs HTTPS). Your line still makes the song.'
          : "Didn't catch a tune. Try humming louder and closer to the mic.";
    toast(msg);
  }
}

// ------------------------------------------------------------------ misc

let toastTimer = null;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

function updateCount() {
  const ta = $('line');
  $('count').textContent = `${ta.value.length}/120`;
  // grow with the text (up to the CSS max-height) so long lines are never clipped
  ta.style.height = 'auto';
  ta.style.height = `${ta.scrollHeight + 2}px`;
}

// ------------------------------------------------------------------ wire up

function init() {
  buildMoodChips();
  buildKeySelect();
  buildDemos();
  if (!ttsAvailable()) {
    $('voiceMode').querySelectorAll('option').forEach((o) => {
      if (o.value !== 'sing') o.disabled = true;
    });
  }
  const fromLink = readHash();
  $('line').value = state.line;
  updateCount();
  rebuild();
  if (fromLink) $('bigplay').querySelector('span').textContent = 'Tap to hear this shared song';

  $('make').addEventListener('click', makeSong);
  $('line').addEventListener('input', updateCount);
  $('line').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      makeSong();
    }
  });
  $('play').addEventListener('click', togglePlay);
  $('bigplay').addEventListener('click', () => startPlayback(0));
  $('stage').addEventListener('click', () => {
    if (player.state !== 'stopped') togglePlay();
  });
  $('regen').addEventListener('click', () => {
    const val = normLine($('line').value);
    if (val) state.line = val;
    state.v += 1;
    rebuild({ play: true, from: 0 });
    toast(`Variation ${state.v + 1}`);
  });
  $('wav').addEventListener('click', downloadWav);
  $('share').addEventListener('click', copyShare);
  $('tempo').addEventListener('input', () => ($('tempoOut').textContent = $('tempo').value));
  $('tempo').addEventListener('change', () => {
    state.bpm = parseInt($('tempo').value, 10);
    rebuild();
  });
  $('key').addEventListener('change', () => {
    const v = $('key').value;
    state.key = v === 'auto' ? null : parseInt(v, 10);
    rebuild();
  });
  $('voiceMode').addEventListener('change', () => {
    state.voiceMode = $('voiceMode').value;
    cancelTTS();
    rebuild();
  });
  $('hum').addEventListener('click', startHum);
  const cancelHum = () => {
    humAbort = true;
    $('humModal').hidden = true;
    $('hum').focus();
  };
  $('humCancel').addEventListener('click', cancelHum);
  $('humModal').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') cancelHum();
    if (e.key === 'Tab') {
      e.preventDefault(); // only one control inside: keep focus trapped on it
      $('humCancel').focus();
    }
  });
  $('humClear').addEventListener('click', () => {
    state.hum = null;
    rebuild();
  });
  $('progress').addEventListener('click', seekFromEvent);
  $('progress').addEventListener('keydown', (e) => {
    if (!song) return;
    const cur = Math.floor(player.position() / 4);
    if (e.key === 'ArrowRight') startPlayback(Math.min(song.bars.length - 2, cur + 2));
    if (e.key === 'ArrowLeft') startPlayback(Math.max(0, cur - 2));
    if (e.key === 'Home') startPlayback(0);
  });
  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !['TEXTAREA', 'INPUT', 'SELECT', 'BUTTON'].includes(document.activeElement.tagName)) {
      e.preventDefault();
      togglePlay();
    }
  });
  window.addEventListener('hashchange', () => {
    if (readHash()) {
      $('line').value = state.line;
      updateCount();
      rebuild();
    }
  });

  // test hook (used by the headless test suite)
  window.__aiband = { state, player, get song() { return song; }, compose, renderOffline, encodeWav, stage };
}

init();
