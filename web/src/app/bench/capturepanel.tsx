// Capture UI (W-02, DESIGN_V2 §12): "Capture C" popover, capture-area frame with a DOM preview of caption and watermark,
// recording bar and the "shot ready" dialog; phones get a bottom sheet and a full-page result (W-03). Bench and product pass a CaptureHost.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { t } from "../../i18n";
import { cn } from "../../ui/cn";
import { Logo } from "../../ui/logo";
import { currentTheme } from "../../theme";
import { overlay, bc } from "../chrome";
import { commit, useStore } from "../react";
import { createStore } from "../store";
import {
  captionText,
  download,
  pickMime,
  preloadCaptureFonts,
  recordBench,
  takePhoto,
  videoExt,
  type BenchRecording,
  type CameraMode,
  type Capturable,
  type Orientation,
  type PhotoRes,
  type Side,
} from "../capture";
import {
  captionLayout,
  coverCrop,
  estPhotoBytes,
  estVideoBytes,
  fmtMB,
  photoOutScale,
  videoSize,
  WATERMARK,
  WATERMARK_TEXT_W1,
  watermarkLayout,
} from "../capturelayout";

/** What a page hands the capture UI. */
export interface CaptureHost {
  capturable(): Capturable;
  /** File name part, e.g. "weather-bench". */
  slug: string;
  /** Project caption for the "illustrative look" line. */
  caption: string;
  /** Panel title; defaults to "Capture the bench". */
  title?: string;
  /** has = the work makes sound (buzzer / speaker), on = unmuted. */
  sound(): { has: boolean; on: boolean };
  audio(): MediaStream | null;
  /** Toolbar button the popover sits above and focus returns to. */
  anchor(): HTMLElement | null;
  /** Shortcuts act only while this is true (the host's step is on screen). */
  active(): boolean;
  shareCard?(): void;
  toast?(s: string): void;
  /** Open / recording state changed (toolbar label and pressed state). */
  onChange?(): void;
  /** A recording started / a shot is ready (the product step logs both on its timeline). */
  onRecord?(withSound: boolean): void;
  onShot?(it: CaptureItem): void;
}

export type CaptureTab = "photo" | "video";
export interface CapturePrefs {
  tab: CaptureTab;
  res: PhotoRes;
  bg: "gradient" | "transparent";
  seconds: 5 | 10 | 20;
  camera: CameraMode;
  sound: boolean;
  wm: boolean;
  side: Side;
  /** Video frame; unset = portrait on phones, landscape on desktop (effOrient). */
  orientation?: Orientation;
}
export interface CaptureItem {
  id: number;
  kind: CaptureTab;
  blob: Blob;
  name: string;
  width: number;
  height: number;
  bytes: number;
  mime: string;
  seconds?: number;
  audio?: boolean;
  wm: boolean;
  prefs: CapturePrefs;
}

const DEFAULTS: CapturePrefs = { tab: "photo", res: 2, bg: "gradient", seconds: 10, camera: "orbit", sound: true, wm: true, side: "right" };
const PREFS_KEY = "tryboard-capture";
function loadPrefs(): CapturePrefs {
  try {
    const v = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null");
    if (v && typeof v === "object") {
      const p = { ...DEFAULTS, ...v } as CapturePrefs;
      // Drop values an older build may have stored.
      if (![1, 2, "4k"].includes(p.res)) p.res = DEFAULTS.res;
      if (![5, 10, 20].includes(p.seconds)) p.seconds = DEFAULTS.seconds;
      if (!["fixed", "orbit", "follow"].includes(p.camera)) p.camera = DEFAULTS.camera;
      if (p.orientation !== undefined && !["landscape", "portrait"].includes(p.orientation)) delete p.orientation;
      return p;
    }
  } catch {
    /* Private mode: defaults. */
  }
  return { ...DEFAULTS };
}

type St = {
  host: CaptureHost | null;
  open: boolean;
  busy: boolean;
  rec: BenchRecording | null;
  recPrefs: CapturePrefs | null;
  /** Item shown in the result dialog; null = closed. */
  result: number | null;
  /** This session's shots, newest first (at most 3, the blobs stay in memory only). */
  items: CaptureItem[];
  prefs: CapturePrefs;
};
const st = createStore<St>({ host: null, open: false, busy: false, rec: null, recPrefs: null, result: null, items: [], prefs: loadPrefs() });const set = (p: Partial<St>) => {
  commit(() => st.set(p));
  st.get().host?.onChange?.();
};
let nextId = 1;

// Same breakpoint as mobile.tsx (md); kept local so the bench modules don't import the phone shell.
const PHONE_MQ = "(max-width: 767px)";
const phoneNow = () => typeof matchMedia === "function" && matchMedia(PHONE_MQ).matches;
const subPhone = (cb: () => void) => {
  if (typeof matchMedia !== "function") return () => {};
  const m = matchMedia(PHONE_MQ);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};
const usePhoneQ = () => useSyncExternalStore(subPhone, phoneNow, () => false);
/** Video orientation in use: the explicit choice, else 9:16 on phones (short-video apps) and 16:9 on desktop. */
export const effOrient = (p: CapturePrefs): Orientation => p.orientation ?? (phoneNow() ? "portrait" : "landscape");

export function setCapturePrefs(p: Partial<CapturePrefs>) {
  const prefs = { ...st.get().prefs, ...p };
  set({ prefs });
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* Private mode: this tab only. */
  }
}

/** Popover open / recording / dialog open, for toolbar state. */
export const captureState = () => {
  const s = st.get();
  return { open: s.open, rec: s.rec, result: s.result !== null };
};

function mount(h: CaptureHost) {
  installKeys();
  if (!bc.get().overlays.capture) overlay("capture", <CaptureLayer />);
  if (st.get().host !== h) set({ host: h });
}

/** Open the popover above the host's button. */
export function openCapture(h: CaptureHost) {
  mount(h);
  void preloadCaptureFonts(h.caption);
  set({ open: true, result: null });
}
export function closeCapture(focus = true) {
  if (!st.get().open) return;
  set({ open: false });
  if (focus) st.get().host?.anchor()?.focus();
}
/** Toolbar button: stop a recording, else open / close the popover. */
export function toggleCapture(h: CaptureHost) {
  const s = st.get();
  if (s.rec) return stopCaptureRecording();
  if (s.open) return closeCapture();
  openCapture(h);
}
export function stopCaptureRecording() {
  st.get().rec?.stop();
}
export function closeCaptureResult() {
  if (st.get().result === null) return;
  set({ result: null });
  st.get().host?.anchor()?.focus();
}
/** The host's step is going away: stop its recording, close the popover / sheet and the result, detach it. */
export function leaveCapture(h: CaptureHost) {
  const s = st.get();
  if (s.host !== h) return;
  s.rec?.stop();
  if (s.open || s.rec || s.result !== null) set({ open: false, result: null, rec: null, recPrefs: null, busy: false });
  commit(() => st.set({ host: null }));
}

function addItem(it: Omit<CaptureItem, "id">): CaptureItem {
  const item = { ...it, id: nextId++ };
  set({ items: [item, ...st.get().items].slice(0, 3), result: item.id });
  return item;
}

/** Photo with the given options, then the result dialog. */
export async function capturePhoto(prefs: CapturePrefs = st.get().prefs) {
  const h = st.get().host;
  if (!h || st.get().busy || st.get().rec) return;
  set({ busy: true });
  try {
    const r = await takePhoto(h.capturable(), h.slug, h.caption, { scale: prefs.res, bg: prefs.bg, watermark: { on: prefs.wm, side: prefs.side } });
    if (st.get().host !== h) return;
    set({ open: false });
    // Not inline in onShot?.(): an optional call skips its arguments when the host has no onShot
    const it = addItem({ kind: "photo", blob: r.blob, name: r.name, width: r.width, height: r.height, bytes: r.bytes, mime: r.mime, wm: r.watermark.on, prefs: { ...prefs, tab: "photo" } });
    h.onShot?.(it);
  } catch (e) {
    h.toast?.(t("Photo failed: {err}", { err: String(e) }));
  } finally {
    set({ busy: false });
  }
}

/** Recording with the given options; the dialog opens when it ends (time up, Stop or Esc). */
export async function captureVideo(prefs: CapturePrefs = st.get().prefs) {
  const h = st.get().host;
  if (!h || st.get().busy || st.get().rec) return;
  set({ busy: true });
  await preloadCaptureFonts(h.caption);
  try {
    const snd = h.sound();
    const orientation = effOrient(prefs);
    const audio = prefs.sound && snd.has ? h.audio() : null;
    const r = recordBench(h.capturable(), {
      slug: h.slug,
      caption: h.caption,
      audio,
      seconds: prefs.seconds,
      orientation,
      camera: prefs.camera,
      watermark: { on: prefs.wm, side: prefs.side },
    });
    const vp: CapturePrefs = { ...prefs, tab: "video", orientation };
    set({ rec: r, recPrefs: vp, open: false, result: null, busy: false });
    h.onRecord?.(!!audio);
    void r.done
      .then((v) => {
        // Stopped because the step went away (leaveCapture): no dialog under the next step's host
        if (st.get().host !== h) return;
        const it = addItem({ kind: "video", blob: v.blob, name: v.name, width: v.width, height: v.height, bytes: v.bytes, mime: v.mime, seconds: v.seconds, audio: v.audio, wm: !!v.watermark?.on, prefs: vp });
        h.onShot?.(it);
      })
      .catch((e) => h.toast?.(t("Recording failed: {err}", { err: String(e) })))
      .finally(() => st.get().rec === r && set({ rec: null, recPrefs: null }));
  } catch (e) {
    set({ busy: false });
    h.toast?.(t("Recording failed: {err}", { err: String(e) }));
  }
}

let keysOn = false;
/** Capture-phase keys so P / R / Esc reach the popover before the bench shortcuts (R is also the ruler). */
function installKeys() {
  if (keysOn) return;
  keysOn = true;
  window.addEventListener(
    "keydown",
    (e) => {
      const s = st.get();
      const h = s.host;
      if (!h || e.metaKey || e.ctrlKey || e.altKey || !(s.open || s.rec || s.result !== null) || !h.active()) return;
      if ((e.target as HTMLElement).closest?.("input:not([type=checkbox]),textarea,select,[contenteditable]")) return;
      const k = e.key.toLowerCase();
      let hit = true;
      if (k === "escape") {
        if (s.rec) stopCaptureRecording();
        else if (s.result !== null) closeCaptureResult();
        else closeCapture();
      } else if (s.result !== null) {
        // Modal dialog: bench letter shortcuts must not act behind it; Enter / Space / Tab stay with the buttons.
        hit = /^[a-z?]$/.test(k);
        if (hit) return e.stopImmediatePropagation();
      } else if (e.repeat && (k === "p" || k === "r")) {
        // Auto-repeat of a held P / R must not queue another shot
      } else if (s.open && k === "p") {
        setCapturePrefs({ tab: "photo" });
        void capturePhoto();
      } else if (s.open && k === "r") {
        setCapturePrefs({ tab: "video" });
        void captureVideo();
      } else hit = false;
      if (hit) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    true,
  );
}

// ------------------------------------------------------------ layer
function CaptureLayer() {
  const s = useStore(st);
  const h = s.host;
  const phone = usePhoneQ();
  // The bottom toolbar would cover the caption / watermark preview: fade it while the popover is up
  useEffect(() => {
    document.body.toggleAttribute("data-cap-open", !!h && s.open && !phone);
    return () => document.body.removeAttribute("data-cap-open");
  }, [h, s.open, phone]);
  if (!h) return null;
  const framePrefs = s.rec ? s.recPrefs : s.open ? s.prefs : null;
  return createPortal(
    <>
      {framePrefs && <CaptureFrame host={h} prefs={framePrefs} recording={!!s.rec} />}
      {s.rec && s.recPrefs && <RecordingBar host={h} rec={s.rec} prefs={s.recPrefs} />}
      {s.open && (phone ? <CaptureSheet host={h} prefs={s.prefs} busy={s.busy} /> : <CapturePopover host={h} prefs={s.prefs} busy={s.busy} />)}
      {s.result !== null &&
        (phone ? <MobileResult host={h} items={s.items} sel={s.result} /> : <ResultDialog host={h} items={s.items} sel={s.result} busy={s.busy} />)}
    </>,
    document.body,
  );
}

const chip = (on: boolean) =>
  cn(
    "h-7 cursor-pointer rounded-md border px-2.5 text-xs",
    on ? "border-accent bg-accent-bg font-medium text-accent-ink" : "border-line bg-surface text-fg hover:bg-field",
  );
const seg = (on: boolean) =>
  cn("h-8 cursor-pointer rounded-lg border-0 text-[13px]", on ? "bg-surface font-medium text-fg shadow-[0_1px_3px_#0000001A]" : "bg-transparent text-muted");
const label = "text-xs text-muted";

const camName = (m: CameraMode) => (m === "fixed" ? t("Fixed") : m === "orbit" ? t("Orbit once") : t("Follow me"));
const videoFmt = () => (videoExt(pickMime()) === "mp4" ? "MP4" : "WebM");
const orientName = (o: Orientation) => (o === "portrait" ? t("Portrait 9:16") : t("Landscape 16:9"));
const videoOut = (p: CapturePrefs) => {
  const v = videoSize(effOrient(p));
  return t("Output {w} × {h} · {fmt} · about {mb} MB", { w: v.width, h: v.height, fmt: videoFmt(), mb: fmtMB(estVideoBytes(p.seconds)) });
};

/** Canvas CSS rect and max texture size, kept current while the frame is up (panels open / close, window resizes). */
function useCanvasRect(h: CaptureHost) {
  const [r, setR] = useState<{ x: number; y: number; w: number; h: number; maxTex: number } | null>(null);
  useEffect(() => {
    const cap = h.capturable();
    const el = cap.renderer.domElement;
    const maxTex = cap.renderer.capabilities.maxTextureSize;
    const upd = () => {
      const b = el.getBoundingClientRect();
      setR((p) => (p && p.x === b.x && p.y === b.y && p.w === b.width && p.h === b.height ? p : { x: b.x, y: b.y, w: b.width, h: b.height, maxTex }));
    };
    upd();
    const ro = new ResizeObserver(upd);
    ro.observe(el);
    const iv = setInterval(upd, 400);
    return () => {
      ro.disconnect();
      clearInterval(iv);
    };
  }, [h]);
  return r;
}

/** Frame geometry in CSS px plus the export size and the overlay scale relative to CSS px. */
function frameOf(r: { x: number; y: number; w: number; h: number; maxTex: number }, p: CapturePrefs) {
  if (p.tab === "photo") {
    const k = photoOutScale(r.w, r.h, p.res, r.maxTex);
    return { x: r.x, y: r.y, w: r.w, h: r.h, outW: Math.round(r.w * k), outH: Math.round(r.h * k), k: 1 };
  }
  const v = videoSize(effOrient(p));
  const c = coverCrop(r.w, r.h, v.width, v.height);
  return { x: r.x + c.sx, y: r.y + c.sy, w: c.sw, h: c.sh, outW: v.width, outH: v.height, k: (c.sw / v.width) * v.scale };
}
const ratioOf = (o: Orientation) => (o === "portrait" ? "9:16" : "16:9");

/** DOM stand-in for what the export draws (capture.ts drawOverlays), at the frame's scale; never part of the file. */
function OverlayPreview({ host, prefs, w, h, k }: { host: CaptureHost; prefs: CapturePrefs; w: number; h: number; k: number }) {
  const theme = currentTheme();
  const pill = watermarkLayout(w, h, k, prefs.side, theme, WATERMARK_TEXT_W1 * k);
  const cap = captionLayout(w, h, k, theme);
  const right = prefs.wm && prefs.side === "right" ? pill.x - 8 * k : w - 16 * k;
  const pillStyle: CSSProperties = {
    left: pill.x,
    top: pill.y,
    height: pill.h,
    borderRadius: pill.radius,
    padding: `${4 * k}px ${10 * k}px ${4 * k}px ${6 * k}px`,
    gap: 6 * k,
    background: pill.colors.bg,
    color: pill.colors.fg,
    fontSize: pill.fontPx,
  };
  return (
    <>
      <span
        data-cap="preview-caption"
        className="absolute overflow-hidden font-medium leading-none text-ellipsis whitespace-nowrap"
        style={{ left: cap.x, bottom: h - cap.y, maxWidth: Math.max(0, right - cap.x), fontSize: cap.fontPx, color: cap.color }}
      >
        {captionText(host.caption)}
      </span>
      {prefs.wm && (
        <span data-cap="preview-watermark" className="absolute flex items-center font-mono leading-none font-medium whitespace-nowrap" style={pillStyle}>
          <Logo size={16 * k} />
          {WATERMARK}
        </span>
      )}
    </>
  );
}

function CaptureFrame({ host, prefs, recording }: { host: CaptureHost; prefs: CapturePrefs; recording: boolean }) {
  const r = useCanvasRect(host);
  if (!r || r.w < 2) return null;
  const f = frameOf(r, prefs);
  const text =
    prefs.tab === "photo"
      ? t("Capture area · {w} × {h}", { w: f.outW, h: f.outH })
      : t("Capture area · {ratio} · {w} × {h}", { ratio: ratioOf(effOrient(prefs)), w: f.outW, h: f.outH });
  return (
    <div
      data-cap="frame"
      data-recording={recording ? "1" : undefined}
      aria-hidden="true"
      className={cn("pointer-events-none fixed z-[3] overflow-hidden max-md:z-[45]", recording ? "rounded-[2px]" : "rounded-[4px] border border-dashed border-[#0D99FF99]")}
      style={{
        left: f.x,
        top: f.y,
        width: f.w,
        height: f.h,
        // Recording: dim everything outside the frame, red outline (Recording.dc.html)
        ...(recording ? { outline: "2px solid #F24822", boxShadow: "0 0 0 200vmax #1E1E1E14" } : {}),
      }}
    >
      {!recording && (
        // Top centre: top-left holds the room chip and hints, top-right the view buttons (W-02 overlap)
        <span data-cap="frame-label" className="absolute top-2 left-1/2 max-w-[calc(100%-16px)] -translate-x-1/2 truncate rounded-[4px] bg-accent-bg/90 px-2 py-0.5 font-mono text-xs text-accent-ink">
          {text}
        </span>
      )}
      <OverlayPreview host={host} prefs={prefs} w={f.w} h={f.h} k={f.k} />
    </div>
  );
}

const mmss = (s: number) => {
  const v = Math.max(0, Math.floor(s));
  return `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}`;
};

function RecordingBar({ host, rec, prefs }: { host: CaptureHost; rec: BenchRecording; prefs: CapturePrefs }) {
  const r = useCanvasRect(host);
  const [el, setEl] = useState(0);
  useEffect(() => {
    const iv = setInterval(() => setEl(Math.min(rec.seconds, rec.elapsed())), 200);
    return () => clearInterval(iv);
  }, [rec]);
  const f = r ? frameOf(r, prefs) : null;
  const cx = f ? f.x + f.w / 2 : innerWidth / 2;
  return (
    <div
      data-cap="recbar"
      role="status"
      className="fixed z-[47] flex max-w-[calc(100vw-16px)] -translate-x-1/2 items-center gap-3 rounded-[22px] bg-[#1E1E1E] py-1 pr-1 pl-3.5 text-[13px] text-white shadow-[0_6px_20px_#00000033] dark:border dark:border-white/15"
      style={{ left: cx, top: (r?.y ?? 52) + 12 }}
    >
      <span className="size-2.5 flex-none rounded-full bg-[#F24822] shadow-[0_0_0_4px_#F2482240]" />
      <span className="min-w-0 truncate font-medium whitespace-nowrap">{t("Recording · {camera}", { camera: camName(prefs.camera) })}</span>
      <span className="flex-none font-mono whitespace-nowrap" data-cap="rec-time">
        {mmss(el)} / {mmss(rec.seconds)}
      </span>
      <span className="h-1 w-[120px] overflow-hidden rounded-sm bg-white/20 max-md:hidden">
        <span className="block h-1 bg-[#F24822]" style={{ width: `${Math.min(100, (el / rec.seconds) * 100)}%` }} />
      </span>
      <button
        type="button"
        data-cap="stop"
        onClick={stopCaptureRecording}
        className="flex h-8 flex-none cursor-pointer items-center gap-1.5 rounded-2xl border-0 bg-white px-3.5 text-[13px] font-medium whitespace-nowrap text-[#1E1E1E] max-md:h-11"
      >
        <span className="size-2.5 rounded-[2px] bg-[#C4361A]" />
        {t("Stop")} <span className="font-mono text-[11px] text-[#5E5E5E] max-md:hidden">Esc</span>
      </button>
    </div>
  );
}

// ------------------------------------------------------------ popover
function CapturePopover({ host, prefs: p, busy }: { host: CaptureHost; prefs: CapturePrefs; busy: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<CSSProperties>({ right: 24, bottom: 96 });
  useLayoutEffect(() => {
    const place = () => {
      const a = host.anchor()?.getBoundingClientRect();
      if (!a || !a.width) return setPos({ right: 24, bottom: 96 });
      const w = Math.min(360, innerWidth - 24);
      const left = Math.max(12, Math.min(innerWidth - w - 12, a.left + a.width / 2 - w / 2));
      // Short windows: cap the height to the room above the toolbar, scroll inside; too little room, overlap from the top
      const room = a.top - 20;
      setPos(room >= 280 ? { left, bottom: innerHeight - a.top + 8, maxHeight: room } : { left, top: 12, maxHeight: innerHeight - 24 });
    };
    place();
    addEventListener("resize", place);
    return () => removeEventListener("resize", place);
  }, [host]);
  useEffect(() => box.current?.focus({ preventScroll: true }), []);
  const r = useCanvasRect(host);
  const f = r ? frameOf(r, p) : null;
  const snd = host.sound();
  const photo = p.tab === "photo";
  return (
    <div
      ref={box}
      id="capturePanel"
      role="dialog"
      aria-label={host.title ?? t("Capture the bench")}
      tabIndex={-1}
      className="fixed z-30 flex max-h-[calc(100vh-24px)] w-[360px] max-w-[calc(100vw-24px)] flex-col gap-4 overflow-auto rounded-xl border border-line bg-surface p-4 text-[13px] text-fg shadow-[0_12px_32px_#0000001F] outline-none"
      style={pos}
    >
      <div className="flex items-center justify-between">
        <b className="text-[15px]">{host.title ?? t("Capture the bench")}</b>
        <button
          type="button"
          aria-label={t("Close")}
          data-cap="close"
          onClick={() => closeCapture()}
          className="size-8 cursor-pointer rounded-lg border-0 bg-transparent text-base text-fg hover:bg-field"
        >
          ✕
        </button>
      </div>
      <div className="grid grid-cols-2 gap-1 rounded-[10px] bg-field p-[3px]" role="tablist">
        <button type="button" role="tab" aria-selected={photo} data-cap="tab-photo" className={seg(photo)} onClick={() => setCapturePrefs({ tab: "photo" })}>
          {t("Photo")}
        </button>
        <button type="button" role="tab" aria-selected={!photo} data-cap="tab-video" className={seg(!photo)} onClick={() => setCapturePrefs({ tab: "video" })}>
          {t("Video")}
        </button>
      </div>
      {photo ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className={label}>{t("Resolution")}</span>
            <div className="flex gap-1">
              {([[1, t("Screen 1×")], [2, t("HD 2×")], ["4k", "4K"]] as [PhotoRes, string][]).map(([v, s]) => (
                <button key={String(v)} type="button" data-cap={`res-${v}`} aria-pressed={p.res === v} className={chip(p.res === v)} onClick={() => setCapturePrefs({ res: v })}>
                  {s}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className={label}>{t("Background")}</span>
            <div className="flex gap-1">
              {(["gradient", "transparent"] as const).map((v) => (
                <button key={v} type="button" data-cap={`bg-${v}`} aria-pressed={p.bg === v} className={chip(p.bg === v)} onClick={() => setCapturePrefs({ bg: v })}>
                  {v === "gradient" ? t("Bench gradient") : t("Transparent PNG")}
                </button>
              ))}
            </div>
          </div>
          {f && (
            <div className="font-mono text-xs text-muted" data-cap="out">
              {t("Output {w} × {h} · {fmt} · about {mb} MB", { w: f.outW, h: f.outH, fmt: "PNG", mb: fmtMB(estPhotoBytes(f.outW, f.outH)) })}
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className={label}>{t("Length")}</span>
            <div className="flex gap-1">
              {([5, 10, 20] as const).map((v) => (
                <button key={v} type="button" data-cap={`sec-${v}`} aria-pressed={p.seconds === v} className={cn(chip(p.seconds === v), "font-mono")} onClick={() => setCapturePrefs({ seconds: v })}>
                  {v} s
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className={label}>{t("Camera")}</span>
            <div className="grid grid-cols-3 gap-1">
              {(
                [
                  ["fixed", t("Current view")],
                  ["orbit", t("Slow 360° turn")],
                  ["follow", t("Records what you do")],
                ] as [CameraMode, string][]
              ).map(([v, sub]) => (
                <button
                  key={v}
                  type="button"
                  data-cap={`cam-${v}`}
                  aria-pressed={p.camera === v}
                  className={cn(chip(p.camera === v), "h-[52px] rounded-lg px-1 leading-4")}
                  onClick={() => setCapturePrefs({ camera: v })}
                >
                  {camName(v)}
                  <br />
                  <span className={cn("font-normal", p.camera === v ? "" : "text-muted")}>{sub}</span>
                </button>
              ))}
            </div>
          </div>
          {snd.has && (
            <label className="flex cursor-pointer items-center justify-between gap-2 text-xs text-muted">
              <span>
                {t("Record the buzzer sound")}
                {p.sound && !snd.on && <span className="block text-[11px]">{t("Sound is muted now: turn on the speaker button first, or the clip is silent")}</span>}
              </span>
              <input
                type="checkbox"
                data-cap="sound"
                checked={p.sound}
                onChange={(e) => setCapturePrefs({ sound: e.currentTarget.checked })}
                className="size-4 flex-none accent-(--accent-strong)"
              />
            </label>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className={label}>{t("Frame")}</span>
            <div className="flex gap-1">
              {(["landscape", "portrait"] as const).map((v) => (
                <button key={v} type="button" data-cap={`orient-${v}`} aria-pressed={effOrient(p) === v} className={chip(effOrient(p) === v)} onClick={() => setCapturePrefs({ orientation: v })}>
                  {orientName(v)}
                </button>
              ))}
            </div>
          </div>
          <div className="font-mono text-xs text-muted" data-cap="out">
            {videoOut(p)}
          </div>
        </div>
      )}
      <div className="h-px bg-line-soft" />
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="flex flex-col gap-0.5">
            <span className="font-medium">{t("Watermark")}</span>
            <span className="font-mono text-xs text-muted">{WATERMARK}</span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={p.wm}
            aria-label={t("Watermark")}
            data-cap="wm"
            onClick={() => setCapturePrefs({ wm: !p.wm })}
            className={cn(
              "flex h-6 w-10 cursor-pointer rounded-xl border-0 p-0.5",
              p.wm ? "justify-end bg-accent-strong" : "justify-start bg-[#C8C8C8] dark:bg-[#4A4D52]",
            )}
          >
            <span className="size-5 rounded-[10px] bg-white shadow-[0_1px_2px_#00000033]" />
          </button>
        </div>
        {p.wm && (
          <div className="flex items-center justify-between">
            <span className={label}>{t("Position")}</span>
            <div className="flex gap-1">
              {(["left", "right"] as const).map((v) => (
                <button key={v} type="button" data-cap={`side-${v}`} aria-pressed={p.side === v} className={chip(p.side === v)} onClick={() => setCapturePrefs({ side: v })}>
                  {v === "left" ? t("Bottom left") : t("Bottom right")}
                </button>
              ))}
            </div>
          </div>
        )}
        <span className="text-xs leading-4 text-muted">
          {t("The bottom-left line “{note}” always stays.", { note: t("Illustrative look, not an official Espressif model") })}
        </span>
      </div>
      <button
        type="button"
        data-cap="shoot"
        disabled={busy}
        onClick={() => void (photo ? capturePhoto() : captureVideo())}
        className="flex h-10 cursor-pointer items-center justify-center gap-2 rounded-lg border-0 bg-accent-strong font-medium text-on-accent disabled:cursor-wait disabled:opacity-70"
      >
        {busy ? t("Taking the shot…") : photo ? t("Take photo") : t("Start recording {n} s", { n: p.seconds })}
        <span className="rounded-[4px] bg-white/20 px-[5px] py-px font-mono text-[11px]">{photo ? "P" : "R"}</span>
      </button>
      {host.shareCard && (
        <button
          type="button"
          data-cap="sharecard"
          onClick={() => {
            closeCapture(false);
            host.shareCard?.();
          }}
          className="cursor-pointer border-0 bg-transparent text-center text-xs text-accent-ink hover:underline"
        >
          {t("Posting it to friends? Make a share card with a QR code →")}
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------ result dialog
/** Object URLs for this session's items: made on demand, revoked when the item drops out or the dialog closes. */
function useUrls(items: CaptureItem[]) {
  const map = useRef(new Map<number, string>());
  const m = map.current;
  for (const it of items) if (!m.has(it.id)) m.set(it.id, URL.createObjectURL(it.blob));
  useEffect(() => {
    const keep = new Set(items.map((i) => i.id));
    for (const [id, u] of m) if (!keep.has(id)) (URL.revokeObjectURL(u), m.delete(id));
  }, [items, m]);
  useEffect(
    () => () => {
      for (const u of m.values()) URL.revokeObjectURL(u);
      m.clear();
    },
    [m],
  );
  return (id: number) => m.get(id) ?? "";
}

const mb1 = (b: number) => (b / 1e6).toFixed(1);
const fmtOf = (it: CaptureItem) => (it.kind === "photo" ? "PNG" : videoExt(it.mime) === "mp4" ? "MP4" : "WebM");

function ResultDialog({ host, items, sel, busy }: { host: CaptureHost; items: CaptureItem[]; sel: number; busy: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const url = useUrls(items);
  const [rerec, setRerec] = useState(false);
  const it = items.find((i) => i.id === sel) ?? items[0];
  useEffect(() => box.current?.focus(), []);
  useEffect(() => setRerec(false), [sel]);
  if (!it) return null;
  const video = it.kind === "video";
  const meta = video
    ? t("{name} · {w}×{h} · {s} s · {mb} MB", { name: it.name, w: it.width, h: it.height, s: Math.round(it.seconds ?? 0), mb: mb1(it.bytes) }) + (it.audio ? ` · ${t("with sound")}` : "")
    : t("{name} · {w}×{h} · {mb} MB", { name: it.name, w: it.width, h: it.height, mb: mb1(it.bytes) });
  const save = () => {
    download(it.blob, it.name);
    host.toast?.(t("Downloaded {name} ({w}×{h})", { name: it.name, w: it.width, h: it.height }));
  };
  const noWm = () => {
    if (video) return setRerec(true);
    void capturePhoto({ ...it.prefs, wm: false });
  };
  const again = () => {
    set({ result: null });
    if (host.active()) openCapture(host);
  };
  const side = "flex h-11 cursor-pointer items-center justify-center rounded-lg border border-line bg-surface px-3 text-[13px] text-fg hover:bg-field disabled:cursor-wait disabled:opacity-70";
  return (
    <div className="fixed inset-0 z-50 bg-black/48" onClick={closeCaptureResult}>
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-label={t("Shot ready")}
        id="captureResult"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="absolute top-1/2 left-1/2 flex max-h-[calc(100vh-24px)] w-[960px] max-w-[calc(100vw-24px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-auto rounded-xl bg-surface text-[13px] text-fg shadow-[0_24px_60px_#00000040] outline-none dark:border dark:border-line"
      >
        <div className="flex items-center justify-between gap-3 border-b border-line-soft px-5 py-4">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            <b className="text-[15px]">{video ? t("Video ready") : t("Photo ready")}</b>
            <span className="min-w-0 font-mono text-xs break-all text-muted" data-cap="meta">
              {meta}
            </span>
          </div>
          <button
            type="button"
            aria-label={t("Close")}
            data-cap="result-close"
            onClick={closeCaptureResult}
            className="size-9 flex-none cursor-pointer rounded-lg border-0 bg-transparent text-base text-fg hover:bg-field"
          >
            ✕
          </button>
        </div>
        <div className="flex gap-5 p-5 max-md:flex-col">
          <div className="min-w-0 flex-1">
            {video ? (
              <video key={it.id} data-cap="preview" src={url(it.id) + "#t=0.5"} controls playsInline className="aspect-video w-full rounded-lg border border-line bg-field" />
            ) : (
              <img
                key={it.id}
                data-cap="preview"
                src={url(it.id)}
                alt={t("Photo ready")}
                className="max-h-[60vh] w-full rounded-lg border border-line bg-field object-contain [background-image:repeating-conic-gradient(#0000000D_0_25%,transparent_0_50%)] [background-size:16px_16px]"
              />
            )}
          </div>
          <div className="flex flex-none flex-col gap-3 md:w-[300px]">
            <div className="text-[11px] font-medium text-muted">{t("Save")}</div>
            <button type="button" data-cap="download" onClick={save} className="h-11 cursor-pointer rounded-lg border-0 bg-accent-strong font-medium text-on-accent">
              {t("Download {fmt}", { fmt: fmtOf(it) })}
            </button>
            {it.wm && (
              <button type="button" data-cap="nowm" disabled={busy} onClick={noWm} className={side}>
                {busy ? t("Exporting…") : t("Export another copy without the watermark")}
              </button>
            )}
            {rerec && (
              <div className="rounded-lg border border-line bg-field p-2.5 text-xs" data-cap="rerec">
                <p className="m-0 mb-2 leading-[18px]">
                  {t("A video can't drop its watermark afterwards; record it again with the same options ({n} s · {camera}), watermark off.", {
                    n: it.prefs.seconds,
                    camera: camName(it.prefs.camera),
                  })}
                </p>
                <button
                  type="button"
                  data-cap="rerec-go"
                  onClick={() => {
                    set({ result: null });
                    void captureVideo({ ...it.prefs, wm: false });
                  }}
                  className="h-8 cursor-pointer rounded-md border-0 bg-accent-strong px-3 text-xs font-medium text-on-accent"
                >
                  {t("Record again without watermark")}
                </button>
              </div>
            )}
            {host.shareCard && (
              <button
                type="button"
                data-cap="sharecard"
                className={side}
                onClick={() => {
                  set({ result: null });
                  host.shareCard?.();
                }}
              >
                {t("Switch to a share card (with QR code, 1080×1350)")}
              </button>
            )}
            <div className="my-1 h-px bg-line-soft" />
            <div className="text-[11px] font-medium text-muted">{t("This session")}</div>
            <div className="grid grid-cols-3 gap-1.5">
              {items.map((x) => (
                <button
                  key={x.id}
                  type="button"
                  data-cap="thumb"
                  aria-pressed={x.id === it.id}
                  aria-label={x.name}
                  onClick={() => set({ result: x.id })}
                  className={cn(
                    "relative h-[54px] cursor-pointer overflow-hidden rounded-md bg-field p-0",
                    x.id === it.id ? "border-2 border-accent" : "border border-line",
                  )}
                >
                  {x.kind === "photo" ? (
                    <img src={url(x.id)} alt="" className="size-full object-cover" />
                  ) : (
                    <video src={url(x.id) + "#t=0.5"} muted preload="metadata" className="size-full object-cover" />
                  )}
                  <span className="absolute right-1 bottom-0.5 rounded-sm bg-surface/80 px-0.5 font-mono text-[10px] text-fg">
                    {x.kind === "photo" ? "PNG" : `${Math.round(x.seconds ?? 0)}s`}
                  </span>
                </button>
              ))}
              {items.length < 3 && (
                <button
                  type="button"
                  data-cap="again"
                  onClick={again}
                  className="flex h-[54px] cursor-pointer items-center justify-center rounded-md border border-dashed border-line bg-transparent text-xs text-muted hover:bg-field"
                >
                  {t("Take another")}
                </button>
              )}
            </div>
            {items.length >= 3 && (
              <button type="button" data-cap="again" onClick={again} className="cursor-pointer self-start border-0 bg-transparent p-0 text-xs text-accent-ink hover:underline">
                {t("Take another")}
              </button>
            )}
            <span className="text-xs leading-[18px] text-muted">
              {t("These stay in this browser tab only and are gone when you close it; download what you want to keep.")}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ phone (MobileSheet / MobileResult.dc.html)
const big = (on: boolean) =>
  cn(
    "h-11 min-w-0 cursor-pointer rounded-lg border px-1 text-[13px] leading-tight",
    on ? "border-accent bg-accent-bg font-medium text-accent-ink" : "border-line bg-surface text-fg",
  );
type Opt = { id: string; text: ReactNode; on: boolean; pick: () => void; mono?: boolean };
function Opts({ name, items }: { name: string; items: Opt[] }) {
  return (
    <div className="flex flex-col gap-2">
      <span className={label}>{name}</span>
      <div className={cn("grid gap-1.5", items.length === 3 ? "grid-cols-3" : "grid-cols-2")}>
        {items.map((x) => (
          <button key={x.id} type="button" data-cap={x.id} aria-pressed={x.on} onClick={x.pick} className={cn(big(x.on), x.mono && "font-mono")}>
            {x.text}
          </button>
        ))}
      </div>
    </div>
  );
}
/** Whole-row switch, at least 44 high. */
function SwitchRow({ id, on, flip, children }: { id: string; on: boolean; flip: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      data-cap={id}
      onClick={flip}
      className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 border-0 bg-transparent p-0 text-left text-[13px] text-fg"
    >
      <span className="min-w-0">{children}</span>
      <span className={cn("flex h-6 w-10 flex-none rounded-xl p-0.5", on ? "justify-end bg-accent-strong" : "justify-start bg-[#C8C8C8] dark:bg-[#4A4D52]")}>
        <span className="size-5 rounded-[10px] bg-white shadow-[0_1px_2px_#00000033]" />
      </span>
    </button>
  );
}

function CaptureSheet({ host, prefs: p, busy }: { host: CaptureHost; prefs: CapturePrefs; busy: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const y0 = useRef<number | null>(null);
  const [dy, setDy] = useState(0);
  useEffect(() => box.current?.focus({ preventScroll: true }), []);
  const r = useCanvasRect(host);
  const f = r ? frameOf(r, p) : null;
  const snd = host.sound();
  const photo = p.tab === "photo";
  const o = effOrient(p);
  // Drag the handle down past 80 px to close
  const grab = {
    onPointerDown: (e: React.PointerEvent) => {
      y0.current = e.clientY;
      e.currentTarget.setPointerCapture?.(e.pointerId);
    },
    onPointerMove: (e: React.PointerEvent) => y0.current !== null && setDy(Math.max(0, e.clientY - y0.current)),
    onPointerUp: () => {
      y0.current = null;
      if (dy > 80) closeCapture();
      setDy(0);
    },
  };
  const note = photo
    ? f && t("Output {w} × {h} · {fmt} · about {mb} MB", { w: f.outW, h: f.outH, fmt: "PNG", mb: fmtMB(estPhotoBytes(f.outW, f.outH)) })
    : o === "portrait"
      ? t("Portrait 9:16 · 1080 × 1920, good for short videos")
      : videoOut(p);
  const title = host.title ?? t("Capture the bench");
  return (
    <>
      <div className="fixed inset-0 z-[44] bg-black/24" data-cap="mask" onClick={() => closeCapture()} />
      <div
        ref={box}
        id="capturePanel"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        data-cap="sheet"
        className="fixed inset-x-0 bottom-0 z-[46] flex max-h-[90dvh] flex-col gap-4 overflow-y-auto rounded-t-2xl bg-surface px-4 pt-2 pb-[max(24px,env(safe-area-inset-bottom))] text-[13px] text-fg shadow-[0_-8px_24px_#0000001F] outline-none dark:border-t dark:border-line"
        style={dy ? { transform: `translateY(${dy}px)` } : undefined}
      >
        <div {...grab} className="-mx-4 -mt-2 flex h-6 flex-none cursor-grab touch-none items-center justify-center" aria-hidden="true">
          <span className="h-1 w-9 rounded-sm bg-[#D9D9D9] dark:bg-[#4A4D52]" />
        </div>
        <div className="-mt-3 flex flex-none items-center justify-between">
          <b className="text-[17px]">{title}</b>
          <button type="button" aria-label={t("Close")} data-cap="close" onClick={() => closeCapture()} className="-mr-3 size-11 cursor-pointer rounded-lg border-0 bg-transparent text-base text-fg">
            ✕
          </button>
        </div>
        <div className="grid flex-none grid-cols-2 gap-1 rounded-[10px] bg-field p-[3px]" role="tablist">
          <button type="button" role="tab" aria-selected={photo} data-cap="tab-photo" className={cn(seg(photo), "h-10")} onClick={() => setCapturePrefs({ tab: "photo" })}>
            {t("Photo")}
          </button>
          <button type="button" role="tab" aria-selected={!photo} data-cap="tab-video" className={cn(seg(!photo), "h-10")} onClick={() => setCapturePrefs({ tab: "video" })}>
            {t("Video")}
          </button>
        </div>
        {photo ? (
          <>
            <Opts
              name={t("Resolution")}
              items={([[1, t("Screen 1×")], [2, t("HD 2×")], ["4k", "4K"]] as [PhotoRes, string][]).map(([v, s]) => ({ id: `res-${v}`, text: s, on: p.res === v, pick: () => setCapturePrefs({ res: v }) }))}
            />
            <Opts
              name={t("Background")}
              items={(["gradient", "transparent"] as const).map((v) => ({
                id: `bg-${v}`,
                text: v === "gradient" ? t("Bench gradient") : t("Transparent PNG"),
                on: p.bg === v,
                pick: () => setCapturePrefs({ bg: v }),
              }))}
            />
          </>
        ) : (
          <>
            <Opts name={t("Length")} items={([5, 10, 20] as const).map((v) => ({ id: `sec-${v}`, text: `${v} s`, mono: true, on: p.seconds === v, pick: () => setCapturePrefs({ seconds: v }) }))} />
            <Opts name={t("Camera")} items={(["fixed", "orbit", "follow"] as const).map((v) => ({ id: `cam-${v}`, text: camName(v), on: p.camera === v, pick: () => setCapturePrefs({ camera: v }) }))} />
            <Opts name={t("Frame")} items={(["portrait", "landscape"] as const).map((v) => ({ id: `orient-${v}`, text: orientName(v), on: o === v, pick: () => setCapturePrefs({ orientation: v }) }))} />
          </>
        )}
        <div className="flex flex-none flex-col gap-1">
          <SwitchRow id="wm" on={p.wm} flip={() => setCapturePrefs({ wm: !p.wm })}>
            {t("Watermark")} <span className="font-mono text-xs text-muted">{WATERMARK}</span>
          </SwitchRow>
          {p.wm && (
            <div className="flex min-h-11 items-center justify-between gap-2">
              <span>{t("Position")}</span>
              <div className="flex gap-1.5">
                {(["left", "right"] as const).map((v) => (
                  <button key={v} type="button" data-cap={`side-${v}`} aria-pressed={p.side === v} className={cn(big(p.side === v), "px-3")} onClick={() => setCapturePrefs({ side: v })}>
                    {v === "left" ? t("Bottom left") : t("Bottom right")}
                  </button>
                ))}
              </div>
            </div>
          )}
          {!photo && snd.has && (
            <SwitchRow id="sound" on={p.sound} flip={() => setCapturePrefs({ sound: !p.sound })}>
              {t("Record the buzzer sound")}
              {p.sound && !snd.on && <span className="block text-[11px] text-muted">{t("Sound is muted now: turn on the speaker button first, or the clip is silent")}</span>}
            </SwitchRow>
          )}
        </div>
        <button
          type="button"
          data-cap="shoot"
          disabled={busy}
          onClick={() => void (photo ? capturePhoto() : captureVideo())}
          className="h-12 flex-none cursor-pointer rounded-[10px] border-0 bg-accent-strong text-[15px] font-medium text-on-accent disabled:cursor-wait disabled:opacity-70"
        >
          {busy ? t("Taking the shot…") : photo ? t("Take photo") : t("Start recording {n} s", { n: p.seconds })}
        </button>
        {note && (
          <span className="-mt-2 text-center text-xs break-words text-muted" data-cap="out">
            {note}
          </span>
        )}
        {host.shareCard && (
          <button
            type="button"
            data-cap="sharecard"
            onClick={() => {
              closeCapture(false);
              host.shareCard?.();
            }}
            className="-mt-2 min-h-11 flex-none cursor-pointer border-0 bg-transparent text-center text-xs text-accent-ink"
          >
            {t("Posting it to friends? Make a share card with a QR code →")}
          </button>
        )}
      </div>
    </>
  );
}

/** Phone "shot ready": a full page, system share sheet first (DESIGN_V2 §12). */
function MobileResult({ host, items, sel }: { host: CaptureHost; items: CaptureItem[]; sel: number }) {
  const box = useRef<HTMLDivElement>(null);
  const url = useUrls(items);
  const it = items.find((i) => i.id === sel) ?? items[0];
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => box.current?.focus(), []);
  if (!it) return null;
  const video = it.kind === "video";
  const meta = video
    ? `${it.width}×${it.height} · ${Math.round(it.seconds ?? 0)} s · ${mb1(it.bytes)} MB · ${fmtOf(it)}`
    : `${it.width}×${it.height} · ${mb1(it.bytes)} MB · ${fmtOf(it)}`;
  // The shell toast sits under this full page, so the outcome shows in the note line instead
  const save = (why?: string) => {
    download(it.blob, it.name);
    setMsg(why ?? t("Downloaded {name} ({w}×{h})", { name: it.name, w: it.width, h: it.height }));
  };
  // share() must run inside the tap (user activation); cancelling the system sheet is not an error
  const share = () => {
    const file = new File([it.blob], it.name, { type: it.mime });
    const fallback = t("This browser can't share files, so it was downloaded instead");
    if (typeof navigator.share !== "function" || !navigator.canShare?.({ files: [file] })) return save(fallback);
    navigator.share({ files: [file], title: host.caption }).catch((e: unknown) => {
      if ((e as { name?: string })?.name !== "AbortError") save(fallback);
    });
  };
  const again = () => {
    set({ result: null });
    if (host.active()) openCapture(host);
  };
  return (
    <div
      ref={box}
      role="dialog"
      aria-modal="true"
      aria-label={t("Shot ready")}
      id="captureResult"
      tabIndex={-1}
      className="fixed inset-0 z-50 flex flex-col bg-surface text-[13px] text-fg outline-none"
    >
      <div className="flex h-13 flex-none items-center justify-between border-b border-line pr-1 pl-4">
        <b className="text-[17px]">{video ? t("Video ready") : t("Photo ready")}</b>
        <button type="button" aria-label={t("Close")} data-cap="result-close" onClick={closeCaptureResult} className="size-11 cursor-pointer rounded-lg border-0 bg-transparent text-base text-fg">
          ✕
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col items-center gap-3 p-4">
        {video ? (
          <video key={it.id} data-cap="preview" src={url(it.id) + "#t=0.5"} controls playsInline className="min-h-0 max-w-full flex-1 rounded-[10px] border border-line bg-field object-contain" />
        ) : (
          <img
            key={it.id}
            data-cap="preview"
            src={url(it.id)}
            alt={t("Photo ready")}
            className="min-h-0 max-w-full flex-1 rounded-[10px] border border-line bg-field object-contain [background-image:repeating-conic-gradient(#0000000D_0_25%,transparent_0_50%)] [background-size:16px_16px]"
          />
        )}
        <span className="font-mono text-xs break-all text-muted" data-cap="meta">
          {meta}
          {video && it.audio ? ` · ${t("with sound")}` : ""}
        </span>
      </div>
      <div className="flex flex-none flex-col gap-2 border-t border-line-soft px-4 pt-3 pb-[max(24px,env(safe-area-inset-bottom))]">
        <button type="button" data-cap="share" onClick={share} className="h-12 cursor-pointer rounded-[10px] border-0 bg-accent-strong text-[15px] font-medium text-on-accent">
          {t("Share to…")}
        </button>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" data-cap="download" onClick={() => save()} className="h-11 cursor-pointer rounded-[10px] border border-line bg-surface text-fg">
            {t("Save to device")}
          </button>
          <button type="button" data-cap="again" onClick={again} className="h-11 cursor-pointer rounded-[10px] border border-line bg-surface text-fg">
            {t("Take another")}
          </button>
        </div>
        <span data-cap="note" aria-live="polite" className="text-center text-xs text-muted">
          {msg ?? t("“Share to…” opens the system share sheet; where that isn't supported it downloads.")}
        </span>
      </div>
    </div>
  );
}
