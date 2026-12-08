"use client";

import { Loader2 } from "lucide-react";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
  type TouchEvent,
} from "react";

import { Button } from "@/components/ui/button";
import { formatClock } from "@/lib/format";
import { cn } from "@/lib/utils";

import { isAppleMobile } from "./use-player-shape";
import { seekBy } from "./video-controls";

/** Where the video starts: a "[12:30]" link (`?t=`) or the position saved last time. */
export type PlayerStart = { seconds: number; source: "link" | "resume" };
export type FlashSide = "left" | "center" | "right";
export type FallbackReason = "error" | "slow";

export type NativeVideoHandle = {
  video: () => HTMLVideoElement | null;
  /** Seconds into the video, once the start position was applied (null before). */
  position: () => number | null;
  /** Brief feedback over the video ("+10 s", "1,5x"). */
  flash: (text: string, side?: FlashSide) => void;
};

type Props = {
  src: string;
  title: string;
  start: PlayerStart | null;
  autoplay: boolean;
  handleRef?: Ref<NativeVideoHandle>;
  /** The <video> element, again after each reload (null while none). */
  onElement: (video: HTMLVideoElement | null) => void;
  /** Never played (unsupported format, the Drive refused) or too slow: use the Drive embed. */
  onFallback: (reason: FallbackReason) => void;
  onPlay?: () => void;
  onPause?: () => void;
  onEnded?: () => void;
};

// Without metadata after this long, offer the Drive embed.
const SLOW_LOAD_MS = 20_000;
// A network error after the video played (Drive hiccup, session renewed at that very moment):
// the element is rebuilt where it stopped, at most this many times per visit.
const MAX_RELOADS = 5;
// "Resume" ignores the very start and the last seconds: the video was watched to the end.
const RESUME_MIN_SECONDS = 5;
const RESUME_END_MARGIN = 10;
const NOTICE_MS = 6_000;
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_DISTANCE = 50;
const MEDIA_ERR_ABORTED = 1;

/**
 * The app's own player: a plain <video> with the browser's controls (on iPhone, iOS's own),
 * fed by byte ranges from the API. The page adds speed, PiP, shortcuts and the end screen.
 */
export function NativeVideo({
  src,
  title,
  start,
  autoplay,
  handleRef,
  onElement,
  onFallback,
  onPlay,
  onPause,
  onEnded,
}: Props) {
  const [reloads, setReloads] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [slow, setSlow] = useState(false);
  const [resumedFrom, setResumedFrom] = useState<number | null>(null);
  const [flash, setFlash] = useState<{ text: string; side: FlashSide; id: number } | null>(null);
  const [appleTouch, setAppleTouch] = useState(false);
  const element = useRef<HTMLVideoElement | null>(null);
  const lastTap = useRef<{ time: number; x: number; y: number } | null>(null);
  // Mount-time values: later renders (cache updates) must not move the video.
  const launch = useRef({ start, autoplay });
  const playback = useRef({
    started: false, // start position applied: positions are meaningful from now on
    lastTime: 0,
    playing: false,
    reloadAt: null as number | null,
    reloadPlaying: false,
  });
  const callbacks = useRef({ onElement, onFallback, onPlay, onPause, onEnded });
  useEffect(() => {
    callbacks.current = { onElement, onFallback, onPlay, onPause, onEnded };
  });

  useEffect(() => setAppleTouch(isAppleMobile()), []);

  useEffect(() => {
    if (loaded) return;
    const timer = window.setTimeout(() => setSlow(true), SLOW_LOAD_MS);
    return () => window.clearTimeout(timer);
  }, [loaded]);

  useEffect(() => {
    if (resumedFrom == null) return;
    const timer = window.setTimeout(() => setResumedFrom(null), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [resumedFrom]);

  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 700);
    return () => window.clearTimeout(timer);
  }, [flash]);

  const setElement = useCallback((node: HTMLVideoElement | null) => {
    element.current = node;
    callbacks.current.onElement(node);
  }, []);

  const showFlash = useCallback((text: string, side: FlashSide = "center") => {
    setFlash({ text, side, id: Date.now() });
  }, []);

  useImperativeHandle(
    handleRef,
    () => ({
      video: () => element.current,
      position: () =>
        playback.current.started && element.current
          ? Math.floor(element.current.currentTime)
          : null,
      flash: showFlash,
    }),
    [showFlash],
  );

  const onLoadedMetadata = (video: HTMLVideoElement) => {
    const state = playback.current;
    setLoaded(true);
    if (state.reloadAt != null) {
      // Rebuilt after an error: back where it stopped.
      video.currentTime = state.reloadAt;
      if (state.reloadPlaying) void video.play().catch(() => undefined);
      state.reloadAt = null;
      return;
    }
    if (state.started) return;
    const { start: begin, autoplay: play } = launch.current;
    const duration = Number.isFinite(video.duration) ? video.duration : Infinity;
    if (begin?.source === "link" && begin.seconds < duration) {
      video.currentTime = begin.seconds;
    } else if (
      begin?.source === "resume" &&
      begin.seconds >= RESUME_MIN_SECONDS &&
      begin.seconds < duration - RESUME_END_MARGIN
    ) {
      video.currentTime = begin.seconds;
      setResumedFrom(begin.seconds);
    }
    state.started = true;
    state.lastTime = video.currentTime;
    if (play) void video.play().catch(() => undefined); // iOS may refuse without a tap
  };

  const onError = (video: HTMLVideoElement) => {
    if (video.error?.code === MEDIA_ERR_ABORTED) return;
    const state = playback.current;
    if (!state.started || reloads >= MAX_RELOADS) {
      callbacks.current.onFallback("error");
      return;
    }
    state.reloadAt = state.lastTime;
    state.reloadPlaying = state.playing;
    setReloads((count) => count + 1);
  };

  /** iPhone: double tap on the left/right of the picture goes back/forward 10 s. Android's
   *  Chrome already does it in its own controls. */
  const onTouchEnd = (event: TouchEvent<HTMLVideoElement>) => {
    if (!appleTouch || event.touches.length > 0) return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const now = performance.now();
    const previous = lastTap.current;
    lastTap.current = { time: now, x: touch.clientX, y: touch.clientY };
    if (
      !previous ||
      now - previous.time > DOUBLE_TAP_MS ||
      Math.hypot(touch.clientX - previous.x, touch.clientY - previous.y) > DOUBLE_TAP_DISTANCE
    ) {
      return;
    }
    lastTap.current = null;
    const video = event.currentTarget;
    const rect = video.getBoundingClientRect();
    const x = (touch.clientX - rect.left) / rect.width;
    const y = (touch.clientY - rect.top) / rect.height;
    if (y > 0.8) return; // the control bar
    if (x < 0.35) {
      event.preventDefault();
      seekBy(video, -10);
      showFlash("−10 s", "left");
    } else if (x > 0.65) {
      event.preventDefault();
      seekBy(video, 10);
      showFlash("+10 s", "right");
    }
  };

  return (
    <>
      <video
        key={reloads}
        ref={setElement}
        src={src}
        aria-label={`Vídeo: ${title}`}
        controls
        playsInline
        preload="metadata"
        className="absolute inset-0 size-full bg-black object-contain"
        onLoadedMetadata={(event) => onLoadedMetadata(event.currentTarget)}
        onTimeUpdate={(event) => {
          if (playback.current.started && playback.current.reloadAt == null) {
            playback.current.lastTime = event.currentTarget.currentTime;
          }
        }}
        onPlay={() => {
          playback.current.playing = true;
          callbacks.current.onPlay?.();
        }}
        onPause={() => {
          playback.current.playing = false;
          callbacks.current.onPause?.();
        }}
        onEnded={() => {
          playback.current.playing = false;
          callbacks.current.onEnded?.();
        }}
        onError={(event) => onError(event.currentTarget)}
        onTouchEnd={onTouchEnd}
      />

      {!loaded && (
        <div className="absolute inset-0 grid place-items-center p-4 text-center text-sm text-white/80">
          {slow ? (
            <div className="grid justify-items-center gap-2">
              <p>O vídeo está demorando para abrir.</p>
              <Button size="sm" variant="secondary" onClick={() => onFallback("slow")}>
                Usar o player do Drive
              </Button>
            </div>
          ) : (
            <span className="flex items-center gap-2" aria-hidden>
              <Loader2 className="size-4 animate-spin" /> Carregando vídeo…
            </span>
          )}
        </div>
      )}

      {resumedFrom != null && (
        <div
          role="status"
          className="absolute top-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-lg bg-black/80 py-1 pr-1 pl-3 text-xs whitespace-nowrap text-white shadow"
        >
          Retomado de <span className="tabular-nums">{formatClock(resumedFrom)}</span>
          <Button
            size="xs"
            variant="ghost"
            className="text-white hover:bg-white/15 hover:text-white"
            onClick={() => {
              if (element.current) element.current.currentTime = 0;
              setResumedFrom(null);
            }}
          >
            Recomeçar
          </Button>
        </div>
      )}

      {flash && (
        <div
          key={flash.id}
          aria-hidden
          className={cn(
            "pointer-events-none absolute top-1/2 z-10 -translate-y-1/2 animate-in rounded-full bg-black/70 px-4 py-2 text-sm font-medium text-white tabular-nums zoom-in-95 fade-in",
            flash.side === "left" && "left-[12%]",
            flash.side === "right" && "right-[12%]",
            flash.side === "center" && "left-1/2 -translate-x-1/2",
          )}
        >
          {flash.text}
        </div>
      )}
    </>
  );
}
