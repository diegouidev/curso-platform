"use client";

import { Check, ChevronRight, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";

import type { LessonRef } from "./api";

const COUNTDOWN_SECONDS = 5;

type Props = {
  next: LessonRef | null;
  completed: boolean;
  /** The "autoplay_next" preference: count down, then complete and open the next lesson. */
  countdown: boolean;
  /** Complete this lesson (when it isn't yet) and open the next one. */
  onContinue: () => void;
  onComplete: () => void;
  onReplay: () => void;
  /** Hides the screen (back to the video and its controls). */
  onClose: () => void;
};

/** Shown over the video when it ends; it stays inside the player box, so also in fullscreen. */
export function EndScreen({
  next,
  completed,
  countdown,
  onContinue,
  onComplete,
  onReplay,
  onClose,
}: Props) {
  const [remaining, setRemaining] = useState(next && countdown ? COUNTDOWN_SECONDS : null);
  const primary = useRef<HTMLButtonElement>(null);
  const latest = useRef(onContinue);
  useEffect(() => {
    latest.current = onContinue;
  });

  // Keyboard users land on the main action (again when the countdown is cancelled).
  const isCounting = remaining !== null;
  useEffect(() => {
    primary.current?.focus({ preventScroll: true });
  }, [isCounting]);

  useEffect(() => {
    if (remaining === null) return;
    if (remaining <= 0) {
      latest.current();
      return;
    }
    const timer = window.setTimeout(() => setRemaining((value) => (value ?? 1) - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [remaining]);

  const counting = remaining !== null && next;

  return (
    <section
      aria-label="Fim da aula"
      className="absolute inset-0 z-20 grid place-items-center overflow-y-auto bg-black/85 p-3 text-center text-white sm:p-6"
    >
      <Button
        size="icon-sm"
        variant="ghost"
        onClick={onClose}
        aria-label="Fechar"
        className="absolute top-2 right-2 text-white/80 hover:bg-white/15 hover:text-white"
      >
        <X />
      </Button>
      <div className="grid max-w-md justify-items-center gap-2 sm:gap-3">
        {counting ? (
          <>
            <p className="text-xs text-white/70 sm:text-sm">
              <span aria-hidden>Próxima aula em {remaining} s</span>
              <span className="sr-only">A próxima aula começa em alguns segundos.</span>
            </p>
            <p className="line-clamp-2 text-sm font-medium text-balance sm:text-base">
              {next.title}
            </p>
            {!completed && (
              <p className="text-xs text-white/70">Esta aula será marcada como concluída.</p>
            )}
            <div className="flex flex-wrap justify-center gap-2">
              <Button ref={primary} size="sm" onClick={onContinue} className="h-9 sm:h-8">
                Ir agora <ChevronRight />
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setRemaining(null)}
                className="h-9 sm:h-8"
              >
                Cancelar
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-sm font-medium sm:text-base">
              {next ? "Fim da aula" : "Fim da última aula do curso"}
            </p>
            {next && <p className="line-clamp-1 text-xs text-white/70">Próxima: {next.title}</p>}
            <div className="flex flex-wrap justify-center gap-2">
              {next ? (
                <Button ref={primary} size="sm" onClick={onContinue} className="h-9 sm:h-8">
                  {completed ? "Próxima aula" : "Concluir e continuar"} <ChevronRight />
                </Button>
              ) : (
                !completed && (
                  <Button ref={primary} size="sm" onClick={onComplete} className="h-9 sm:h-8">
                    <Check /> Marcar como concluída
                  </Button>
                )
              )}
              <Button size="sm" variant="secondary" onClick={onReplay} className="h-9 sm:h-8">
                <RotateCcw /> Assistir de novo
              </Button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
