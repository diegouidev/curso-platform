import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Clock,
  CloudOff,
  Hourglass,
  Loader2,
  PlayCircle,
} from "lucide-react";
import Link from "next/link";

import { Progress } from "@/components/ui/progress";
import { isJobActive, type Course } from "@/features/courses/api";
import { formatDuration, plural } from "@/lib/format";
import { cn } from "@/lib/utils";

type State = "queued" | "importing" | "error" | "lost" | "done" | "started" | "new";

function courseState(course: Course): State {
  if (course.folder_access_lost_at) return "lost";
  if (isJobActive(course.latest_job) && !course.last_imported_at) return "importing";
  if (course.queued) return "queued";
  if (!course.last_imported_at && course.latest_job?.status === "error") return "error";
  const { lessons_total: total, lessons_completed: done } = course.progress;
  if (total > 0 && done === total) return "done";
  return done > 0 ? "started" : "new";
}

/** The chip in the corner of the cover: where the course stands. */
function StateChip({ course }: { course: Course }) {
  const state = courseState(course);
  const chip = "flex h-6 items-center gap-1 rounded-md px-2 text-xs font-semibold";
  switch (state) {
    case "queued":
      return (
        <span className={cn(chip, "bg-background/90 text-muted-foreground")}>
          <Hourglass className="size-3" aria-hidden /> Na fila
        </span>
      );
    case "importing":
      return (
        <span className={cn(chip, "bg-background/90 text-foreground")}>
          <Loader2 className="size-3 animate-spin" aria-hidden /> Importando
        </span>
      );
    case "error":
      return (
        <span className={cn(chip, "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200")}>
          <AlertTriangle className="size-3" aria-hidden /> Erro
        </span>
      );
    case "lost":
      return (
        <span
          className={cn(chip, "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200")}
        >
          <CloudOff className="size-3" aria-hidden /> Sem acesso
        </span>
      );
    case "done":
      return (
        <span
          className={cn(
            chip,
            "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
          )}
        >
          <CheckCircle2 className="size-3" aria-hidden /> Concluído
        </span>
      );
    case "started":
      return (
        <span className={cn(chip, "bg-background/90 text-foreground tabular-nums")}>
          {course.progress.percent}%
        </span>
      );
    default:
      return null;
  }
}

function Meta({ course }: { course: Course }) {
  const { progress } = course;
  if (!course.last_imported_at && !progress.lessons_total) {
    return <span className="text-xs text-muted-foreground">Aulas aparecem quando importar</span>;
  }
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <span className="flex items-center gap-1">
        <PlayCircle className="size-3.5" aria-hidden />
        {plural(progress.lessons_total, "aula", "aulas")}
      </span>
      {progress.has_durations && (
        <span className="flex items-center gap-1">
          <Clock className="size-3.5" aria-hidden />
          {formatDuration(progress.duration_total_seconds)}
        </span>
      )}
    </span>
  );
}

function Cover({ course, fallback }: { course: Course; fallback: string | null }) {
  const src = course.thumbnail_url ?? fallback;
  return (
    <div className="relative grid aspect-video place-items-center overflow-hidden bg-gradient-to-br from-muted to-muted/40">
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- local uploads, no optimizer needed
        <img
          src={src}
          alt=""
          className={cn(
            "absolute inset-0 size-full object-cover",
            !course.thumbnail_url && "opacity-35",
          )}
        />
      ) : (
        <BookOpen className="size-9 text-muted-foreground/50" aria-hidden />
      )}
      {!course.thumbnail_url && (
        // Without its own cover the title stands in, over the bundle's (faded) cover.
        <span className="absolute inset-x-4 line-clamp-3 text-center text-base leading-tight font-semibold text-foreground/80">
          {course.title}
        </span>
      )}
    </div>
  );
}

/** A course of the bundle in the grid: number, state, cover, title, size, call to action. */
export function BundleCourseCard({
  course,
  number,
  fallbackCover,
}: {
  course: Course;
  number: number;
  fallbackCover: string | null;
}) {
  const started = course.progress.lessons_completed > 0;
  return (
    <Link
      href={`/courses/${course.id}`}
      className="group flex flex-col overflow-hidden rounded-xl border bg-card outline-none hover:border-foreground/20 focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="relative">
        <Cover course={course} fallback={fallbackCover} />
        <span className="absolute top-3 left-3 flex items-center gap-1.5">
          <span className="flex h-6 items-center rounded-md bg-background/90 px-2 text-xs font-semibold tabular-nums">
            #{number}
          </span>
          <StateChip course={course} />
        </span>
        {course.progress.lessons_total > 0 && started && (
          <Progress
            value={course.progress.percent}
            className="absolute inset-x-0 bottom-0 h-1 rounded-none bg-transparent [&>*]:bg-emerald-500"
            aria-label={`${course.progress.percent}% concluído`}
          />
        )}
      </div>
      <div className="flex flex-1 flex-col gap-2 p-4">
        <h3 className="line-clamp-2 leading-snug font-medium group-hover:underline">
          {course.title}
        </h3>
        <div className="mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <Meta course={course} />
          {course.progress.lessons_total > 0 && (
            <span className="flex items-center text-sm font-semibold text-emerald-700 dark:text-emerald-400">
              {started ? "Continuar" : "Assistir"}
              <ChevronRight className="size-4" aria-hidden />
            </span>
          )}
        </div>
      </div>
    </Link>
  );
}

/** The same course as a compact row (list view). */
export function BundleCourseRow({ course, number }: { course: Course; number: number }) {
  const { progress } = course;
  return (
    <li>
      <Link
        href={`/courses/${course.id}`}
        className="flex min-h-16 items-center gap-3 px-4 py-3 outline-none hover:bg-muted/60 focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <span className="w-8 shrink-0 text-sm font-semibold text-muted-foreground tabular-nums">
          #{number}
        </span>
        <span className="grid min-w-0 flex-1 gap-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate font-medium">{course.title}</span>
            <StateChip course={course} />
          </span>
          <Meta course={course} />
        </span>
        {progress.lessons_total > 0 && (
          <span className="hidden w-32 shrink-0 items-center gap-2 sm:flex">
            <Progress
              value={progress.percent}
              className="h-1.5 flex-1"
              aria-label={`${progress.percent}% concluído`}
            />
            <span className="w-9 text-right text-xs text-muted-foreground tabular-nums">
              {progress.percent}%
            </span>
          </span>
        )}
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </Link>
    </li>
  );
}
