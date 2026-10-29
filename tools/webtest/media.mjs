// Photo / 10 s recording (P2-10): PNG is 2x the canvas CSS size, webm video track = canvas pixels, Opus track with sound on.
// Usage: node tools/webtest/media.mjs (after tools/build_web.sh); downloads in Reviews/web/media-dl/
import puppeteer from 'puppeteer-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dist = path.join(root, 'web/dist');
const outDir = path.join(root, 'Reviews/web');
const dlDir = path.join(outDir, 'media-dl');
fs.rmSync(dlDir, { recursive: true, force: true });
fs.mkdirSync(dlDir, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  // Extensionless paths (/app, /select) map to .html, like Vite preview and static hosting (DESIGN_V2 §7.2)
  const f0 = path.join(dist, u === '/' ? 'index.html' : u);
  const f = !path.extname(f0) && fs.existsSync(f0 + '.html') ? f0 + '.html' : f0;
  if (!f.startsWith(dist) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}`;
const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  args: ['--use-angle=metal', '--enable-gpu', '--window-size=1440,900', '--autoplay-policy=no-user-gesture-required'],
  defaultViewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
});
const errors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0, n = 0;
const report = (name, ok, extra = '') => {
  n++;
  console.log(`[media] ${name}: ${ok ? 'PASS' : 'FAIL'}${extra ? '  ' + extra : ''}`);
  if (!ok) fails++;
};
async function waitFor(page, fn, arg, ms = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await page.evaluate(fn, arg).catch(() => false)) return true;
    await sleep(200);
  }
  return false;
}
// Names carry a 1 s timestamp, so two shots in one second overwrite: a changed mtime counts as new too
const mtime = (x) => fs.statSync(path.join(dlDir, x), { throwIfNoEntry: false })?.mtimeMs ?? -1;
const snap = () => new Map(fs.readdirSync(dlDir).map((x) => [x, mtime(x)]));
/** Wait for a new file with this extension (Chrome writes .crdownload first, then renames) */
async function newFile(ext, before, ms = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const f = fs.readdirSync(dlDir).find((x) => x.endsWith(ext) && before.get(x) !== mtime(x));
    if (f) {
      await sleep(300);
      return path.join(dlDir, f);
    }
    await sleep(200);
  }
  return null;
}
const pngSize = (b) => (b.length > 24 && b.readUInt32BE(12) === 0x49484452 ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null);
/** webm: EBML header + video track PixelWidth(0xB0) / PixelHeight(0xBA) (unsigned int elements) */
function webmInfo(b) {
  const ebml = b.readUInt32BE(0) === 0x1a45dfa3;
  const uint = (id) => {
    for (let i = 0; i < b.length - 3; i++) {
      if (b[i] !== id) continue;
      const sz = b[i + 1];
      if (sz < 0x81 || sz > 0x84) continue;
      const len = sz - 0x80;
      let v = 0;
      for (let k = 0; k < len; k++) v = v * 256 + b[i + 2 + k];
      if (v > 16 && v < 10000) return v;
    }
    return null;
  };
  return { ebml, w: uint(0xb0), h: uint(0xba), opus: b.includes(Buffer.from('A_OPUS')), vp: b.includes(Buffer.from('V_VP8')) || b.includes(Buffer.from('V_VP9')) };
}

async function open(url) {
  const page = await browser.newPage();
  // Beginner mode is on by default (H-01); these checks target the full bench
  await page.evaluateOnNewDocument(() => { try { localStorage.setItem('tb-beginner', '0'); } catch {} });
  page.on('pageerror', (e) => errors.push(`${url}: ${e}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${url}: ${m.text()}`); });
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir });
  await page.goto(base + url, { waitUntil: 'load' });
  return page;
}
const tool = (page, id) => page.click(`button[data-tool="${id}"]`);

/** W-02 capture panel (bench "capture", product "p-capture" since W-03): open it, set every option explicitly (choices persist), shoot. */
async function cap(page, o) {
  if (!(await page.$('#capturePanel'))) await tool(page, o.tool ?? 'capture');
  await page.waitForSelector('#capturePanel', { timeout: 5000 });
  await page.click(`[data-cap="tab-${o.tab}"]`);
  const opts = o.tab === 'photo' ? [`res-${o.res ?? 2}`, `bg-${o.bg ?? 'gradient'}`] : [`sec-${o.seconds ?? 10}`, `cam-${o.camera ?? 'follow'}`, `orient-${o.orient ?? 'landscape'}`];
  for (const id of opts) await page.click(`[data-cap="${id}"]`);
  // The sound checkbox only exists when the work makes sound
  const snd = o.tab === 'video' && (await page.$('[data-cap="sound"]'));
  if (snd && (await snd.evaluate((e) => e.checked)) !== (o.sound ?? true)) await snd.click();
  const wm = o.wm ?? true;
  if ((await page.$eval('[data-cap="wm"]', (e) => e.getAttribute('aria-checked') === 'true')) !== wm) await page.click('[data-cap="wm"]');
  if (wm) await page.click('[data-cap="side-right"]');
  await page.click('[data-cap="shoot"]');
}
/** Result dialog: download the shot, then close it. */
async function saveResult(page, ms) {
  await page.waitForSelector('[data-cap="download"]', { timeout: ms });
  await page.click('[data-cap="download"]');
  await page.click('[data-cap="result-close"]');
  await page.waitForSelector('#captureResult', { hidden: true, timeout: 5000 });
}

async function photo(page, label, canvasSel, o = {}) {
  const before = snap();
  await cap(page, { tab: 'photo', tool: label === 'Bench' ? 'capture' : 'p-capture', ...o }).then(() => saveResult(page, 30000));
  const f = await newFile('.png', before);
  const b = f ? fs.readFileSync(f) : Buffer.alloc(0);
  const sz = pngSize(b);
  const css = await page.$eval(canvasSel, (c) => [Math.round(c.getBoundingClientRect().width), Math.round(c.getBoundingClientRect().height)]);
  const meta = await page.evaluate(() => globalThis.__tbCapture?.photo);
  const want = css.map((v) => v * 2);
  report(`${label}: photo downloads PNG ${want.join('×')} (canvas ${css.join('×')} × 2)`, !!f && b.length > 20_000 && !!sz && Math.abs(sz[0] - want[0]) <= 1 && Math.abs(sz[1] - want[1]) <= 1 && meta?.width === sz[0] && meta?.bytes === b.length, `${f ? path.basename(f) : 'no file'} ${b.length} B ${sz?.join('×')} render ${meta?.renderW}×${meta?.renderH}`);
  return { f, meta };
}

/** Decode the PNG in the page and compare the watermark pill / logo with the backdrop strip just above the pill. */
async function wmPixels(page, file, rect) {
  const b64 = fs.readFileSync(file).toString('base64');
  return page.evaluate(async (b64, r) => {
    const bmp = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
    const cv = new OffscreenCanvas(bmp.width, bmp.height);
    const g = cv.getContext('2d');
    g.drawImage(bmp, 0, 0);
    const box = (x, y, w, h) => g.getImageData(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h))).data;
    const ref = box(r.x, r.y - r.h * 0.9, r.w, r.h * 0.6);
    const med = [0, 1, 2].map((c) => { const v = []; for (let i = c; i < ref.length; i += 4) v.push(ref[i]); v.sort((a, b) => a - b); return v[v.length >> 1]; });
    // Share of pixels more than 48 levels from the backdrop median on any channel; blue share = logo square
    const far = (d) => { let n = 0; for (let i = 0; i < d.length; i += 4) if (Math.max(Math.abs(d[i] - med[0]), Math.abs(d[i + 1] - med[1]), Math.abs(d[i + 2] - med[2])) > 48) n++; return +(n / (d.length / 4)).toFixed(3); };
    const blue = (d) => { let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128 && d[i + 2] - d[i] > 80) n++; return +(n / (d.length / 4)).toFixed(3); };
    const pill = box(r.x, r.y, r.w, r.h);
    const logo = box(r.logo.x, r.logo.y, r.logo.w, r.logo.h);
    return { med, pill: far(pill), logo: far(logo), logoBlue: blue(logo), alpha0: box(0, 0, 4, 4)[3] };
  }, b64, rect);
}

async function record(page, label, canvasSel, withSound) {
  const before = snap();
  const t0 = Date.now();
  await cap(page, { tab: 'video', seconds: 10, camera: 'follow', sound: withSound, tool: label === 'Bench' ? 'capture' : 'p-capture' }).then(() => saveResult(page, 25000));
  const f = await newFile('.webm', before, 25000);
  const secs = (Date.now() - t0) / 1000;
  const b = f ? fs.readFileSync(f) : Buffer.alloc(0);
  const info = b.length ? webmInfo(b) : {};
  // W-01: frames are cover-cropped into a fixed 1920×1080 2D canvas (was the WebGL canvas size)
  const px = [1920, 1080];
  const meta = await page.evaluate(() => globalThis.__tbCapture?.video);
  report(
    `${label}: 10 s recording downloads webm (${px.join('×')}, watermark on${withSound ? ', with sound' : ''})`,
    !!f && b.length > 50_000 && info.ebml && info.vp && info.w === px[0] && info.h === px[1] && secs > 9.5 && secs < 20 && meta?.seconds > 9.5 && meta?.seconds < 11 && meta?.bytes === b.length && meta?.width === 1920 && meta?.height === 1080 && meta?.watermark?.on === true && (!withSound || (info.opus && meta?.audio)),
    `${f ? path.basename(f) : 'no file'} ${b.length} B ${info.w}×${info.h} vp=${info.vp} opus=${info.opus} recorded ${meta?.seconds?.toFixed(2)} s`,
  );
}

// ---- 1. Weather product: photo + 10 s recording with sound
{
  const page = await open('/app?work=weather#product');
  const ok = await waitFor(page, () => !!document.querySelector('.prod-stage canvas') && /T=/.test(document.querySelector('#props')?.textContent ?? ''), null, 40000);
  report('weather Product page opens (3D + serial reading)', ok);
  await sleep(1500);
  await page.screenshot({ path: path.join(outDir, 'media-product.png') });
  await photo(page, 'Product (weather)', '.prod-stage canvas');
  // Sound on (user gesture: click the button), then record
  await page.click('#pSound');
  await waitFor(page, () => globalThis.__tbAudio && !globalThis.__tbAudio.muted, null, 5000);
  await record(page, 'Product (weather)', '.prod-stage canvas', true);
  await page.close();
}

// ---- 2. Bench: photo + 10 s recording (sound off: video track only)
{
  const page = await open('/app?work=weather#bench');
  const ok = await waitFor(page, () => !!document.querySelector('.stage canvas, #stage canvas, canvas') && !!document.querySelector('button[data-tool="capture"]'), null, 40000);
  report('Bench opens', ok);
  await sleep(1500);
  const sel = await page.evaluate(() => {
    const c = [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
    c.setAttribute('data-main', '1');
    return 'canvas[data-main="1"]';
  });
  // W-01 watermark: pill pixels differ from the backdrop when on; the same spot is backdrop when off (panel switch)
  const on = await photo(page, 'Bench', sel);
  const rect = on.meta?.watermark?.rect && { ...on.meta.watermark.rect, logo: on.meta.watermark.logo };
  const pxOn = on.f && rect ? await wmPixels(page, on.f, rect) : null;
  report('Bench: watermark pill bottom right (logo blue, pill far from backdrop)', !!pxOn && on.meta.watermark.on && on.meta.watermark.side === 'right' && pxOn.logoBlue > 0.4 && pxOn.pill > 0.12,
    JSON.stringify({ rect: rect && [rect.x, rect.y, rect.w, rect.h].map(Math.round), ...pxOn }));
  const off = await photo(page, 'Bench', sel, { wm: false });
  const pxOff = off.f && rect ? await wmPixels(page, off.f, rect) : null;
  report('Bench: watermark off leaves the same spot as backdrop', !!pxOff && off.meta?.watermark?.on === false && !off.meta?.watermark?.rect && pxOff.logoBlue < 0.02 && pxOff.pill < 0.03, JSON.stringify(pxOff));
  // Transparent background (difference matte): the top-left corner is backdrop, so alpha 0; watermark still drawn
  const tr = await photo(page, 'Bench', sel, { bg: 'transparent' });
  const pxTr = tr.f && rect ? await wmPixels(page, tr.f, rect) : null;
  report('Bench: transparent PNG has alpha 0 in the corner, watermark kept', !!pxTr && tr.meta?.bg === 'transparent' && pxTr.alpha0 === 0 && pxTr.logoBlue > 0.4, JSON.stringify(pxTr));
  await record(page, 'Bench', sel, false);
  // 5 s orbit: input locked while recording, camera and controls restored afterwards
  const cam = () => page.evaluate(() => { const d = globalThis.__tbApp.session.bench._debug; return { p: d.camera.position.toArray(), t: d.controls.target.toArray(), en: d.controls.enabled }; });
  const c0 = await cam();
  const before = snap();
  await cap(page, { tab: 'video', seconds: 5, camera: 'orbit' });
  await sleep(2500);
  const cMid = await cam();
  const frame = await page.evaluate(() => { const f = document.querySelector('[data-cap="frame"]'); const b = document.querySelector('[data-cap="recbar"]'); return { rec: f?.dataset.recording === '1', bar: !!b }; });
  report('Bench: recording shows the red frame and the timer bar', frame.rec && frame.bar, JSON.stringify(frame));
  await saveResult(page, 15000);
  const fo = await newFile('.webm', before, 15000);
  await sleep(300);
  const c1 = await cam();
  const vm = await page.evaluate(() => globalThis.__tbCapture?.video);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const r0 = dist(c0.p, c0.t), rMid = dist(cMid.p, cMid.t);
  report('Bench: 5 s orbit video (1920×1080, locked input, camera turns at the same distance, restored after)',
    !!fo && vm?.camera === 'orbit' && vm?.width === 1920 && vm?.seconds > 4.5 && vm?.seconds < 6 && cMid.en === false && dist(cMid.p, c0.p) > r0 * 0.3 && Math.abs(rMid - r0) < r0 * 0.02 && dist(c1.p, c0.p) < 1e-3 && dist(c1.t, c0.t) < 1e-6 && c1.en === c0.en,
    `${fo ? path.basename(fo) : 'no file'} ${vm?.seconds?.toFixed(2)} s mid moved ${dist(cMid.p, c0.p).toFixed(1)} r ${r0.toFixed(1)}→${rMid.toFixed(1)} restored ${dist(c1.p, c0.p).toExponential(1)}`);
  await page.close();
}

// ---- 3. USB keypad product (P2-12) photo
{
  const page = await open('/app?work=usbkey#product');
  const ok = await waitFor(page, () => !!document.querySelector('.prod-stage canvas') && /configured/.test(document.querySelector('#props')?.textContent ?? ''), null, 40000);
  report('USB keypad Product page: virtual PC sees configured', ok);
  await sleep(1000);
  await photo(page, 'Product (USB keypad)', '.prod-stage canvas');
  await page.close();
}

await browser.close();
server.close();
if (errors.length) console.log('[media] page errors:\n  ' + errors.join('\n  '));
console.log(`[media] ${fails ? 'FAIL' : 'PASS'} (${n} checks, ${fails} failed, ${errors.length} page errors)`);
process.exit(fails || errors.length ? 1 : 0);
