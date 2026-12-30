// Adversarial audit: node tests/audit.mjs
import { createRequire } from 'module';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
const require = createRequire(import.meta.url);
const PW = process.env.PW_PATH || '/inner_container/opt/toolchains/.nvm/versions/node/v24.24.0/lib/node_modules/@playwright/mcp/node_modules/playwright-core';
const { chromium } = require(PW);
const EXE = process.env.CHROME || '/inner_container/opt/playwright/chromium_headless_shell-1232/chrome-headless-shell-linux64/chrome-headless-shell';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(ROOT, 'tests', 'output');
fs.mkdirSync(OUT, { recursive: true });
const PORT = 8770;
const BASE = `http://127.0.0.1:${PORT}/index.html`;
const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 800));
const results = [];
const check = (c, name, extra = '') => { results.push({ ok: !!c, name, extra }); console.log(c ? 'PASS' : 'FAIL', name, extra); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--js-flags=--expose-gc'] });
const phone = { viewport: { width: 360, height: 780 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
const errors = [];
async function open(url = BASE, extra = {}, init) {
  const ctx = await browser.newContext({ ...phone, permissions: ['clipboard-read', 'clipboard-write'], acceptDownloads: true, ...extra });
  const page = await ctx.newPage();
  if (init) await page.addInitScript(init);
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`console.${m.type()}: ${m.text()}`); });
  await page.goto(url);
  await page.waitForFunction(() => window.__aiband && window.__aiband.song);
  return { ctx, page };
}
const overflowX = (page) => page.evaluate(() => {
  const bad = [];
  if (document.documentElement.scrollWidth > innerWidth + 1) bad.push('document ' + document.documentElement.scrollWidth);
  for (const el of document.querySelectorAll('main *, header *')) {
    const r = el.getBoundingClientRect();
    if (r.width && (r.right > innerWidth + 1 || r.left < -1) && getComputedStyle(el).position !== 'fixed') bad.push(`${el.tagName}.${el.className} ${Math.round(r.left)}..${Math.round(r.right)}`);
  }
  return bad.slice(0, 6);
});
const S = (page) => page.evaluate(() => { const a = window.__aiband; return { state: a.player.state, mood: a.song.mood, line: a.song.line, bpm: a.song.bpm, key: a.song.key, pos: a.player.position(), units: a.song.units.length }; });

const { ctx, page } = await open();
const cdp = await ctx.newCDPSession(page);
// live audio-node accounting via the CDP WebAudio domain
const live = new Map(); let realtimeCtx = null; let created = 0;
cdp.on('WebAudio.contextCreated', (e) => { if (e.context.contextType === 'realtime') realtimeCtx = e.context.contextId; });
cdp.on('WebAudio.audioNodeCreated', (e) => { created++; live.set(e.node.nodeId, e.node.contextId); });
cdp.on('WebAudio.audioNodeWillBeDestroyed', (e) => live.delete(e.nodeId));
await cdp.send('WebAudio.enable');
const liveRealtime = () => [...live.values()].filter((c) => c === realtimeCtx).length;

// 1. empty line
await page.fill('#line', '   ');
await page.tap('#make');
await sleep(300);
check(/Type a line/.test(await page.textContent('#toast')) && (await S(page)).state === 'stopped', 'empty line: friendly hint, nothing breaks');

// 2. very long line (typed and via URL)
const long = 'Aaj ki raat bohat lambi hai aur main soch raha hoon ke zindagi kitni ajeeb hai '.repeat(5);
await page.fill('#line', long);
const typedLen = (await page.inputValue('#line')).length;
await page.tap('#make');
await sleep(1500);
let s = await S(page);
check(typedLen <= 120 && s.state === 'playing' && s.units > 10, 'long line typed: capped at 120 chars and plays', `len ${typedLen}, ${s.units} units`);
const ta = await page.$eval('#line', (t) => ({ sh: t.scrollHeight, ch: t.clientHeight }));
const kh = await page.$eval('#karaoke', (k) => k.getBoundingClientRect().height);
check(ta.sh <= ta.ch + 2 && kh < 200, 'long line: textarea shows all text, karaoke stays compact', `textarea ${ta.sh}/${ta.ch}px, karaoke ${Math.round(kh)}px`);
check((await overflowX(page)).length === 0, 'long line: no horizontal overflow', JSON.stringify(await overflowX(page)));
await page.screenshot({ path: `${OUT}/audit-long-line.png` });
const { ctx: c2, page: p2 } = await open(`${BASE}#l=${encodeURIComponent('x'.repeat(350))}&m=sad`);
const s2 = await S(p2);
const dirOk = await p2.evaluate(() => document.getElementById('karaoke').getAttribute('dir') === 'auto');
check(s2.line.length <= 120, 'long line via URL is capped', `${s2.line.length} chars, ${s2.units} units`);
check((await overflowX(p2)).length === 0, 'unbroken 120-char word: no overflow', JSON.stringify(await overflowX(p2)));
await p2.screenshot({ path: `${OUT}/audit-unbroken.png` });
await c2.close();

// 3. Urdu script, emoji/symbols
for (const [label, l] of [['Urdu script', 'دل کی بات آج کہہ دو، بارش ہو رہی ہے'], ['emoji only', '🎸🔥🎶💃'], ['symbols only', '!!! ??? ### ...'], ['mixed RTL+emoji', 'سلام 🌙 dosto']]) {
  await page.fill('#line', l);
  await page.tap('#make');
  await sleep(1200);
  s = await S(page);
  const k = await page.evaluate(() => document.getElementById('karaoke').textContent);
  const split = await page.evaluate(() => [...document.querySelectorAll('#karaoke .w')].filter((w) => w.children.length > 1 && new Set([...w.children].map((c) => Math.round(c.getBoundingClientRect().top))).size > 1).map((w) => w.textContent));
  check(s.state === 'playing' && s.units >= 3 && k.length > 0 && (await overflowX(page)).length === 0 && split.length === 0, `${label}: composes, plays, karaoke renders, no word split across lines`, `${s.units} units, karaoke "${k.slice(0, 30)}"${split.length ? ' SPLIT: ' + split.join(',') : ''}`);
}
await page.screenshot({ path: `${OUT}/audit-urdu-emoji.png` });

// 4. rapid play/pause/remix/mood switching
await page.fill('#line', 'We drove all night chasing the city lights');
await page.tap('#make');
await sleep(500);
const moods = ['happy', 'sad', 'night', 'wedding', 'rain', 'gym'];
for (let i = 0; i < 40; i++) {
  const r = i % 4;
  if (r === 0) await page.tap('#play');
  else if (r === 1) await page.tap('#regen');
  else if (r === 2) await page.tap(`.chip[data-mood="${moods[i % 6]}"]`);
  else await page.tap('#play');
  await sleep(40);
}
await sleep(600);
s = await S(page);
// state must be coherent: whatever state, play button icon matches, and only one scheduler runs
const coh = await page.evaluate(() => { const a = window.__aiband; return { icon: document.querySelector('#play use').getAttribute('href'), state: a.player.state, songMatch: a.player.song === null || a.player.state === 'stopped' || a.player.song === a.song }; });
check(coh.songMatch && ((coh.state === 'playing') === (coh.icon === '#i-pause')), 'rapid switching: state coherent, player has current song', JSON.stringify(coh));

// 4b. pause, then change mood: pressing play must play the NEW song
await page.tap('#bigplay').catch(() => {});
if ((await S(page)).state !== 'playing') await page.tap('#play');
await sleep(800);
if ((await S(page)).state === 'playing') await page.tap('#play');
await page.tap('.chip[data-mood="rain"]');
await sleep(200);
await page.tap('#play');
await sleep(800);
const after = await page.evaluate(() => ({ playing: window.__aiband.player.state, same: window.__aiband.player.song === window.__aiband.song, mood: window.__aiband.player.song && window.__aiband.player.song.mood }));
check(after.playing === 'playing' && after.same && after.mood === 'rain', 'pause → change mood → play plays the new mood', JSON.stringify(after));

// 5. tempo / key changes mid-playback
for (const bpm of [60, 160, 97]) {
  await page.$eval('#tempo', (el, v) => { el.value = String(v); el.dispatchEvent(new Event('input')); el.dispatchEvent(new Event('change')); }, bpm);
  await sleep(500);
  s = await S(page);
  check(s.bpm === bpm && s.state === 'playing', `tempo ${bpm} mid-playback keeps playing`, `pos ${s.pos.toFixed(1)}`);
}
for (const key of ['0', '6', 'auto']) {
  await page.selectOption('#key', key);
  await sleep(500);
  s = await S(page);
  check(s.state === 'playing' && (key === 'auto' || s.key === +key), `key ${key} mid-playback keeps playing`);
}

// 6. seek repeatedly
const seekPos = [];
const pw = (await page.locator('#progress').boundingBox()).width;
for (let i = 0; i < 15; i++) {
  await page.click('#progress', { position: { x: 4 + ((i * 97) % (pw - 8)), y: 15 } });
  await sleep(60);
}
await sleep(700);
s = await S(page);
check(s.state === 'playing' && s.pos >= 0, 'seek 15x rapidly: still playing', `pos ${s.pos.toFixed(1)}`);

// 7. audio node leak: after churn, stop, GC -> live realtime nodes should return near baseline
await page.tap('#play'); // pause
await page.evaluate(() => window.__aiband.player.stop());
await sleep(3500);
await cdp.send('HeapProfiler.enable');
for (let i = 0; i < 3; i++) { await cdp.send('HeapProfiler.collectGarbage'); await sleep(400); }
const leftover = liveRealtime();
check(leftover < 60, 'no audio node leak after churn + stop (live nodes in realtime context)', `${leftover} live of ${created} created`);

// 8. share link round trip for each mood
for (const m of moods) {
  await page.tap(`.chip[data-mood="${m}"]`);
  await sleep(150);
  await page.tap('#share');
  await sleep(200);
  const url = await page.evaluate(() => navigator.clipboard.readText());
  const a = await page.evaluate(() => JSON.stringify(window.__aiband.song.events));
  const o = await open(url.replace(/^https?:\/\/[^/]+/, `http://127.0.0.1:${PORT}`));
  const b = await o.page.evaluate(() => JSON.stringify(window.__aiband.song.events));
  check(a === b, `share round-trip ${m}`);
  await o.ctx.close();
}

// 9. WAV for the longest possible song (long line, Sad, slowest tempo)
await page.fill('#line', long);
await page.tap('#make');
await sleep(300);
await page.tap('.chip[data-mood="sad"]');
await page.$eval('#tempo', (el) => { el.value = el.min; el.dispatchEvent(new Event('input')); el.dispatchEvent(new Event('change')); });
await sleep(300);
await page.evaluate(() => window.__aiband.player.stop());
const dur = await page.evaluate(() => window.__aiband.song.duration);
const t0 = Date.now();
const dlP = page.waitForEvent('download', { timeout: 300000 });
await page.tap('#wav');
const dl = await dlP;
const wavPath = path.join(OUT, 'longest.wav');
await dl.saveAs(wavPath);
const wav = fs.readFileSync(wavPath);
let peak = 0; for (let i = 44; i < wav.length; i += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)));
const wavSecs = (wav.length - 44) / 4 / 44100;
check(wav.toString('ascii', 0, 4) === 'RIFF' && Math.abs(wavSecs - dur) < 0.1 && peak < 32767, 'WAV of longest song', `${wavSecs.toFixed(1)}s, ${(wav.length / 1048576).toFixed(1)} MB, ${((Date.now() - t0) / 1000).toFixed(1)}s render, peak ${(20 * Math.log10(peak / 32767)).toFixed(2)} dBFS`);
fs.unlinkSync(wavPath);
await ctx.close();

// 10. mic denied
{
  const o = await open(BASE, { permissions: [] }, () => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError')); });
  await o.page.tap('#hum');
  await sleep(500);
  const t = await o.page.textContent('#toast');
  const modalHidden = await o.page.$eval('#humModal', (m) => m.hidden);
  check(/Mic blocked/.test(t) && modalHidden, 'mic denied: friendly toast, modal closed', t);
  await o.ctx.close();
}
// 10b. no mediaDevices at all (http, old browser)
{
  const o = await open(BASE, {}, () => { Object.defineProperty(navigator, 'mediaDevices', { value: undefined }); });
  await o.page.tap('#hum');
  await sleep(500);
  check(/no mic access/.test(await o.page.textContent('#toast')), 'no mediaDevices: friendly toast');
  await o.ctx.close();
}

// 11. no speech voices / no speechSynthesis
{
  const o = await open(`${BASE}#l=hello+there+friend&m=happy&v=0&vm=speak`, {}, () => { delete window.speechSynthesis; window.speechSynthesis = undefined; window.SpeechSynthesisUtterance = undefined; });
  const st = await o.page.evaluate(() => ({ vm: window.__aiband.state.voiceMode, sel: document.getElementById('voiceMode').value, disabled: [...document.querySelectorAll('#voiceMode option')].filter((x) => x.disabled).length }));
  await o.page.tap('#bigplay');
  await sleep(2500);
  const pl = await o.page.evaluate(() => window.__aiband.player.state);
  check(st.vm === 'sing' && st.sel === 'sing' && st.disabled === 2 && pl === 'playing', 'no speechSynthesis: falls back to synth singer', JSON.stringify(st));
  await o.ctx.close();
}
{
  const o = await open(BASE, {}, () => { if (window.speechSynthesis) window.speechSynthesis.getVoices = () => []; });
  await o.page.selectOption('#voiceMode', 'speak');
  await o.page.tap('#play');
  await sleep(4000);
  check((await o.page.evaluate(() => window.__aiband.player.state)) === 'playing', 'speechSynthesis with zero voices: plays without errors');
  await o.ctx.close();
}

// 12. accessibility basics
{
  const o = await open();
  const a11y = await o.page.evaluate(() => {
    const out = { unlabeled: [], small: [], noFocus: [] };
    const ctrls = [...document.querySelectorAll('button, select, input, textarea, [role=slider], a[href]')].filter((el) => el.offsetParent !== null);
    for (const el of ctrls) {
      const name = (el.getAttribute('aria-label') || el.textContent || (el.id && document.querySelector(`label[for="${el.id}"]`)?.textContent) || '').trim();
      if (!name) out.unlabeled.push(el.id || el.className);
      const r = el.getBoundingClientRect();
      if (r.height < 44 || r.width < 44) out.small.push(`${el.id || el.className} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    return out;
  });
  check(a11y.unlabeled.length === 0, 'every visible control has an accessible name', a11y.unlabeled.join(', '));
  check(a11y.small.length === 0, 'tap targets >= 44x44', a11y.small.join(', '));
  // focus ring: tab through and verify a visible outline or box-shadow
  const noRing = [];
  for (let i = 0; i < 22; i++) {
    await o.page.keyboard.press('Tab');
    const f = await o.page.evaluate(() => { const el = document.activeElement; const cs = getComputedStyle(el); return { id: el.id || el.className || el.tagName, ring: (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2) || cs.boxShadow !== 'none' }; });
    if (!f.ring && f.id !== 'BODY') noRing.push(f.id); // BODY = focus wrapped past the last control
  }
  check(noRing.length === 0, 'keyboard focus is visible on every tab stop', [...new Set(noRing)].join(', '));
  // label-in-name: visible text must be part of the accessible name
  const lin = await o.page.evaluate(() => [...document.querySelectorAll('button[aria-label]')].filter((b) => b.offsetParent !== null).filter((b) => { const vis = b.textContent.trim().toLowerCase(); return vis && !b.getAttribute('aria-label').toLowerCase().includes(vis); }).map((b) => `${b.id}: "${b.textContent.trim()}" vs "${b.getAttribute('aria-label')}"`));
  check(lin.length === 0, 'visible label is part of accessible name (WCAG 2.5.3)', lin.join('; '));
  await o.ctx.close();
}
// reduced motion: no particles on the stage (with a control run so the check can't pass vacuously)
{
  const run = async (rm) => {
    const o = await open(BASE, { reducedMotion: rm });
    await o.page.tap('#bigplay');
    let maxP = 0;
    let handled = 0;
    for (let i = 0; i < 40; i++) { await sleep(250); const r = await o.page.evaluate(() => ({ p: window.__aiband.stage.particles.length, k: Object.values(window.__aiband.stage.e).reduce((x, y) => x + y, 0) })); maxP = Math.max(maxP, r.p); if (r.k > 0.01) handled++; }
    await o.ctx.close();
    return { maxP, handled };
  };
  const normal = await run('no-preference');
  const reduced = await run('reduce');
  check(normal.maxP > 0 && reduced.maxP === 0 && reduced.handled > 0, 'prefers-reduced-motion: no particles (control run has them, stage still reacts)', `normal max ${normal.maxP}, reduced max ${reduced.maxP}, reduced frames reacting ${reduced.handled}/40 (10 s incl. intro)`);
}

const real = errors.filter((e) => !/favicon/.test(e));
check(real.length === 0, 'no console errors / page errors during audit', [...new Set(real)].slice(0, 8).join('\n'));
await browser.close();
server.kill();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} audit checks passed`);
fs.writeFileSync(path.join(OUT, 'audit-results.json'), JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);
