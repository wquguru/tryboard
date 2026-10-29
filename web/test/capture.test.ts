// W-01 capture layout: watermark pill / caption sizes per output scale, sides, themes, 1080p frames and cover crop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captionLayout, captionMaxW, coverCrop, estPhotoBytes, estVideoBytes, fitCaption, fitFont, fmtMB, matte, orbitAngle, photoOutScale, recordPixelRatio, videoSize, WATERMARK, WATERMARK_TEXT_W1, watermarkLayout } from '../src/app/capturelayout.ts';

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test('watermark text is the repo path, untranslated', () => {
  assert.equal(WATERMARK, 'wquguru/tryboard');
});

test('watermark pill scales with the output: 1×, 2×, 1.5× (1080p video)', () => {
  for (const s of [1, 2, 1.5]) {
    const L = watermarkLayout(1000, 600, s, 'right', 'light', 100 * s);
    near(L.h, 24 * s);
    near(L.radius, 12 * s);
    near(L.w, 38 * s + 100 * s);
    near(L.logo.w, 16 * s);
    near(L.logo.h, 16 * s);
    near(L.fontPx, 12 * s);
    // padding 4 10 4 6, gap 6
    near(L.logo.x - L.x, 6 * s);
    near(L.logo.y - L.y, 4 * s);
    near(L.textX - (L.logo.x + L.logo.w), 6 * s);
    near(L.x + L.w - (L.textX + 100 * s), 10 * s);
    near(L.textY, L.y + 12 * s);
  }
  // Default text width ≈ 16 mono glyphs at 0.6 em
  near(watermarkLayout(100, 100, 2, 'right', 'light').w, 76 + WATERMARK_TEXT_W1 * 2);
});

test('watermark sits right 16 · bottom 12, or left 12 · bottom 36 above the caption', () => {
  for (const s of [1, 2, 1.5]) {
    const W = 1920, H = 1080;
    const R = watermarkLayout(W, H, s, 'right', 'light', 115 * s);
    near(W - (R.x + R.w), 16 * s);
    near(H - (R.y + R.h), 12 * s);
    const L = watermarkLayout(W, H, s, 'left', 'light', 115 * s);
    near(L.x, 12 * s);
    near(H - (L.y + L.h), 36 * s);
    // Left pill clears the caption line (13 px text whose baseline is 14 from the bottom)
    const cap = captionLayout(W, H, s, 'light');
    assert.ok(L.y + L.h <= cap.y - cap.fontPx, `pill bottom ${L.y + L.h} overlaps caption top ${cap.y - cap.fontPx}`);
  }
});

test('watermark colours: light and dark versions', () => {
  const l = watermarkLayout(100, 100, 1, 'right', 'light').colors;
  assert.deepEqual(l, { bg: 'rgba(255,255,255,0.7)', fg: 'rgba(30,30,30,0.8)', logo: '#0B76C8', dot: '#FFFFFF' });
  const d = watermarkLayout(100, 100, 1, 'right', 'dark').colors;
  assert.deepEqual(d, { bg: 'rgba(23,24,27,0.7)', fg: 'rgba(232,234,237,0.85)', logo: '#3AA8FF', dot: '#17181B' });
});

test('caption: left 16 · bottom 14 · 13 px × scale, theme colour', () => {
  assert.deepEqual(captionLayout(2880, 1600, 2, 'light'), { x: 32, y: 1572, fontPx: 26, color: 'rgba(30,30,30,0.6)' });
  assert.deepEqual(captionLayout(1920, 1080, 1.5, 'dark'), { x: 24, y: 1059, fontPx: 20, color: 'rgba(232,234,237,0.75)' });
  assert.deepEqual(captionLayout(1000, 500, 1, 'light'), { x: 16, y: 486, fontPx: 13, color: 'rgba(30,30,30,0.6)' });
});

test('caption stops short of a bottom-right pill: shrink, then ellipsize', () => {
  // 2× photo 1408 wide, pill at x 1078: caption may span 32 … 1062
  assert.equal(captionMaxW(1408, 2, 1078), 1078 - 16 - 32);
  assert.equal(captionMaxW(1408, 2, null), 1408 - 32 - 32);
  assert.deepEqual(fitFont(26, 900, 1030, 20), { px: 26, clip: false });
  assert.deepEqual(fitFont(26, 1200, 1030, 20), { px: 22, clip: false });
  assert.deepEqual(fitFont(26, 2000, 1030, 20), { px: 20, clip: true });
});

test('photo scale: 1×, 2×, 4K long edge 3840, bounded by maxTextureSize', () => {
  assert.equal(photoOutScale(1440, 800, 1, 16384), 1);
  assert.equal(photoOutScale(1440, 800, 2, 16384), 2);
  near(photoOutScale(1440, 800, '4k', 16384) * 1440, 3840);
  near(photoOutScale(600, 1200, '4k', 16384) * 1200, 3840);
  // Small GPU: 4K and 2× both clamp to the texture limit
  near(photoOutScale(1440, 800, '4k', 2048) * 1440, 2048);
  near(photoOutScale(1440, 800, 2, 2048) * 1440, 2048);
  // 2× never exceeds the 4096 output cap
  near(photoOutScale(2400, 1000, 2, 16384) * 2400, 4096);
});

test('video frames are 1920×1080 / 1080×1920 with ×1.5 overlays', () => {
  assert.deepEqual(videoSize('landscape'), { width: 1920, height: 1080, scale: 1.5 });
  assert.deepEqual(videoSize('portrait'), { width: 1080, height: 1920, scale: 1.5 });
});

test('cover crop: centre crop with the target aspect, no distortion', () => {
  // Wide source into 16:9: crop the sides
  let k = coverCrop(2880, 1200, 1920, 1080);
  near(k.sh, 1200);
  near(k.sw, (1200 * 16) / 9);
  near(k.sx, (2880 - k.sw) / 2);
  near(k.sy, 0);
  // Tall-ish source into 16:9: crop top and bottom
  k = coverCrop(1440, 1000, 1920, 1080);
  near(k.sw, 1440);
  near(k.sh, 810);
  near(k.sx, 0);
  near(k.sy, 95);
  // Landscape source into portrait 9:16: a narrow centre strip
  k = coverCrop(1440, 900, 1080, 1920);
  near(k.sh, 900);
  near(k.sw, (900 * 9) / 16);
  near(k.sx, (1440 - k.sw) / 2);
  // Exact aspect: whole source
  assert.deepEqual(coverCrop(3840, 2160, 1920, 1080), { sx: 0, sy: 0, sw: 3840, sh: 2160 });
  for (const [sw, sh, dw, dh] of [[1440, 820, 1920, 1080], [800, 1300, 1080, 1920], [1000, 1000, 1920, 1080]]) {
    const c = coverCrop(sw, sh, dw, dh);
    near(c.sw / c.sh, dw / dh, 1e-9);
    assert.ok(c.sx >= 0 && c.sy >= 0 && c.sx + c.sw <= sw + 1e-9 && c.sy + c.sh <= sh + 1e-9);
  }
});

test('recording pixel ratio covers the 1080p frame, never drops, capped by texture size', () => {
  // 1200×700 canvas: cover into 1920×1080 needs max(1.6, 1.543) = 1.6
  near(recordPixelRatio(1200, 700, 1920, 1080, 1, 16384), 1.6);
  assert.equal(recordPixelRatio(1200, 700, 1920, 1080, 2, 16384), 2);
  near(recordPixelRatio(1200, 700, 1920, 1080, 1, 1500), 1.25);
  assert.equal(recordPixelRatio(300, 200, 1920, 1080, 1, 16384), 3);
});

test('orbit turns once over the clip and stops at 360°', () => {
  near(orbitAngle(0, 10), 0);
  near(orbitAngle(5, 10), Math.PI);
  near(orbitAngle(10, 10), 2 * Math.PI);
  near(orbitAngle(12, 10), 2 * Math.PI);
});

test('difference matte recovers alpha and colour', () => {
  // Pixels: opaque red, empty background, 50% blue
  const black = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 0, 255, 0, 0, 128, 255]);
  const white = new Uint8ClampedArray([255, 0, 0, 255, 255, 255, 255, 255, 127, 127, 255, 255]);
  const out = new Uint8ClampedArray(12);
  matte(black, white, out);
  assert.deepEqual([...out.slice(0, 4)], [255, 0, 0, 255]);
  assert.equal(out[7], 0);
  assert.ok(Math.abs(out[11] - 128) <= 1);
  assert.ok(out[10] >= 254);
});

test('caption right edge stays 8 px (× scale) left of a bottom-right pill, even when widths are not proportional', () => {
  // W-01 defect: 2× photo 1408 wide; the caption ran under the pill. Widths here grow faster than px (hinting, rounding).
  const s = 2, W = 1408, H = 1088;
  const pill = watermarkLayout(W, H, s, 'right', 'light', 115 * s);
  const cap = captionLayout(W, H, s, 'light');
  const maxW = captionMaxW(W, s, pill.x);
  const text = 'TryBoard · Desk weather station · Bench · Illustrative look, not an official Espressif model';
  const measures = [
    (t: string, px: number) => (t.length * px * 1142) / (text.length * 26),
    (t: string, px: number) => t.length * Math.ceil(px * 0.47) + (26 - px) * 4,
    (t: string, px: number) => t.length * px * 0.9,
  ];
  for (const m of measures) {
    const fit = fitCaption(m, text, cap.fontPx, maxW, Math.round(10 * s));
    assert.ok(fit.px >= 20 && fit.px <= 26, `px ${fit.px}`);
    assert.ok(cap.x + m(fit.text, fit.px) <= pill.x - 8 * s, `right ${cap.x + m(fit.text, fit.px)} > ${pill.x - 8 * s}`);
  }
  // Fits as is: unchanged
  assert.deepEqual(fitCaption((t, px) => t.length * px * 0.3, 'short', 26, maxW, 20), { px: 26, text: 'short' });
});

test('panel size estimates: PNG by pixels, video by seconds', () => {
  assert.equal(fmtMB(estPhotoBytes(2784, 1496)), '2');
  assert.equal(fmtMB(estVideoBytes(10)), '5');
  assert.equal(fmtMB(300_000), '0.3');
});
