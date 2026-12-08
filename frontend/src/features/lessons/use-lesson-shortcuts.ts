import { useEffect, useRef } from "react";

/** An action returns false when it didn't apply (e.g. a video key with the Drive embed):
 *  the key then keeps its default behavior (Space scrolls the page). */
export type ShortcutMap = Partial<Record<string, () => boolean | void>>;

/** The player's single-key shortcuts, shown in the UI next to each action. */
export const LESSON_SHORTCUTS = {
  complete: "m",
  next: "n",
  previous: "p",
  fullscreen: "f",
  focus: "s",
  // The app's own player only (the Drive embed can't be controlled from the page).
  playPause: "k",
  back: "j",
  forward: "l",
  slower: "<",
  faster: ">",
  miniPlayer: "i",
} as const;

// Keys the browser's own <video> controls already handle while the video has focus.
const VIDEO_KEYS = new Set([" ", "arrowleft", "arrowright", "arrowup", "arrowdown"]);

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) ||
    // Dialogs (attachment preview, help) and menus own the keyboard while open.
    target.closest("[role=dialog], [role=menu], [role=listbox]") !== null
  );
}

/** Space on a focused button or link activates it: never also play/pause. */
function activatesOnSpace(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest(
      "button, a[href], summary, [role=button], [role=tab], [role=radio], [role=checkbox], [role=switch], [role=option]",
    ) !== null
  );
}

/**
 * Single-key shortcuts for the player page. Ignored while typing, with Ctrl/Alt/Meta (so
 * browser shortcuts and Ctrl+K keep working) and on key repeat (except seeking with the
 * arrows). When focus is inside the Drive iframe the browser sends keys to the Drive player
 * instead; nothing can intercept them.
 */
export function useLessonShortcuts(shortcuts: ShortcutMap): void {
  const latest = useRef(shortcuts);
  useEffect(() => {
    latest.current = shortcuts;
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTyping(event.target)) return;
      const key = event.key.toLowerCase();
      if (event.repeat && !key.startsWith("arrow")) return;
      if (VIDEO_KEYS.has(key) && event.target instanceof HTMLVideoElement) return;
      if (key === " " && activatesOnSpace(event.target)) return;
      const action = latest.current[key];
      if (!action) return;
      if (action() === false) return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
