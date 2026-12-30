// Headless phone-size test: node tests/browser.mjs  (serves the site itself)
import { createRequire } from 'module';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
const require = createRequire(import.meta.url);
const PW = process.env.PW_PATH || '/inner_container/opt/toolchains/.nvm/versions/node/v24.24.0/lib/node_modules/@playwright/mcp/node_modules/playwright-core';
const { chromium } = require(PW);
const EXE = process.env.CHROME || '/inner_container/opt/playwright/chromium-1232/chrome-linux64/chrome';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(ROOT, 'tests', 'output');
fs.mkdirSync(OUT, { recursive: true });
const PORT = 8765;
const URL0 = `http://127.0.0.1:${PORT}/index.html`;

const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 800));

const results = [];
const check = (cond, name, extra = '') => { results.push({ ok: !!cond, name, extra }); console.log(cond ? 'PASS' : 'FAIL', name, extra); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  executablePath: EXE,
  headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${path.join(ROOT, 'tests/fake-hum.wav')}`],
});
const phone = {
  viewport: { width: 360, height: 780 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
  userAgent: 'Mozilla/5.0 (Linux; Android 10; CPH1823) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36',
};
const ctx = await browser.newContext({ ...phone, acceptDownloads: true, permissions: ['microphone', 'clipboard-read', 'clipboard-write'] });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`console.${m.type()}: ${m.text()}`); });

await page.goto(URL0);
await page.waitForFunction(() => window.__aiband && window.__aiband.song);
await page.screenshot({ path: `${OUT}/01-load.png`, fullPage: false });
check(await page.isVisible('#bigplay'), 'big play button visible on load');
const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
check(!overflow, 'no horizontal overflow at 360px');

// -------- play
await page.tap('#bigplay');
await sleep(7000);
const live = await page.evaluate(() => {
  const a = window.__aiband;
  const an = a.player.analyser;
  const d = new Uint8Array(an.frequencyBinCount);
  an.getByteFrequencyData(d);
  return { state: a.player.state, pos: a.player.position(), energy: d.reduce((x, y) => x + y, 0), ctxState: a.player.ctx.state, section: document.getElementById('section').textContent, karaokeOn: document.querySelectorAll('.karaoke .u.done, .karaoke .u.on').length };
});
check(live.state === 'playing' && live.pos > 4, 'playback running', JSON.stringify(live));
check(live.energy > 1000, 'analyser hears audio (spectrum energy)', String(live.energy));
check(live.karaokeOn > 0, 'karaoke highlights syllables', String(live.karaokeOn));
await page.screenshot({ path: `${OUT}/02-playing.png` });

// -------- fps (normal, then 4x CPU throttle to approximate a budget Android phone)
const fps = async () => page.evaluate(() => new Promise((res) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 3000) requestAnimationFrame(f); else res(n / ((performance.now() - t0) / 1000)); }; requestAnimationFrame(f); }));
const fpsNormal = await fps();
const cdp = await ctx.newCDPSession(page);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
const fpsSlow = await fps();
const frameCost = await page.evaluate(() => { const s = window.__aiband.stage; const t0 = performance.now(); for (let i = 0; i < 60; i++) s.draw(performance.now() / 1000, window.__aiband.player.position(), true, 1 / 60); return (performance.now() - t0) / 60; });
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
check(fpsNormal > 50, 'fps normal', fpsNormal.toFixed(1));
check(fpsSlow > 40, 'fps with 4x CPU throttle', fpsSlow.toFixed(1));
console.log('     stage draw cost at 4x throttle: ' + frameCost.toFixed(2) + ' ms/frame');

// -------- pause / resume
await page.tap('#play');
await sleep(300);
const p1 = await page.evaluate(() => window.__aiband.player.state);
await page.tap('#play');
await sleep(300);
const p2 = await page.evaluate(() => window.__aiband.player.state);
check(p1 === 'paused' && p2 === 'playing', 'pause/resume', `${p1} -> ${p2}`);

// -------- moods (keeps the line)
for (const m of ['happy', 'sad', 'night', 'wedding', 'rain', 'gym']) {
  await page.tap(`.chip[data-mood="${m}"]`);
  await sleep(1500);
  const s = await page.evaluate(() => ({ mood: window.__aiband.song.mood, line: window.__aiband.song.line, st: window.__aiband.player.state }));
  check(s.mood === m && s.line === 'Mehndi ki raat hai, dil mein baraat hai' && s.st === 'playing', `mood ${m} keeps line and keeps playing`);
  await page.screenshot({ path: `${OUT}/03-mood-${m}.png` });
}

// -------- type a new line
await page.fill('#line', 'Chai thandi ho gayi, par yaadein garam hain');
await page.tap('#make');
await sleep(2500);
check((await page.evaluate(() => window.__aiband.song.line)) === 'Chai thandi ho gayi, par yaadein garam hain', 'typed line becomes a song');

// -------- regenerate
const before = await page.evaluate(() => JSON.stringify(window.__aiband.song.events.filter((e) => e.type === 'vox').map((e) => [e.t, e.midi])));
await page.tap('#regen');
await sleep(800);
const after = await page.evaluate(() => JSON.stringify(window.__aiband.song.events.filter((e) => e.type === 'vox').map((e) => [e.t, e.midi])));
check(before !== after, 'remix creates a different variation');

// -------- seek
await page.click('#progress', { position: { x: 200, y: 15 } });
await sleep(800);
const seekPos = await page.evaluate(() => window.__aiband.player.position() / 4);
check(seekPos > 10, 'seek on progress bar', `bar ${seekPos.toFixed(1)}`);

// -------- share link reproduces the same song for someone else
await page.tap('#share');
await sleep(400);
const shared = await page.evaluate(() => navigator.clipboard.readText());
const songA = await page.evaluate(() => JSON.stringify(window.__aiband.song.events));
const ctx2 = await browser.newContext(phone);
const page2 = await ctx2.newPage();
page2.on('pageerror', (e) => errors.push('page2 pageerror: ' + e.message));
await page2.goto(shared.replace(/^https?:\/\/[^/]+/, `http://127.0.0.1:${PORT}`));
await page2.waitForFunction(() => window.__aiband && window.__aiband.song);
const songB = await page2.evaluate(() => JSON.stringify(window.__aiband.song.events));
check(shared.includes('#l=') && songA === songB, 'share link opens the identical song', shared.slice(0, 90) + '…');
await page2.screenshot({ path: `${OUT}/04-shared-link.png` });
await ctx2.close();

// -------- WAV download
await page.tap('#play'); // pause live playback
const dlPromise = page.waitForEvent('download', { timeout: 120000 });
const t0 = Date.now();
await page.tap('#wav');
const dl = await dlPromise;
const wavPath = path.join(OUT, dl.suggestedFilename());
await dl.saveAs(wavPath);
const wav = fs.readFileSync(wavPath);
const hdr = wav.toString('ascii', 0, 4) + wav.toString('ascii', 8, 12);
let maxS = 0; for (let i = 44; i < wav.length; i += 2) maxS = Math.max(maxS, Math.abs(wav.readInt16LE(i)));
check(hdr === 'RIFFWAVE' && wav.length > 1e6, 'WAV download valid', `${dl.suggestedFilename()} ${(wav.length / 1048576).toFixed(1)}MB in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
check(maxS < 32767 * 0.9, 'WAV never clips (peak below -0.9 dBFS)', `peak ${(20 * Math.log10(maxS / 32767)).toFixed(2)} dBFS`);

// -------- per-mood mix levels (pre-normalization, offline render)
const levels = await page.evaluate(async () => {
  const { analyzeBuffer } = await import('./js/engine.js');
  const a = window.__aiband;
  const out = {};
  for (const m of ['happy', 'sad', 'night', 'wedding', 'rain', 'gym']) {
    const s = a.compose({ line: 'We drove all night chasing the city lights', mood: m });
    const buf = await a.renderOffline(s, { voiceMode: 'sing' });
    const r = analyzeBuffer(buf);
    let nan = false; const d = buf.getChannelData(0); for (let i = 0; i < d.length; i += 97) if (!Number.isFinite(d[i])) { nan = true; break; }
    out[m] = { peakDb: +(20 * Math.log10(r.peak)).toFixed(2), rmsDb: +(20 * Math.log10(r.rms)).toFixed(2), nan, secs: +buf.duration.toFixed(1) };
  }
  return out;
});
for (const [m, l] of Object.entries(levels)) {
  check(!l.nan && l.peakDb <= 0 && l.rmsDb > -26, `mix ${m}: no clipping, healthy level`, JSON.stringify(l));
}

// -------- hum with fake mic
await page.tap('#hum');
await sleep(5500);
const hum = await page.evaluate(() => ({ hum: window.__aiband.state.hum, toast: document.getElementById('toast').textContent }));
check(Array.isArray(hum.hum) && hum.hum.length >= 3, 'hum: pitch contour detected from mic', JSON.stringify(hum));
await page.screenshot({ path: `${OUT}/05-after-hum.png` });

// -------- mic denied falls back gracefully
const ctx3 = await browser.newContext({ ...phone, permissions: [] });
const page3 = await ctx3.newPage();
page3.on('pageerror', (e) => errors.push('page3 pageerror: ' + e.message));
await page3.goto(URL0);
await page3.waitForFunction(() => window.__aiband && window.__aiband.song);
await page3.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError')); });
await page3.tap('#hum');
await sleep(800);
const deniedToast = await page3.textContent('#toast');
check(/Mic blocked/.test(deniedToast), 'mic denied shows friendly fallback', deniedToast);
await page3.tap('#bigplay');
await sleep(1500);
check((await page3.evaluate(() => window.__aiband.player.state)) === 'playing', 'still plays after mic denied');
await ctx3.close();

await page.screenshot({ path: `${OUT}/06-full.png`, fullPage: true });

const realErrors = errors.filter((e) => !/favicon/.test(e));
check(realErrors.length === 0, 'no console errors / page errors', realErrors.join('\n'));
await browser.close();
server.kill();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ results, levels, fpsNormal, fpsSlow, frameCost }, null, 2));
process.exit(failed.length ? 1 : 0);
