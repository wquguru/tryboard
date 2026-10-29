// Pure layout for exported photos / videos (W-01, DESIGN_V2 §12): watermark pill, caption line, output sizes and cover crop.
// No imports so node --test can load it; capture.ts measures text and draws.

/** Watermark text: brand and repo path, never translated (DECISIONS 2026-10-28 W). */
export const WATERMARK = 'wquguru/tryboard';
export const WATERMARK_FONT = `'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, monospace`;

export type Side = 'left' | 'right';
export type Theme = 'light' | 'dark';
export type Orientation = 'landscape' | 'portrait';
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Text width at 1× (12 px mono, ~0.6 em advance); callers pass the measured width instead. */
export const WATERMARK_TEXT_W1 = WATERMARK.length * 12 * 0.6;

const WM_COLORS = {
  light: { bg: 'rgba(255,255,255,0.7)', fg: 'rgba(30,30,30,0.8)', logo: '#0B76C8', dot: '#FFFFFF' },
  dark: { bg: 'rgba(23,24,27,0.7)', fg: 'rgba(232,234,237,0.85)', logo: '#3AA8FF', dot: '#17181B' },
} as const;
export const LOGO_AMBER = '#FFB020';

export interface WatermarkLayout extends Rect {
  radius: number;
  /** Logo square (64-unit viewBox of web/src/ui/logo.tsx scaled to `logo.w`). */
  logo: Rect;
  /** Text start x and vertical centre (textBaseline middle). */
  textX: number;
  textY: number;
  fontPx: number;
  colors: (typeof WM_COLORS)[Theme];
}

/** Pill: height 24, radius 12, padding 4 10 4 6, logo 16, gap 6, mono 12; right 16 · bottom 12, or left 12 · bottom 36 above the caption. All × scale. */
export function watermarkLayout(outW: number, outH: number, scale: number, side: Side, theme: Theme, textW = WATERMARK_TEXT_W1 * scale): WatermarkLayout {
  const s = scale;
  const h = 24 * s;
  const w = (6 + 16 + 6 + 10) * s + textW;
  const x = side === 'right' ? outW - 16 * s - w : 12 * s;
  const y = side === 'right' ? outH - 12 * s - h : outH - 36 * s - h;
  return {
    x,
    y,
    w,
    h,
    radius: 12 * s,
    logo: { x: x + 6 * s, y: y + 4 * s, w: 16 * s, h: 16 * s },
    textX: x + (6 + 16 + 6) * s,
    textY: y + h / 2,
    fontPx: 12 * s,
    colors: WM_COLORS[theme],
  };
}

export interface CaptionLayout {
  x: number;
  /** Baseline y (textBaseline bottom). */
  y: number;
  fontPx: number;
  color: string;
}

/** Bottom-left caption ("illustrative look"), kept whether or not the watermark is on: left 16 · bottom 14, 13 px. */
export function captionLayout(_outW: number, outH: number, scale: number, theme: Theme): CaptionLayout {
  return {
    x: Math.round(16 * scale),
    y: outH - Math.round(14 * scale),
    fontPx: Math.round(13 * scale),
    color: theme === 'dark' ? 'rgba(232,234,237,0.75)' : 'rgba(30,30,30,0.6)',
  };
}

/** Right edge the caption may reach: 8 px (× scale) short of a bottom-right pill, else the right margin. */
export function captionMaxW(outW: number, scale: number, pillX: number | null): number {
  const x = Math.round(16 * scale);
  return (pillX === null ? outW - 16 * scale : pillX - 8 * scale) - x;
}

/** Font size that fits `textW` (measured at `fontPx`) into `maxW`, never below `minPx`; `clip` = still too long, ellipsize. */
export function fitFont(fontPx: number, textW: number, maxW: number, minPx: number): { px: number; clip: boolean } {
  if (textW <= maxW) return { px: fontPx, clip: false };
  const px = Math.max(minPx, Math.floor((fontPx * maxW) / textW));
  return { px, clip: (textW * px) / fontPx > maxW };
}

/** Caption size and text that really fit: fitFont's guess, then re-measured, since glyph widths don't scale exactly with px. */
export function fitCaption(measure: (text: string, px: number) => number, text: string, fontPx: number, maxW: number, minPx: number): { px: number; text: string } {
  let px = fitFont(fontPx, measure(text, fontPx), maxW, minPx).px;
  while (px > minPx && measure(text, px) > maxW) px--;
  if (measure(text, px) <= maxW) return { px, text };
  let s = text;
  while (s.length > 1 && measure(s + '…', px) > maxW) s = s.slice(0, -1);
  return { px, text: s.trimEnd() + '…' };
}

export type PhotoRes = 1 | 2 | '4k';
/** Longest edge for the 4K option. */
export const UHD_LONG = 3840;
/** Max output long edge for 1× / 2×. */
export const OUT_MAX = 4096;

/** Output scale relative to the canvas CSS size; 4K = long edge 3840, every option bounded by maxTextureSize. */
export function photoOutScale(cssW: number, cssH: number, res: PhotoRes, maxTex: number): number {
  const long = Math.max(cssW, cssH, 1);
  const cap = Math.min(OUT_MAX, maxTex || OUT_MAX) / long;
  if (res === '4k') return Math.min(UHD_LONG, maxTex || UHD_LONG) / long;
  return Math.min(res, cap);
}

/** Fixed video frame: 1080p either way; overlays use ×1.5 (DESIGN_V2 §12). */
export function videoSize(o: Orientation): { width: number; height: number; scale: number } {
  return o === 'portrait' ? { width: 1080, height: 1920, scale: 1.5 } : { width: 1920, height: 1080, scale: 1.5 };
}

/** Centre crop of the source that fills dst without distortion (CSS object-fit: cover). */
export function coverCrop(srcW: number, srcH: number, dstW: number, dstH: number): { sx: number; sy: number; sw: number; sh: number } {
  if (srcW <= 0 || srcH <= 0) return { sx: 0, sy: 0, sw: 0, sh: 0 };
  if (srcW / srcH > dstW / dstH) {
    const sw = (srcH * dstW) / dstH;
    return { sx: (srcW - sw) / 2, sy: 0, sw, sh: srcH };
  }
  const sh = (srcW * dstH) / dstW;
  return { sx: 0, sy: (srcH - sh) / 2, sw: srcW, sh };
}

/** Pixel ratio that makes the cover crop at least the output size, never below the current one, bounded by maxTex. */
export function recordPixelRatio(cssW: number, cssH: number, dstW: number, dstH: number, pr0: number, maxTex: number, cap = 3): number {
  if (cssW <= 0 || cssH <= 0) return pr0;
  const need = Math.max(dstW / cssW, dstH / cssH);
  const limit = Math.min(cap, (maxTex || 4096) / Math.max(cssW, cssH));
  return Math.max(pr0, Math.min(need, limit));
}

/** Rough file sizes for the panel's output line: PNG ≈ 0.6 B/px (measured 0.5–0.9), recorder ≈ 0.5 MB/s at 1080p. */
export const estPhotoBytes = (w: number, h: number) => w * h * 0.6;
export const estVideoBytes = (seconds: number) => seconds * 500_000;
/** "3", "0.4": whole MB above 1, one decimal below. */
export const fmtMB = (bytes: number) => {
  const mb = bytes / 1e6;
  return mb >= 1 ? String(Math.round(mb)) : String(Math.max(0.1, Math.round(mb * 10) / 10));
};

/** Orbit: azimuth offset after `elapsed` of a `seconds`-long clip (one full turn, clamped). */
export const orbitAngle = (elapsed: number, seconds: number) => 2 * Math.PI * Math.min(1, Math.max(0, elapsed / Math.max(seconds, 1e-3)));

/** Difference matte: the same frame over black and over white gives alpha = 1 − (white − black), colour = black / alpha. */
export function matte(black: Uint8ClampedArray, white: Uint8ClampedArray, out: Uint8ClampedArray) {
  for (let i = 0; i < out.length; i += 4) {
    const d = (white[i] - black[i] + white[i + 1] - black[i + 1] + white[i + 2] - black[i + 2]) / 3;
    const a = Math.min(255, Math.max(0, 255 - d));
    const k = a > 0 ? 255 / a : 0;
    out[i] = black[i] * k;
    out[i + 1] = black[i + 1] * k;
    out[i + 2] = black[i + 2] * k;
    out[i + 3] = a;
  }
}
