// Photo / video (P2-10, W-01). Photo: one supersampled frame (with bloom) on the DESIGN §2 gradient or a difference-matted
// transparent background, captioned and watermarked on a 2D canvas. Video: each frame cover-cropped into a fixed 1080p 2D canvas.
import * as THREE from 'three';
import { t } from '../i18n/index.ts';
import { currentTheme } from '../theme';
import { PAGE_SANS } from '../scene-api';
import { onFrame, PRIO } from '../ui/frame';
import {
  captionLayout,
  captionMaxW,
  fitCaption,
  coverCrop,
  LOGO_AMBER,
  matte,
  orbitAngle,
  photoOutScale,
  recordPixelRatio,
  videoSize,
  WATERMARK,
  WATERMARK_FONT,
  watermarkLayout,
  type Orientation,
  type PhotoRes,
  type Rect,
  type Side,
  type Theme,
} from './capturelayout';

export { WATERMARK } from './capturelayout';
export type { Orientation, PhotoRes, Side } from './capturelayout';

const captionFont = (px: number) => `500 ${px}px ${PAGE_SANS}`;
const wmFont = (px: number) => `500 ${px}px ${WATERMARK_FONT}`;
export const captionText = (caption: string) => t('TryBoard · {caption} · Illustrative look, not an official Espressif model', { caption });

/** Orbit-controls surface recording needs (structural, so this file doesn't import OrbitControls). */
export interface CaptureControls {
  target: THREE.Vector3;
  enabled: boolean;
  update(): unknown;
}

/** What the 3D scene exposes for capture: renderer, scene, render one frame (with post), set pixel ratio (incl. composer). */
export interface Capturable {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  render(): void;
  setPixelRatio(pr: number): void;
  /** Needed for the fixed / orbit video cameras; without them every mode behaves like 'follow'. */
  camera?: THREE.Camera;
  controls?: CaptureControls;
}

/** With an EffectComposer, the composer follows pixel-ratio changes (bloom / outline resolution). */
export function capturableOf(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  composer: { render(): void; setPixelRatio(pr: number): void; setSize(w: number, h: number): void },
  view: { camera?: THREE.Camera; controls?: CaptureControls } = {},
): Capturable {
  return {
    renderer,
    scene,
    render: () => composer.render(),
    setPixelRatio(pr) {
      renderer.setPixelRatio(pr);
      composer.setPixelRatio(pr);
      const s = renderer.getSize(new THREE.Vector2());
      composer.setSize(s.x, s.y);
    },
    camera: view.camera,
    controls: view.controls,
  };
}

/** Default output size as a multiple of the canvas CSS size. */
export const STILL_SCALE = 2;
/** Max render long edge in px (supersampling is bounded by VRAM and maxTextureSize). */
const RENDER_MAX = 4096;

const GRAD = { light: ['#FFFFFF', '#ECEFF3'], dark: ['#2B2E33', '#16171A'] } as const;

function gradientTexture(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = Math.max(2, Math.round((512 * h) / w));
  const g = c.getContext('2d')!;
  const [a, b] = GRAD[currentTheme()];
  // radial-gradient(120% 90% at 50% 40%, a, b)
  const gr = g.createRadialGradient(c.width / 2, c.height * 0.4, 0, c.width / 2, c.height * 0.4, Math.max(c.width * 0.6, c.height * 0.9));
  gr.addColorStop(0, a);
  gr.addColorStop(1, b);
  g.fillStyle = gr;
  g.fillRect(0, 0, c.width, c.height);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export interface WatermarkOpts {
  on?: boolean;
  side?: Side;
}
export interface StillOpts {
  scale?: PhotoRes;
  bg?: 'gradient' | 'transparent';
  /** Off unless given (the share card has its own URL and QR). */
  watermark?: WatermarkOpts;
}

export interface Still {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  /** Actual render resolution (before downsampling). */
  renderW: number;
  renderH: number;
  /** Overlay scale (watermark / caption sizes × this). */
  scale: number;
  /** Where the watermark pill and its logo landed (output px), when drawn. */
  watermark: { on: boolean; side: Side; rect?: Rect; logo?: Rect };
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

const LOGO_DOTS: [number, number][] = [
  [20, 20], [32, 20], [20, 32], [32, 32], [44, 32], [20, 44], [32, 44], [44, 44],
];
let wmTextW1 = 0;
/** Watermark text width at 1×; cached only once JetBrains Mono is in, so a fallback-font width never sticks for the session. */
function wmTextW(g: CanvasRenderingContext2D) {
  if (wmTextW1) return wmTextW1;
  g.save();
  g.font = wmFont(12);
  const w = g.measureText(WATERMARK).width;
  g.restore();
  if (document.fonts?.check(wmFont(12), WATERMARK) !== false) wmTextW1 = w;
  return w;
}

/** Load the caption and watermark fonts before drawing: canvas text never triggers the font slices itself (R-17). */
export async function preloadCaptureFonts(caption: string) {
  await Promise.all([document.fonts?.load(captionFont(13), captionText(caption)), document.fonts?.load(wmFont(12), WATERMARK)]).catch(() => {});
}

/** Watermark pill: logo (same geometry as web/src/ui/logo.tsx) + mono repo path. Returns the layout for tests. */
export function drawWatermark(g: CanvasRenderingContext2D, outW: number, outH: number, scale: number, side: Side, theme: Theme = currentTheme()) {
  g.save();
  const L = watermarkLayout(outW, outH, scale, side, theme, wmTextW(g) * scale);
  g.fillStyle = L.colors.bg;
  roundRect(g, L.x, L.y, L.w, L.h, L.radius);
  g.fill();
  const u = L.logo.w / 64;
  const lx = L.logo.x, ly = L.logo.y;
  g.fillStyle = L.colors.logo;
  roundRect(g, lx + 4 * u, ly + 4 * u, 56 * u, 56 * u, 14 * u);
  g.fill();
  g.fillStyle = L.colors.dot;
  for (const [x, y] of LOGO_DOTS) {
    g.beginPath();
    g.arc(lx + x * u, ly + y * u, 5 * u, 0, Math.PI * 2);
    g.fill();
  }
  g.fillStyle = LOGO_AMBER;
  g.beginPath();
  g.arc(lx + 44 * u, ly + 20 * u, 6 * u, 0, Math.PI * 2);
  g.fill();
  g.font = wmFont(L.fontPx);
  g.fillStyle = L.colors.fg;
  g.textBaseline = 'middle';
  g.fillText(WATERMARK, L.textX, L.textY);
  g.restore();
  return L;
}

/** Caption line; `pillX` = left edge of a bottom-right watermark, which the caption must not run under. */
function drawCaption(g: CanvasRenderingContext2D, outW: number, outH: number, scale: number, caption: string, theme: Theme, pillX: number | null) {
  const L = captionLayout(outW, outH, scale, theme);
  const maxW = captionMaxW(outW, scale, pillX);
  g.save();
  const measure = (s: string, px: number) => ((g.font = captionFont(px)), g.measureText(s).width);
  const fit = fitCaption(measure, captionText(caption), L.fontPx, maxW, Math.round(10 * scale));
  g.font = captionFont(fit.px);
  g.fillStyle = L.color;
  g.textBaseline = 'bottom';
  g.fillText(fit.text, L.x, L.y);
  g.restore();
}

/** Caption + watermark, sharing the pill position so they never overlap. */
function drawOverlays(g: CanvasRenderingContext2D, outW: number, outH: number, scale: number, caption: string, wm: { on: boolean; side: Side }, theme: Theme = currentTheme()) {
  const pill = wm.on ? watermarkLayout(outW, outH, scale, wm.side, theme, wmTextW(g) * scale) : null;
  if (caption) drawCaption(g, outW, outH, scale, caption, theme, pill && wm.side === 'right' ? pill.x : null);
  return wm.on ? drawWatermark(g, outW, outH, scale, wm.side, theme) : null;
}

/** High-res still, synchronous: the WebGL canvas doesn't preserve its buffer, so copy it in the same task. Caption '' = none (share card draws its own). */
export function renderStill(c: Capturable, caption: string, opts: StillOpts = {}): Still {
  const r = c.renderer;
  const css = r.getSize(new THREE.Vector2());
  const pr0 = r.getPixelRatio();
  const long = Math.max(css.x, css.y, 1);
  const res = opts.scale ?? STILL_SCALE;
  const capTex = r.capabilities.maxTextureSize || RENDER_MAX;
  const outScale = photoOutScale(css.x, css.y, res, capTex);
  const maxTex = Math.min(RENDER_MAX, capTex);
  // 4K renders at output size (already near the texture limit); 1× / 2× supersample up to 2× more.
  const renderScale = res === '4k' ? outScale : Math.max(outScale, Math.min(outScale * 2, maxTex / long));
  const width = Math.round(css.x * outScale), height = Math.round(css.y * outScale);
  const transparent = opts.bg === 'transparent';
  const bg0 = c.scene.background;
  const fog0 = c.scene.fog;
  const tex = transparent ? null : gradientTexture(css.x, css.y);
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const g = out.getContext('2d', { willReadFrequently: transparent })!;
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  const shot = (bg: THREE.Scene['background']) => {
    c.scene.background = bg;
    c.render();
    g.clearRect(0, 0, width, height);
    g.drawImage(r.domElement, 0, 0, width, height);
  };
  try {
    c.setPixelRatio(renderScale);
    c.scene.fog = null;
    if (!transparent) shot(tex);
    else {
      // The drawing buffer is opaque (alpha: false), so alpha comes from rendering over black and over white.
      shot(new THREE.Color(0, 0, 0));
      const black = g.getImageData(0, 0, width, height);
      shot(new THREE.Color(1, 1, 1));
      const white = g.getImageData(0, 0, width, height);
      matte(black.data, white.data, black.data);
      g.putImageData(black, 0, 0);
    }
  } finally {
    c.scene.background = bg0;
    c.scene.fog = fog0;
    c.setPixelRatio(pr0);
    c.render();
    tex?.dispose();
  }
  const wmOn = !!opts.watermark?.on;
  const side = opts.watermark?.side ?? 'right';
  const still: Still = { canvas: out, width, height, renderW: Math.round(css.x * renderScale), renderH: Math.round(css.y * renderScale), scale: outScale, watermark: { on: wmOn, side } };
  // Corner caption: project name + "illustrative" (DESIGN §4: the 3D is not an official Espressif model).
  const L = drawOverlays(g, width, height, outScale, caption, { on: wmOn, side });
  if (L) {
    still.watermark.rect = { x: L.x, y: L.y, w: L.w, h: L.h };
    still.watermark.logo = L.logo;
  }
  return still;
}

const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

/** Blob download (a[download] + object URL). */
export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Download a capture result and pass it on (`takePhoto(...).then(saveResult)`). */
export const saveResult = <T extends { blob: Blob; name: string }>(r: T): T => (download(r.blob, r.name), r);

export type CameraMode ='fixed' | 'orbit' | 'follow';

export interface PhotoMeta {
  name: string;
  bytes: number;
  width: number;
  height: number;
  renderW: number;
  renderH: number;
  mime: string;
  scale: PhotoRes;
  bg: 'gradient' | 'transparent';
  watermark: Still['watermark'];
}
export interface PhotoResult extends PhotoMeta {
  blob: Blob;
}
export interface VideoMeta {
  name: string;
  bytes: number;
  width: number;
  height: number;
  seconds: number;
  mime: string;
  audio: boolean;
  /** recordBench only. */
  orientation?: Orientation;
  camera?: CameraMode;
  watermark?: { on: boolean; side: Side };
}
export interface VideoResult extends VideoMeta {
  blob: Blob;
}

/** Last photo / video (no Blob), for automated tests to check name, size, dimensions and options. */
interface LastCapture {
  photo?: PhotoMeta;
  video?: VideoMeta;
}
const last: LastCapture = {};
(globalThis as { __tbCapture?: LastCapture }).__tbCapture = last;

export interface PhotoOpts {
  scale?: PhotoRes;
  bg?: 'gradient' | 'transparent';
  /** Defaults on, bottom right (DESIGN_V2 §12). */
  watermark?: WatermarkOpts;
}

/** Bench / product photo as a PNG Blob; the caller decides whether to download() it. */
export async function takePhoto(c: Capturable, slug: string, caption: string, opts: PhotoOpts = {}): Promise<PhotoResult> {
  await preloadCaptureFonts(caption);
  const watermark = { on: opts.watermark?.on ?? true, side: opts.watermark?.side ?? 'right' };
  const scale = opts.scale ?? STILL_SCALE;
  const bg = opts.bg ?? 'gradient';
  const s = renderStill(c, caption, { scale, bg, watermark });
  const blob = await new Promise<Blob | null>((res) => s.canvas.toBlob(res, 'image/png'));
  if (!blob) throw new Error(t("The browser couldn't create the PNG"));
  const name = `tryboard-${slug}-${stamp()}.png`;
  const meta: PhotoMeta = { name, bytes: blob.size, width: s.width, height: s.height, renderW: s.renderW, renderH: s.renderH, mime: 'image/png', scale, bg, watermark: s.watermark };
  last.photo = meta;
  return { ...meta, blob };
}

export const RECORD_SECONDS = 10;

export interface Recording {
  /** Seconds recorded so far. */
  elapsed(): number;
  stop(): void;
  done: Promise<VideoMeta>;
}

const WEBM = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
const MP4 = ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4;codecs=avc1', 'video/mp4'];
/** First recordable container: webm first for the bench clip, mp4 first for the share card (F-02); '' = browser default. */
export function pickMime(prefer: 'webm' | 'mp4' = 'webm'): string {
  const list = prefer === 'mp4' ? [...MP4, ...WEBM] : [...WEBM, ...MP4];
  return list.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
}
/** File extension of a recorded mime type (Safari records MP4 even when asked for nothing). */
export const videoExt = (mime: string) => (/mp4/i.test(mime) ? 'mp4' : 'webm');

interface Raw {
  blob: Blob;
  mime: string;
  seconds: number;
  audio: boolean;
}
/** MediaRecorder on canvas.captureStream (+ audio tracks), auto-stops after `seconds`; shared by recordCanvas and recordBench. */
function startRecorder(canvas: HTMLCanvasElement, audio: MediaStream | null, seconds: number, opt: { prefer?: 'webm' | 'mp4'; bitrate?: number }) {
  if (typeof MediaRecorder === 'undefined' || !canvas.captureStream) throw new Error(t("This browser can't record video (MediaRecorder)"));
  const stream = canvas.captureStream(30);
  const tracks = audio?.getAudioTracks() ?? [];
  for (const tr of tracks) stream.addTrack(tr);
  const mime = pickMime(opt.prefer);
  const bps = opt.bitrate ?? 8_000_000;
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: bps } : { videoBitsPerSecond: bps });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const t0 = performance.now();
  const done = new Promise<Raw>((resolve, reject) => {
    rec.onerror = (e) => reject(new Error(String((e as unknown as { error?: unknown }).error ?? t('Recording failed'))));
    rec.onstop = () => {
      // Stop video tracks only; the audio track belongs to Web Audio and the speaker still needs it.
      for (const tr of stream.getVideoTracks()) tr.stop();
      const type = rec.mimeType || chunks[0]?.type || mime || 'video/webm';
      resolve({ blob: new Blob(chunks, { type }), mime: type, seconds: (performance.now() - t0) / 1000, audio: tracks.length > 0 });
    };
  });
  rec.start(500);
  const timer = setTimeout(() => rec.state !== 'inactive' && rec.stop(), seconds * 1000);
  return {
    elapsed: () => (performance.now() - t0) / 1000,
    stop() {
      clearTimeout(timer);
      if (rec.state !== 'inactive') rec.stop();
    },
    done,
  };
}

/** Record the canvas for `seconds`; audio is the Web Audio output stream when sound is on. Name and type follow rec.mimeType. */
export function recordCanvas(canvas: HTMLCanvasElement, slug: string, audio: MediaStream | null, seconds = RECORD_SECONDS, opt: { prefer?: 'webm' | 'mp4'; bitrate?: number; onBlob?: (b: Blob) => void } = {}): Recording {
  const width = canvas.width, height = canvas.height;
  const r = startRecorder(canvas, audio, seconds, opt);
  const done = r.done.then((v) => {
    const name = `tryboard-${slug}-${stamp()}.${videoExt(v.mime)}`;
    last.video = { name, bytes: v.blob.size, width, height, seconds: v.seconds, mime: v.mime, audio: v.audio };
    // onBlob: the caller offers the download itself (share card dialog)
    if (opt.onBlob) opt.onBlob(v.blob);
    else download(v.blob, name);
    return last.video;
  });
  return { elapsed: r.elapsed, stop: r.stop, done };
}

export interface BenchRecordOpts {
  slug: string;
  /** Project caption for the "illustrative look" line. */
  caption: string;
  audio?: MediaStream | null;
  /** 5 / 10 / 20 in the UI. */
  seconds?: number;
  orientation?: Orientation;
  camera?: CameraMode;
  watermark?: WatermarkOpts;
}
export interface BenchRecording {
  elapsed(): number;
  /** Planned clip length. */
  seconds: number;
  stop(): void;
  done: Promise<VideoResult>;
}

/** Bench video (W-01): every frame cover-cropped into a fixed 1080p 2D canvas with caption + watermark; returns the Blob, never downloads. */
export function recordBench(c: Capturable, o: BenchRecordOpts): BenchRecording {
  const { width, height, scale } = videoSize(o.orientation ?? 'landscape');
  const seconds = o.seconds ?? RECORD_SECONDS;
  const mode: CameraMode = o.camera ?? 'follow';
  const watermark = { on: o.watermark?.on ?? true, side: o.watermark?.side ?? ('right' as Side) };
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const g = out.getContext('2d')!;
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  const r = c.renderer;
  const theme = currentTheme();
  const cam = c.camera, ctl = c.controls;
  const saved = cam && ctl ? { pos: cam.position.clone(), target: ctl.target.clone(), enabled: ctl.enabled } : null;
  const pr0 = r.getPixelRatio();
  const css = r.getSize(new THREE.Vector2());
  const pr = recordPixelRatio(css.x, css.y, width, height, pr0, r.capabilities.maxTextureSize);
  let lastFrame = -1;
  const composite = () => {
    // The stage loop normally rendered in this rAF task already; render here only if it was skipped (off screen, warming).
    if (r.info.render.frame === lastFrame) c.render();
    lastFrame = r.info.render.frame;
    const src = r.domElement;
    const k = coverCrop(src.width, src.height, width, height);
    g.drawImage(src, k.sx, k.sy, k.sw, k.sh, 0, 0, width, height);
    drawOverlays(g, width, height, scale, o.caption, watermark, theme);
  };
  const offs: (() => void)[] = [];
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    for (const f of offs) f();
    if (saved && cam && ctl) {
      cam.position.copy(saved.pos);
      ctl.target.copy(saved.target);
      ctl.enabled = saved.enabled;
      ctl.update();
    }
    if (r.getPixelRatio() !== pr0) c.setPixelRatio(pr0);
  };
  let rec: ReturnType<typeof startRecorder>;
  try {
    if (pr !== pr0) c.setPixelRatio(pr);
    if (saved && ctl && mode !== 'follow') ctl.enabled = false;
    composite();
    rec = startRecorder(out, o.audio ?? null, seconds, {});
  } catch (e) {
    restore();
    throw e;
  }
  if (saved && cam && ctl && mode === 'orbit') {
    // Keep polar angle and distance, turn the azimuth once over the clip; runs before the stage's render.
    const sph = new THREE.Spherical().setFromVector3(saved.pos.clone().sub(saved.target));
    const theta0 = sph.theta;
    const v = new THREE.Vector3();
    offs.push(
      onFrame(() => {
        sph.theta = theta0 + orbitAngle(rec.elapsed(), seconds);
        cam.position.copy(ctl.target).add(v.setFromSpherical(sph));
        cam.lookAt(ctl.target);
      }, { priority: PRIO.sim }),
    );
  }
  // Same rAF task, right after the WebGL render: the drawing buffer is not preserved past it.
  offs.push(onFrame(composite, { priority: PRIO.render + 0.5 }));
  const done = rec.done
    .then((v) => {
      const name = `tryboard-${o.slug}-${stamp()}.${videoExt(v.mime)}`;
      const meta: VideoMeta = { name, bytes: v.blob.size, width, height, seconds: v.seconds, mime: v.mime, audio: v.audio, orientation: o.orientation ?? 'landscape', camera: mode, watermark };
      last.video = meta;
      return { ...meta, blob: v.blob };
    })
    .finally(restore);
  return {
    elapsed: rec.elapsed,
    stop() {
      rec.stop();
      restore();
    },
    seconds,
    done,
  };
}

/** Test-only overrides (`globalThis.__tbCaptureOpts`): the product step still reads them; the bench panel (W-02) is driven through its UI. */
export function captureTestOpts(): { photo?: PhotoOpts; video?: Partial<BenchRecordOpts> } {
  return (globalThis as { __tbCaptureOpts?: { photo?: PhotoOpts; video?: Partial<BenchRecordOpts> } }).__tbCaptureOpts ?? {};
}
