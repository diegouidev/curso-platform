import { Layers, Loader2 } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { formatDuration, plural } from "@/lib/format";

import type { Bundle } from "./api";

/** A bundle on the dashboard: one card instead of one per course. */
export function BundleCard({ bundle }: { bundle: Bundle }) {
  const { progress } = bundle;
  const importing = bundle.running || bundle.courses_imported < bundle.courses_count;

  return (
    <Link
      href={`/bundles/${bundle.id}`}
      className="group flex flex-col overflow-hidden rounded-xl border bg-card transition-colors outline-none hover:border-foreground/20 focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="relative grid aspect-video place-items-center bg-gradient-to-br from-muted to-muted/40">
        {bundle.thumbnail_url ? (
          // eslint-disable-next-line @next/next/no-img-element -- local uploads, no optimizer needed
          <img
            src={bundle.thumbnail_url}
            alt=""
            className="absolute inset-0 size-full object-cover"
          />
        ) : (
          <Layers className="size-10 text-muted-foreground/60" aria-hidden />
        )}
        <Badge variant="secondary" className="absolute top-3 left-3 gap-1">
          <Layers className="size-3" aria-hidden /> Pacote ·{" "}
          {plural(bundle.courses_count, "curso", "cursos")}
        </Badge>
        {bundle.running && (
          <Badge variant="secondary" className="absolute top-3 right-3 gap-1">
            <Loader2 className="size-3 animate-spin" aria-hidden /> Importando
          </Badge>
        )}
        {bundle.is_archived && (
          <Badge variant="outline" className="absolute top-3 right-3 bg-background/80">
            Arquivado
          </Badge>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-3 p-4">
        <h3 className="line-clamp-2 leading-snug font-medium group-hover:underline">
          {bundle.title}
        </h3>
        <div className="mt-auto grid gap-2">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>
              {progress.lessons_total
                ? `${progress.lessons_completed} de ${progress.lessons_total} aulas`
                : importing
                  ? "Lendo o Drive…"
                  : "Nenhuma aula"}
            </span>
            <span className="font-medium text-foreground tabular-nums">{progress.percent}%</span>
          </div>
          <Progress value={progress.percent} aria-label={`${progress.percent}% concluído`} />
          <p className="text-xs text-muted-foreground">
            {importing
              ? `${bundle.courses_imported} de ${bundle.courses_count} cursos importados`
              : progress.has_durations
                ? `${formatDuration(progress.duration_total_seconds)} de conteúdo`
                : plural(bundle.courses_count, "curso", "cursos")}
          </p>
        </div>
      </div>
    </Link>
  );
}
