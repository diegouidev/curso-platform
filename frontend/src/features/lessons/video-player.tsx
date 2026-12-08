"use client";

import {
  AlertTriangle,
  ExternalLink,
  Gauge,
  Loader2,
  Maximize,
  Maximize2,
  Minimize,
  PictureInPicture2,
  RotateCw,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";

import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { useGoogleStatus } from "@/features/google/api";
import { formatClock } from "@/lib/format";
import { driveAtTime } from "@/lib/timestamps";
import { cn } from "@/lib/utils";

import {
  NativeVideo,
  type FallbackReason,
  type FlashSide,
  type NativeVideoHandle,
  type PlayerStart,
} from "./native-video";
import { usePlayerFullscreen } from "./use-player-fullscreen";
import { PLAYER_SHAPES, usePlayerShape, type PlayerShape } from "./use-player-shape";
import { formatSpeed, nextSpeed, usePictureInPicture, usePlaybackSpeed } from "./video-controls";
import { VideoHelp, withAuthUser } from "./video-help";

export type { PlayerStart } from "./native-video";

// After this long without the iframe's load event, the help hint gets more prominent.
const SLOW_LOAD_MS = 20_000;

export type VideoPlayerControls = {
  toggleFullscreen: () => void;
  /** The <video> while the app's own player is showing; null with the Drive embed. */
  video: () => HTMLVideoElement | null;
  /** Seconds into the video in the app's player (null before it starts, or with the embed). */
  position: () => number | null;
  /** Brief feedback over the video ("+10 s", "1,5x"). */
  flash: (text: string, side?: FlashSide) => void;
  togglePictureInPicture: () => void;
};

type Props = {
  /** The app's own player (byte ranges from the API); null: the Drive embed only. */
  streamUrl: string | null;
  embedUrl: string;
  driveUrl: string;
  title: string;
  start: PlayerStart | null;
  autoplay: boolean;
  /** Lets the page drive the player (shortcuts, note timestamps, heartbeat position). */
  controlsRef?: Ref<VideoPlayerControls>;
  onPlay?: () => void;
  onPause?: () => void;
  onEnded?: () => void;
  /** Shown over the video (the end screen); inside the player box, so also in fullscreen. */
  overlay?: ReactNode;
};

type Mode = { kind: "native" } | { kind: "drive"; why: FallbackReason | "user" | "format" };

/*
 * The Drive embed, when it's used: on Android phones (Blink) it renders its mobile layout, a
 * ~50px bar above the 16:9 video and a row of control "pills" that reaches ~30px below it,
 * sized by the width, not by the iframe height. Narrow screens and touch screens up to tablet
 * width get 16:9 + 6rem by default; iPhones (WebKit) lay it out differently (see
 * use-player-shape.ts). The app's own <video> is always a plain 16:9 box.
 */
const BOX = "relative touch-manipulation overflow-hidden rounded-xl ring-1 ring-foreground/10";
const DEFAULT_SHAPE =
  "aspect-video max-sm:aspect-auto max-sm:pt-[calc(56.25%+6rem)] " +
  "max-lg:pointer-coarse:aspect-auto max-lg:pointer-coarse:pt-[calc(56.25%+6rem)]";
const SHAPE_CLASSES: Record<PlayerShape, string> = {
  wide: "aspect-video",
  classic: "aspect-[4/3]",
  tall: "aspect-auto pt-[calc(56.25%+6rem)]",
};
// Native fullscreen or the iPhone fallback: the same box pinned over the whole viewport.
const FULLSCREEN_BOX = "fixed inset-0 z-[100] h-dvh w-full";

/**
 * The lesson video. By default the app's own player: a <video> fed by the API, which reads
 * the file from the Drive in byte ranges (formats browsers play, Google connected). It falls
 * back to the official Drive embed (/preview) when the video can't open there; the embed
 * plays with this browser's Google session.
 */
export function VideoPlayer({
  streamUrl,
  embedUrl,
  driveUrl,
  title,
  start,
  autoplay,
  controlsRef,
  onPlay,
  onPause,
  onEnded,
  overlay,
}: Props) {
  const [mode, setMode] = useState<Mode>(
    streamUrl ? { kind: "native" } : { kind: "drive", why: "format" },
  );
  // A new NativeVideo (and a new first load) when coming back from the embed.
  const [nativeVisit, setNativeVisit] = useState(0);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const native = useRef<NativeVideoHandle>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const enterButtonRef = useRef<HTMLButtonElement>(null);
  const exitButtonRef = useRef<HTMLButtonElement>(null);
  const getVideo = useCallback(() => native.current?.video() ?? null, []);
  const fullscreen = usePlayerFullscreen(boxRef, getVideo);
  const { shape, appleMobile, setShape } = usePlayerShape();
  const isNative = mode.kind === "native" && streamUrl !== null;
  const pip = usePictureInPicture(isNative ? video : null);
  const drive = useDriveFrame(embedUrl, !isNative);
  const { data: google } = useGoogleStatus();

  useImperativeHandle(
    controlsRef,
    () => ({
      toggleFullscreen: fullscreen.toggle,
      video: () => native.current?.video() ?? null,
      position: () => native.current?.position() ?? null,
      flash: (text, side) => native.current?.flash(text, side),
      togglePictureInPicture: () => void pip.toggle(),
    }),
    [fullscreen.toggle, pip],
  );

  // Focus follows the player in and out of fullscreen (keyboard and screen reader users).
  const wasActive = useRef(false);
  useEffect(() => {
    if (fullscreen.active) exitButtonRef.current?.focus();
    else if (wasActive.current) enterButtonRef.current?.focus();
    wasActive.current = fullscreen.active;
  }, [fullscreen.active]);

  const switchToDrive = (why: FallbackReason | "user") => {
    if (document.pictureInPictureElement) void document.exitPictureInPicture().catch(() => {});
    setMode({ kind: "drive", why });
  };
  const switchToNative = () => {
    setNativeVisit((count) => count + 1);
    setMode({ kind: "native" });
  };

  const fullscreenButton = (
    <Button
      ref={enterButtonRef}
      type="button"
      variant="outline"
      size="sm"
      onClick={fullscreen.toggle}
      className={cn(isNative ? "max-sm:h-11 max-sm:flex-1" : "max-sm:h-9 max-sm:px-3")}
    >
      <Maximize className="size-3.5" aria-hidden /> Tela cheia
      <Kbd className="ml-0.5 pointer-coarse:hidden" aria-hidden>
        F
      </Kbd>
    </Button>
  );

  return (
    <div className="grid grid-cols-1 gap-2">
      <div
        ref={boxRef}
        data-fullscreen={fullscreen.mode}
        data-player={isNative ? "native" : "drive"}
        data-shape={isNative ? "wide" : (shape ?? "default")}
        className={cn(
          "bg-black",
          fullscreen.active ? FULLSCREEN_BOX : BOX,
          !fullscreen.active &&
            (isNative ? "aspect-video" : shape ? SHAPE_CLASSES[shape] : DEFAULT_SHAPE),
        )}
      >
        {isNative ? (
          <>
            <NativeVideo
              key={nativeVisit}
              src={streamUrl}
              title={title}
              // Coming back from the embed: from the start, like the embed did.
              start={nativeVisit === 0 ? start : null}
              autoplay={nativeVisit === 0 && autoplay}
              handleRef={native}
              onElement={setVideo}
              onFallback={switchToDrive}
              onPlay={onPlay}
              onPause={onPause}
              onEnded={onEnded}
            />
            {overlay}
          </>
        ) : (
          <DriveFrame
            embedUrl={embedUrl}
            title={title}
            loaded={drive.loaded}
            attempt={drive.attempt}
            onLoad={drive.onLoad}
          />
        )}
        {fullscreen.active && (
          <Button
            ref={exitButtonRef}
            type="button"
            size="sm"
            variant="secondary"
            onClick={fullscreen.exit}
            aria-label="Sair da tela cheia"
            className="absolute top-[max(0.5rem,env(safe-area-inset-top))] left-[max(0.5rem,env(safe-area-inset-left))] z-30 h-9 bg-black/70 px-3 text-white backdrop-blur hover:bg-black/90"
          >
            <Minimize className="size-4" aria-hidden /> Sair
          </Button>
        )}
      </div>

      {isNative ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div role="group" aria-label="Controles do player" className="flex gap-2 max-sm:w-full">
            <SpeedButton video={video} />
            {pip.supported && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-pressed={pip.active}
                onClick={() => void pip.toggle()}
                title="Vídeo numa janela flutuante, por cima das outras"
                className="max-sm:h-11 max-sm:flex-1"
              >
                <PictureInPicture2 className="size-3.5" aria-hidden /> Mini
                <Kbd className="ml-0.5 pointer-coarse:hidden" aria-hidden>
                  I
                </Kbd>
              </Button>
            )}
            {fullscreenButton}
          </div>
          <div className="flex items-center gap-4 text-xs sm:ml-auto">
            <Button
              type="button"
              variant="link"
              size="sm"
              onClick={() => switchToDrive("user")}
              className="h-auto p-0 text-xs text-muted-foreground hover:text-foreground"
            >
              Usar o player do Drive
            </Button>
            <a
              href={withAuthUser(driveUrl, google?.email)}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1 rounded-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <ExternalLink className="size-3.5" aria-hidden /> Abrir no Drive
              <span className="sr-only">(nova aba)</span>
            </a>
          </div>
        </div>
      ) : (
        <>
          {streamUrl && mode.kind === "drive" && (
            <FallbackNotice why={mode.why} onRetry={switchToNative} />
          )}
          {start?.source === "link" && (
            <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
              O player do Drive não começa num ponto marcado.
              <a
                href={driveAtTime(driveUrl, start.seconds, google?.email)}
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-4 hover:text-foreground"
              >
                Abrir no Drive em {formatClock(start.seconds)}
              </a>
            </p>
          )}
          <VideoHelp
            driveUrl={driveUrl}
            prominent={drive.slow && !drive.loaded}
            onReload={drive.reload}
            actions={fullscreenButton}
          />
          <ShapePicker
            // Phones and tablets only: on a mouse-driven screen the 16:9 desktop layout is right.
            className="pointer-fine:hidden"
            value={shape ?? (appleMobile ? "wide" : "tall")}
            onChange={setShape}
          />
          {appleMobile && (
            <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
              <Maximize2 className="mt-px size-3.5 shrink-0" aria-hidden />
              No iPhone, o botão de tela cheia do próprio vídeo (no canto superior esquerdo, ao
              tocar no vídeo) abre o player do iOS, o mais estável. Se os controles ficarem
              embaralhados, experimente outro formato acima.
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** Cycles 1x → 1,25x → … → 2x → 1x; remembered per device. */
function SpeedButton({ video }: { video: HTMLVideoElement | null }) {
  const { speed, setSpeed } = usePlaybackSpeed(video);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => setSpeed(nextSpeed(speed, "cycle"))}
      aria-label={`Velocidade ${formatSpeed(speed)}. Clique para mudar.`}
      className="tabular-nums max-sm:h-11 max-sm:flex-1"
    >
      <Gauge className="size-3.5" aria-hidden /> {formatSpeed(speed)}
    </Button>
  );
}

function FallbackNotice({
  why,
  onRetry,
}: {
  why: FallbackReason | "user" | "format";
  onRetry: () => void;
}) {
  const message =
    why === "user"
      ? "Você está no player do Drive."
      : why === "slow"
        ? "O vídeo demorou para abrir no player da plataforma, então este é o player do Drive."
        : "O vídeo não abriu no player da plataforma, então este é o player do Drive.";
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      {why !== "user" && <AlertTriangle className="size-3.5 shrink-0" aria-hidden />}
      {message}
      <Button
        type="button"
        variant="link"
        size="sm"
        onClick={onRetry}
        className="h-auto gap-1 p-0 text-xs"
      >
        <RotateCw className="size-3" aria-hidden />
        {why === "user" ? "Voltar ao player da plataforma" : "Tentar de novo"}
      </Button>
    </p>
  );
}

/**
 * The official Drive embed (/preview). It plays because this browser is signed in to the
 * Google account that has access.
 *
 * The iframe is cross-origin: "load" also fires when Google shows an error or sign-in page,
 * so the app can't tell whether the video works. The help link is always available.
 */
function DriveFrame({
  embedUrl,
  title,
  loaded,
  attempt,
  onLoad,
}: {
  embedUrl: string;
  title: string;
  loaded: boolean;
  attempt: number;
  onLoad: () => void;
}) {
  return (
    <>
      {!loaded && (
        <div className="absolute inset-0 grid place-items-center text-sm text-white/70" aria-hidden>
          <span className="flex items-center gap-2">
            <Loader2 className="size-4 animate-spin" /> Carregando vídeo…
          </span>
        </div>
      )}
      <iframe
        key={`${embedUrl}#${attempt}`}
        src={embedUrl}
        title={`Vídeo: ${title}`}
        allow="autoplay; fullscreen; picture-in-picture"
        allowFullScreen
        onLoad={onLoad}
        className={cn(
          "absolute inset-0 size-full border-0 transition-opacity",
          loaded ? "opacity-100" : "opacity-0",
        )}
      />
    </>
  );
}

/** Load state of the Drive iframe: the frame sits in the box, the help row below it. */
function useDriveFrame(embedUrl: string, active: boolean) {
  const [loaded, setLoaded] = useState(false);
  const [slow, setSlow] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Each new iframe (first load or "Recarregar player") starts its own slow timer.
  useEffect(() => {
    if (!active) return;
    setLoaded(false);
    setSlow(false);
    const timer = window.setTimeout(() => setSlow(true), SLOW_LOAD_MS);
    return () => window.clearTimeout(timer);
  }, [embedUrl, attempt, active]);

  return {
    loaded,
    slow,
    attempt,
    onLoad: () => setLoaded(true),
    reload: () => setAttempt((count) => count + 1),
  };
}

/** Lets the phone owner pick the box shape that suits how the Drive embed renders there. */
function ShapePicker({
  value,
  onChange,
  className,
}: {
  value: PlayerShape;
  onChange: (shape: PlayerShape) => void;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-2 text-xs", className)}>
      <span id="formato-player" className="text-muted-foreground">
        Formato do player
      </span>
      <div
        role="radiogroup"
        aria-labelledby="formato-player"
        className="flex rounded-lg border bg-muted/40 p-0.5"
      >
        {PLAYER_SHAPES.map((shape) => (
          <button
            key={shape.value}
            type="button"
            role="radio"
            aria-checked={value === shape.value}
            title={shape.description}
            onClick={() => onChange(shape.value)}
            className={cn(
              "h-8 min-w-12 rounded-md px-3 text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring",
              value === shape.value && "bg-background font-medium text-foreground shadow-xs",
            )}
          >
            {shape.label}
            <span className="sr-only">, {shape.description}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
