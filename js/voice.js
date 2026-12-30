// Speech-synthesis layer: speaks the user's words at phrase starts, pitched and
// paced to the melody. Browser TTS cannot be routed into Web Audio, so this layer
// is live-only (the WAV contains the synth singer instead).

const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
let voices = [];
let timers = [];

function loadVoices() {
  if (!synth) return;
  voices = synth.getVoices() || [];
}
if (synth) {
  loadVoices();
  if ('onvoiceschanged' in synth) synth.onvoiceschanged = loadVoices;
}

export const ttsAvailable = () => !!(synth && typeof window.SpeechSynthesisUtterance === 'function');

function pickVoice(lang) {
  if (!voices.length) loadVoices();
  if (!voices.length) return null;
  const base = lang.split('-')[0].toLowerCase();
  const prefs = base === 'hi' ? ['hi-IN', 'ur-PK', 'ur', 'en-IN'] : base === 'ur' ? ['ur-PK', 'ur', 'hi-IN', 'en-IN'] : [lang, base];
  for (const p of prefs) {
    const pl = p.toLowerCase();
    const v = voices.find((x) => x.lang && x.lang.toLowerCase().replace('_', '-') === pl) || voices.find((x) => x.lang && x.lang.toLowerCase().startsWith(pl));
    if (v) return v;
  }
  return null;
}

/** Must be called from a user gesture once, so mobile browsers allow later speech. */
export function unlockTTS() {
  if (!ttsAvailable()) return;
  try {
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    synth.speak(u);
  } catch (_) {
    /* ignore */
  }
}

/**
 * Speak `text` after `delaySec`, fitting roughly `targetSec` and sitting near `midi`.
 */
export function speakAt(text, { delaySec, targetSec, midi, lang, syllables, volume = 1 }) {
  if (!ttsAvailable() || !text) return;
  const id = setTimeout(() => {
    try {
      const u = new SpeechSynthesisUtterance(text);
      const v = pickVoice(lang || 'en-US');
      if (v) u.voice = v;
      u.lang = (v && v.lang) || lang || 'en-US';
      const natural = Math.max(0.6, syllables / 4.2);
      u.rate = Math.max(0.7, Math.min(1.35, natural / Math.max(0.5, targetSec * 0.85)));
      u.pitch = Math.max(0.6, Math.min(1.7, 1 + (midi - 64) / 20));
      u.volume = volume;
      synth.speak(u);
    } catch (_) {
      /* ignore */
    }
  }, Math.max(0, delaySec * 1000));
  timers.push(id);
}

export function cancelTTS() {
  timers.forEach(clearTimeout);
  timers = [];
  if (synth) {
    try {
      synth.cancel();
    } catch (_) {
      /* ignore */
    }
  }
}
