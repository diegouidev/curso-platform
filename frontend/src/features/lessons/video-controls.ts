import { useCallback, useEffect, useState } from "react";

/** Speeds offered by the speed button and the < > shortcuts. */
export const SPEEDS = [1, 1.25, 1.5, 1.75, 2] as const;
const SPEED_STORAGE_KEY = "player:speed";

/** Safari-only presentation API (iPhone PiP before the standard one, inline fullscreen). */
export type WebKitVideo = HTMLVideoElement & {
  webkitEnterFullscreen?: () => void;
  webkitSupportsPresentationMode?: (mode: string) => boolean;
  webkitSetPresentationMode?: (mode: "inline" | "picture-in-picture" | "fullscreen") => void;
  webkitPresentationMode?: string;
};

export function togglePlay(video: HTMLVideoElement): void {
  if (video.paused || video.ended) void video.play().catch(() => undefined);
  else video.pause();
}

/** Moves by `seconds` (negative = back), kept inside the video. */
export function seekBy(video: HTMLVideoElement, seconds: number): void {
  const end = Number.isFinite(video.duration) ? video.duration : Infinity;
  video.currentTime = Math.min(Math.max(0, video.currentTime + seconds), end);
}

export function formatSpeed(speed: number): string {
  return `${String(speed).replace(".", ",")}x`;
}

function readSpeed(): number {
  try {
    const saved = Number(window.localStorage.getItem(SPEED_STORAGE_KEY));
    return (SPEEDS as readonly number[]).includes(saved) ? saved : 1;
  } catch {
    return 1;
  }
}

function saveSpeed(speed: number): void {
  try {
    window.localStorage.setItem(SPEED_STORAGE_KEY, String(speed));
  } catch {
    // Storage blocked: the speed just isn't remembered.
  }
}

/** Sets and remembers a speed. Saved first, so the Safari reset guard below keeps it. */
export function applySpeed(video: HTMLVideoElement, speed: number): void {
  saveSpeed(speed);
  video.defaultPlaybackRate = speed;
  video.playbackRate = speed;
}

/** The next speed in SPEEDS: `step` 1 faster, -1 slower; "cycle" wraps 2x back to 1x. */
export function nextSpeed(current: number, step: 1 | -1 | "cycle"): number {
  const index = SPEEDS.findIndex((speed) => speed >= current - 0.001);
  const at = index === -1 ? SPEEDS.length - 1 : index;
  if (step === "cycle") return SPEEDS[(at + 1) % SPEEDS.length] ?? 1;
  return SPEEDS[Math.min(Math.max(at + step, 0), SPEEDS.length - 1)] ?? 1;
}

/**
 * The playback speed, remembered per device and applied to every lesson. Changes from the
 * browser's own menu are remembered too. Safari resets the speed to 1 when a source loads:
 * a reset to 1 at the very start (not asked by the user) gets the saved speed back.
 */
export function usePlaybackSpeed(video: HTMLVideoElement | null) {
  const [speed, setSpeedState] = useState(1);

  useEffect(() => {
    if (!video) return;
    const saved = readSpeed();
    video.defaultPlaybackRate = saved;
    video.playbackRate = saved;
    setSpeedState(saved);

    const onRateChange = () => {
      const rate = video.playbackRate;
      const remembered = readSpeed();
      if (rate === 1 && remembered !== 1 && video.currentTime < 0.5) {
        video.playbackRate = remembered;
        return;
      }
      setSpeedState(rate);
      saveSpeed(rate);
    };
    video.addEventListener("ratechange", onRateChange);
    return () => video.removeEventListener("ratechange", onRateChange);
  }, [video]);

  const setSpeed = useCallback(
    (value: number) => {
      setSpeedState(value);
      if (video) applySpeed(video, value);
      else saveSpeed(value);
    },
    [video],
  );

  return { speed, setSpeed };
}

function pipSupported(video: WebKitVideo): boolean {
  if (typeof document === "undefined") return false;
  if (document.pictureInPictureEnabled && !video.disablePictureInPicture) return true;
  return video.webkitSupportsPresentationMode?.("picture-in-picture") ?? false;
}

/** Picture-in-picture ("Mini"): the standard API, or Safari's presentation mode on iPhone. */
export function usePictureInPicture(video: HTMLVideoElement | null) {
  const [supported, setSupported] = useState(false);
  const [active, setActive] = useState(false);

  useEffect(() => {
    if (!video) return;
    const webkit = video as WebKitVideo;
    setSupported(pipSupported(webkit));
    const sync = () =>
      setActive(
        document.pictureInPictureElement === video ||
          webkit.webkitPresentationMode === "picture-in-picture",
      );
    sync();
    const events = [
      "enterpictureinpicture",
      "leavepictureinpicture",
      "webkitpresentationmodechanged",
    ];
    for (const name of events) video.addEventListener(name, sync);
    return () => {
      for (const name of events) video.removeEventListener(name, sync);
    };
  }, [video]);

  const toggle = useCallback(async () => {
    if (!video) return;
    const webkit = video as WebKitVideo;
    try {
      if (document.pictureInPictureEnabled) {
        if (document.pictureInPictureElement) await document.exitPictureInPicture();
        else await video.requestPictureInPicture();
      } else if (webkit.webkitSetPresentationMode) {
        webkit.webkitSetPresentationMode(
          webkit.webkitPresentationMode === "picture-in-picture" ? "inline" : "picture-in-picture",
        );
      }
    } catch {
      // Refused (no metadata yet, or not a user gesture): nothing to undo.
    }
  }, [video]);

  return { supported, active, toggle };
}
