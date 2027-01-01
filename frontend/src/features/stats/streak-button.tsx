"use client";

import { ArrowRight, Check } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { parseDay, plural } from "@/lib/format";
import { cn } from "@/lib/utils";

import { useStats, type StudyStats } from "./api";

/** Streak marks worth celebrating; past the last one, every 100 days. */
const MILESTONES = [3, 7, 14, 30, 60, 100, 150, 200, 365, 500, 1000];
// Monday first, like "Esta semana" and the year calendar.
const WEEKDAY_LETTERS = ["S", "T", "Q", "Q", "S", "S", "D"];
const dayLabel = new Intl.DateTimeFormat("pt-BR", {
  weekday: "long",
  day: "numeric",
  month: "long",
});

export function nextMilestone(streak: number): number {
  return MILESTONES.find((mark) => mark > streak) ?? (Math.floor(streak / 100) + 1) * 100;
}

type Tone = "lit" | "risk" | "idle";

function streakMessage(data: StudyStats): { tone: Tone; title: string; body: string } {
  const streak = data.streak_days;
  if (!data.studied_today) {
    return streak > 0
      ? {
          tone: "risk",
          title: "Sua ofensiva está em risco",
          body: `Estude hoje para não perder ${streak === 1 ? "o seu 1 dia" : `os seus ${streak} dias`}.`,
        }
      : {
          tone: "idle",
          title: "Acenda sua ofensiva",
          body: "Passe 1 minuto numa aula ou conclua uma hoje para começar.",
        };
  }
  const next = nextMilestone(streak);
  const left = next - streak;
  let title = "Ofensiva garantida hoje!";
  if (streak === 1) title = "Ofensiva começou!";
  else if (MILESTONES.includes(streak)) title = `Marca de ${streak} dias!`;
  else if (streak >= data.longest_streak_days) title = "Recorde pessoal!";
  return {
    tone: "lit",
    title,
    body: `${left === 1 ? "Falta 1 dia" : `Faltam ${left} dias`} para a marca de ${next} dias. Volte amanhã!`,
  };
}

function isoAfter(iso: string, days: number): string {
  const date = parseDay(iso);
  date.setDate(date.getDate() + days);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** The current week, Monday to Sunday: the past days all fall in `recent_days`. */
function currentWeek(data: StudyStats) {
  const studied = new Set(data.recent_days.filter((day) => day.studied).map((day) => day.date));
  return WEEKDAY_LETTERS.map((letter, index) => {
    const date = isoAfter(data.week_start, index);
    return {
      date,
      letter,
      studied: studied.has(date),
      today: date === data.today,
      future: date > data.today,
    };
  });
}

/** Lucide's flame (ISC) with a gradient and a bright core; grey while today isn't done. */
function FlameMark({ lit, className }: { lit: boolean; className?: string }) {
  // useId has characters (":", "«") that don't belong in url(#...).
  const id = `flame${useId().replace(/[^\w-]/g, "")}`;
  return (
    <svg viewBox="0 0 24 24" className={cn("shrink-0", className)} aria-hidden>
      {lit && (
        <defs>
          <linearGradient id={`${id}-outer`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#fb923c" />
            <stop offset="1" stopColor="#ea580c" />
          </linearGradient>
          <linearGradient id={`${id}-core`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#fef08a" />
            <stop offset="1" stopColor="#facc15" />
          </linearGradient>
        </defs>
      )}
      <path
        d="M12 3q1 4 4 6.5t3 5.5a1 1 0 0 1-14 0 5 5 0 0 1 1-3 1 1 0 0 0 5 0c0-2-1.5-3-1.5-5q0-2 2.5-4"
        fill={lit ? `url(#${id}-outer)` : "currentColor"}
        fillOpacity={lit ? 1 : 0.55}
      />
      {lit && (
        <path
          d="M12 12.5c1.6 1.7 2.8 3.1 2.8 4.8a2.8 2.8 0 0 1-5.6 0c0-1.7 1.2-3.1 2.8-4.8z"
          fill={`url(#${id}-core)`}
        />
      )}
    </svg>
  );
}

/** Streak button for the header: the count, and a card with this week and the next mark. */
export function StreakButton() {
  const { data, isPending, isError } = useStats();
  const [open, setOpen] = useState(false);

  if (isPending) return <Skeleton className="h-9 w-14 rounded-full" />;
  if (isError) return null;

  const lit = data.studied_today;
  const streak = data.streak_days;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Ofensiva: ${plural(streak, "dia", "dias")}`}
          className={cn(
            "flex h-9 items-center gap-1 rounded-full border px-2.5 text-sm font-bold tabular-nums transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
            lit
              ? "border-orange-500/40 bg-orange-500/10 text-orange-700 hover:bg-orange-500/15 dark:text-orange-400"
              : "text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
        >
          <FlameMark lit={lit} className="size-4.5" />
          {streak}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="Ofensiva" className="w-[min(20rem,calc(100vw-1rem))]">
        <StreakCard data={data} onNavigate={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

function StreakCard({ data, onNavigate }: { data: StudyStats; onNavigate: () => void }) {
  const lit = data.studied_today;
  const streak = data.streak_days;
  const message = streakMessage(data);
  const week = currentWeek(data);

  return (
    <div className="grid gap-4">
      <div className="flex items-center gap-3">
        <FlameMark
          lit={lit}
          className={cn(
            "size-14 text-muted-foreground",
            lit && "origin-bottom motion-safe:animate-[flame-flicker_2.4s_ease-in-out_infinite]",
          )}
        />
        <p className="grid">
          <span
            className={cn(
              "text-4xl leading-none font-extrabold tracking-tight tabular-nums",
              lit ? "text-orange-600 dark:text-orange-400" : "text-muted-foreground",
            )}
          >
            {streak}
          </span>
          <span className="mt-1 text-sm font-semibold">
            {streak === 1 ? "dia de ofensiva" : "dias de ofensiva"}
          </span>
        </p>
      </div>

      <div
        className={cn(
          "rounded-lg p-3",
          message.tone === "lit" && "bg-orange-500/10",
          message.tone === "risk" && "bg-amber-500/10",
          message.tone === "idle" && "bg-muted",
        )}
      >
        <p
          className={cn(
            "text-sm font-semibold",
            message.tone === "lit" && "text-orange-800 dark:text-orange-300",
            message.tone === "risk" && "text-amber-800 dark:text-amber-300",
          )}
        >
          {message.title}
        </p>
        <p className="mt-1 text-xs text-foreground/80">{message.body}</p>
      </div>

      <ol aria-label="Esta semana" className="grid grid-cols-7 gap-1 text-center">
        {week.map((day) => (
          <li key={day.date} className="grid justify-items-center gap-1.5">
            <span className="text-[0.6875rem] font-medium text-muted-foreground" aria-hidden>
              {day.letter}
            </span>
            <span
              aria-hidden
              className={cn(
                "grid size-8 place-items-center rounded-full text-sm font-semibold tabular-nums",
                day.studied && "bg-orange-600 text-white dark:bg-orange-500",
                day.studied &&
                  day.today &&
                  "ring-2 ring-orange-500/40 ring-offset-2 ring-offset-popover",
                !day.studied && day.today && "border-2 border-dashed border-orange-500",
                !day.studied && day.future && "text-muted-foreground",
              )}
            >
              {day.studied ? (
                <Check className="size-4" strokeWidth={3} />
              ) : (
                parseDay(day.date).getDate()
              )}
            </span>
            <span className="sr-only">
              {dayLabel.format(parseDay(day.date))}
              {day.today ? " (hoje)" : ""}:{" "}
              {day.studied ? "com estudo" : day.future ? "ainda não chegou" : "sem estudo"}
            </span>
          </li>
        ))}
      </ol>

      {data.longest_streak_days > 0 && (
        <p className="text-xs text-muted-foreground">
          Recorde: {plural(Math.max(data.longest_streak_days, streak), "dia", "dias")}
        </p>
      )}

      <Button asChild variant="secondary" className="w-full">
        <Link href="/#jornada" onClick={onNavigate}>
          Ver minha jornada <ArrowRight className="size-4" aria-hidden />
        </Link>
      </Button>
    </div>
  );
}
