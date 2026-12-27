"use client";

import {
  AlertTriangle,
  ArrowLeft,
  ExternalLink,
  LayoutGrid,
  Layers,
  List,
  Loader2,
  RefreshCw,
  Search,
  SearchX,
} from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { BundleActions } from "@/features/bundles/bundle-actions";
import { BundleCourseCard, BundleCourseRow } from "@/features/bundles/bundle-course-card";
import { isBundleBusy, useBundle, useSyncBundle, type BundleDetail } from "@/features/bundles/api";
import { isJobActive } from "@/features/courses/api";
import { ImportJobProgress } from "@/features/courses/import-job-progress";
import { GOOGLE_ERROR_MESSAGES } from "@/features/google/api";
import { ApiError } from "@/lib/api/client";
import { formatDuration, formatRelative, plural } from "@/lib/format";
import { cn } from "@/lib/utils";

const VIEW_KEY = "bundle:view";

export default function BundlePage() {
  const id = Number(useParams<{ id: string }>().id);
  const { data: bundle, isPending, error, refetch } = useBundle(id);

  useEffect(() => {
    if (bundle) document.title = `${bundle.title} · Estudos`;
  }, [bundle]);

  if (isPending) return <BundleSkeleton />;
  if (error) {
    const notFound = error instanceof ApiError && error.status === 404;
    return (
      <Card>
        <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
          <AlertTriangle className="size-6 text-muted-foreground" aria-hidden />
          <p>{notFound ? "Pacote não encontrado." : "Não foi possível carregar o pacote."}</p>
          {notFound ? (
            <Button asChild variant="outline">
              <Link href="/">Voltar para os cursos</Link>
            </Button>
          ) : (
            <Button variant="outline" onClick={() => void refetch()}>
              Tentar de novo
            </Button>
          )}
        </CardContent>
      </Card>
    );
  }
  return <BundleView bundle={bundle} />;
}

/** Grid or list, remembered in this browser. */
function useView(): ["grid" | "list", (view: "grid" | "list") => void] {
  const [view, setView] = useState<"grid" | "list">("grid");
  useEffect(() => {
    try {
      if (window.localStorage.getItem(VIEW_KEY) === "list") setView("list");
    } catch {
      // Storage blocked: grid.
    }
  }, []);
  const update = (next: "grid" | "list") => {
    setView(next);
    try {
      window.localStorage.setItem(VIEW_KEY, next);
    } catch {
      // ignore
    }
  };
  return [view, update];
}

const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

function BundleView({ bundle }: { bundle: BundleDetail }) {
  const [query, setQuery] = useState("");
  const [view, setView] = useView();
  const searchId = useId();
  const { progress } = bundle;
  const terms = fold(query).split(/\s+/).filter(Boolean);
  const numbered = bundle.courses.map((course, index) => ({ course, number: index + 1 }));
  const shown = numbered.filter(({ course }) =>
    terms.every((term) => fold(`${course.title} ${course.description}`).includes(term)),
  );

  return (
    <div className="grid grid-cols-1 gap-6">
      <Link
        href="/"
        className="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Voltar para os cursos
      </Link>

      <header className="grid grid-cols-1 gap-5 rounded-xl border bg-card p-4 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <div className="relative grid size-16 shrink-0 place-items-center overflow-hidden rounded-xl border bg-muted sm:size-20">
            {bundle.thumbnail_url ? (
              // eslint-disable-next-line @next/next/no-img-element -- local uploads, no optimizer needed
              <img
                src={bundle.thumbnail_url}
                alt=""
                className="absolute inset-0 size-full object-cover"
              />
            ) : (
              <Layers className="size-7 text-muted-foreground/60" aria-hidden />
            )}
          </div>
          <div className="grid min-w-0 flex-1 gap-1.5">
            <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span className="rounded-md bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                Pacote
              </span>
              {bundle.last_synced_at && (
                <span>sincronizado {formatRelative(bundle.last_synced_at)}</span>
              )}
            </p>
            <h1 className="text-xl font-semibold tracking-tight text-balance sm:text-2xl">
              {bundle.title}
            </h1>
            {bundle.description && (
              <p className="max-w-prose text-muted-foreground">{bundle.description}</p>
            )}
            <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
              <span>
                <strong className="font-semibold text-foreground">{bundle.courses_count}</strong>{" "}
                {bundle.courses_count === 1 ? "curso" : "cursos"}
              </span>
              <span>
                <strong className="font-semibold text-foreground">{progress.lessons_total}</strong>{" "}
                {progress.lessons_total === 1 ? "aula" : "aulas"}
              </span>
              {progress.has_durations && (
                <span>
                  <strong className="font-semibold text-foreground">
                    {formatDuration(progress.duration_total_seconds)}
                  </strong>{" "}
                  de conteúdo
                </span>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
            <SyncButton bundle={bundle} />
            <Button asChild variant="ghost" className="max-sm:h-10">
              <a href={bundle.drive_url} target="_blank" rel="noreferrer">
                <ExternalLink className="size-4" />{" "}
                <span className="max-sm:sr-only">Abrir no </span>
                Drive
              </a>
            </Button>
            <div className="ml-auto sm:ml-0">
              <BundleActions bundle={bundle} />
            </div>
          </div>
        </div>
        {progress.lessons_total > 0 && (
          <div className="grid gap-1.5">
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <span className="text-muted-foreground">
                {progress.lessons_completed} de {progress.lessons_total} aulas concluídas
              </span>
              <span className="font-semibold tabular-nums">{progress.percent}%</span>
            </div>
            <Progress
              value={progress.percent}
              aria-label={`${progress.percent}% do pacote concluído`}
            />
          </div>
        )}
      </header>

      <RunStatus bundle={bundle} />

      <div className="relative">
        <Search
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <label htmlFor={searchId} className="sr-only">
          Buscar curso do pacote
        </label>
        <Input
          id={searchId}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Buscar curso do pacote pelo título…"
          className="h-11 pl-9"
        />
      </div>

      <section aria-labelledby="cursos-do-pacote" className="grid grid-cols-1 gap-4">
        <div className="flex items-center justify-between gap-3">
          <h2 id="cursos-do-pacote" className="text-sm text-muted-foreground">
            {query.trim()
              ? `${plural(shown.length, "curso encontrado", "cursos encontrados")}`
              : `Todos os ${plural(bundle.courses_count, "curso", "cursos")} deste pacote:`}
          </h2>
          <div role="radiogroup" aria-label="Exibição" className="flex rounded-lg border p-0.5">
            {(
              [
                { value: "list", label: "Lista", icon: List },
                { value: "grid", label: "Grade", icon: LayoutGrid },
              ] as const
            ).map(({ value, label, icon: Icon }) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={view === value}
                aria-label={label}
                title={label}
                onClick={() => setView(value)}
                className={cn(
                  "grid size-8 place-items-center rounded-md text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:size-9",
                  view === value && "bg-muted text-foreground",
                )}
              >
                <Icon className="size-4" aria-hidden />
              </button>
            ))}
          </div>
        </div>

        {shown.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed py-10 text-center text-sm text-muted-foreground">
            <SearchX className="size-5" aria-hidden />
            Nenhum curso do pacote com “{query.trim()}”.
          </div>
        ) : view === "grid" ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {shown.map(({ course, number }) => (
              <BundleCourseCard
                key={course.id}
                course={course}
                number={number}
                fallbackCover={bundle.thumbnail_url}
              />
            ))}
          </div>
        ) : (
          <ul className="grid grid-cols-1 divide-y overflow-hidden rounded-xl border bg-card">
            {shown.map(({ course, number }) => (
              <BundleCourseRow key={course.id} course={course} number={number} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** While the courses are imported one after another: how far it got, and the current one. */
function RunStatus({ bundle }: { bundle: BundleDetail }) {
  if (!isBundleBusy(bundle)) return null;
  const current = bundle.courses.find((course) => isJobActive(course.latest_job));
  return (
    <section
      aria-live="polite"
      aria-label="Importação do pacote"
      className="grid grid-cols-1 gap-3 rounded-xl border bg-card p-4"
    >
      <p className="flex items-center gap-2 text-sm font-medium">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        Importando os cursos do pacote: {bundle.courses_imported} de {bundle.courses_count} prontos
      </p>
      {current?.latest_job && (
        <div className="grid gap-1.5">
          <p className="truncate text-xs text-muted-foreground">Agora: {current.title}</p>
          <ImportJobProgress job={current.latest_job} />
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Pode navegar à vontade: os cursos prontos já podem ser assistidos.
      </p>
    </section>
  );
}

function SyncButton({ bundle }: { bundle: BundleDetail }) {
  const sync = useSyncBundle(bundle.id);
  const busy = isBundleBusy(bundle) || sync.isPending;
  return (
    <Button
      variant="outline"
      disabled={busy}
      className="max-sm:h-10"
      onClick={() =>
        sync.mutate(undefined, {
          onSuccess: () => toast.success("Sincronizando o pacote: um curso de cada vez."),
          onError: (error) =>
            toast.error(
              (error instanceof ApiError && error.code && GOOGLE_ERROR_MESSAGES[error.code]) ||
                error.message,
            ),
        })
      }
    >
      {busy ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
      {busy ? "Sincronizando…" : "Sincronizar pacote"}
    </Button>
  );
}

function BundleSkeleton() {
  return (
    <div className="grid gap-6" aria-busy="true" aria-label="Carregando pacote">
      <Skeleton className="h-4 w-40" />
      <Skeleton className="h-40 w-full rounded-xl" />
      <Skeleton className="h-11 w-full rounded-lg" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 3 }, (_, index) => (
          <Skeleton key={index} className="h-64 rounded-xl" />
        ))}
      </div>
    </div>
  );
}
