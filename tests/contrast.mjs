// WCAG contrast for every text/background pair, in every mood palette: node tests/contrast.mjs
import { STYLES } from '../js/styles.js';
const hex = (h) => { h = h.replace('#', ''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
const blend = (fg, bg, a) => fg.map((c, i) => c * a + bg[i] * (1 - a));
const lum = (rgb) => { const [r, g, b] = rgb.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
let fail = 0;
const W = [255, 255, 255], K = [0, 0, 0];
for (const [mood, st] of Object.entries(STYLES)) {
  const p = Object.fromEntries(Object.entries(st.palette).map(([k, v]) => [k, hex(v)]));
  const card = blend(W, p.bg1, 0.055);
  const canvasMid = blend(p.bg2, p.bg1, 0.35); // brightest part of the stage gradient
  const hudBg = blend(K, canvasMid, 0.45);
  const pairs = [
    ['body text on card', hex('#f6f1ff'), card, 4.5],
    ['muted text on card', hex('#b8aed0'), card, 4.5],
    ['placeholder on textarea', hex('#8f86a8'), blend(K, card, 0.28), 4.5],
    ['karaoke upcoming syllable', blend(W, card, 0.5), card, 4.5],
    ['karaoke active syllable', p.a, card, 4.5],
    ['primary button text on accent a', hex('#160b24'), p.a, 4.5],
    ['primary button text on accent b', hex('#160b24'), p.b, 4.5],
    ['HUD section label', p.a, hudBg, 4.5],
    ['HUD meta', hex('#f6f1ff'), hudBg, 4.5],
    ['chord name on stage (22px bold = large)', p.glow, canvasMid, 3],
    ['focus ring vs card (non-text, 3:1)', p.glow, card, 3],
  ];
  for (const [name, fg, bg, min] of pairs) {
    const r = ratio(fg, bg);
    if (r < min) { fail++; console.log(`FAIL ${mood.padEnd(8)} ${name}: ${r.toFixed(2)} < ${min}`); }
  }
  const worst = Math.min(...pairs.map(([, fg, bg, min]) => ratio(fg, bg) / min));
  console.log(`${mood.padEnd(8)} ${pairs.length} pairs, worst margin x${worst.toFixed(2)}`);
}
console.log(fail ? `${fail} contrast failures` : 'all contrast pairs pass WCAG AA');
process.exit(fail ? 1 : 0);
