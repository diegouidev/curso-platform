"use client";

import { AlertTriangle, FolderOpen, Plus, SearchX } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useBundles } from "@/features/bundles/api";
import { BundleCard } from "@/features/bundles/bundle-card";
import { useCourses } from "@/features/courses/api";
import { CourseCard } from "@/features/courses/course-card";
import {
  CourseFilters,
  applyCourseFilter,
  useCourseFilter,
} from "@/features/courses/course-filters";
import { LostAccessNotice } from "@/features/courses/folder-access";
import { ImportCourseDialog } from "@/features/courses/import-course-dialog";
import { NewLessonsNotice } from "@/features/courses/new-lessons";
import { useGoogleStatus } from "@/features/google/api";
import { ContinueCard } from "@/features/lessons/continue-card";
import { ReviewDueBanner } from "@/features/review/review-due-banner";
import { StatsRow } from "@/features/stats/stats-row";
import { StudyCalendarSection } from "@/features/stats/study-calendar";

export default function DashboardPage() {
  const { user } = useAuth();
  const courses = useCourses();
  const bundles = useBundles();
  const google = useGoogleStatus();
  // A bundle's courses live on its page: the dashboard shows the bundle as one card.
  const standalone = courses.data?.filter((course) => !course.bundle) ?? [];
  const active = standalone.filter((course) => !course.is_archived);
  const archived = standalone.filter((course) => course.is_archived);
  const activeBundles = bundles.data?.filter((bundle) => !bundle.is_archived) ?? [];
  const archivedBundles = bundles.data?.filter((bundle) => bundle.is_archived) ?? [];
  const [filter, setFilter] = useCourseFilter();
  const shown = applyCourseFilter(active, filter);
  const shownBundles = applyCourseFilter(activeBundles, filter);
  const activeCount = active.length + activeBundles.length;
  const archivedCount = archived.length + archivedBundles.length;
  const canImport = google.data?.connected && !google.data.needs_reconnect;
  // One dialog for both buttons, mounted outside the empty state: the first import makes the
  // empty state disappear, and the dialog must survive that to open the new course.
  const [importOpen, setImportOpen] = useState(false);
  const importButton = (
    <Button onClick={() => setImportOpen(true)} className="max-sm:h-10">
      <Plus className="size-4" /> Importar curso
    </Button>
  );

  return (
    <div className="grid grid-cols-1 gap-6 sm:gap-8">
      <header className="flex flex-wrap items-end justify-between gap-3 sm:gap-4">
        <div className="grid gap-1">
          <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">
            Olá, {user?.username}
          </h1>
          <p className="text-sm text-muted-foreground sm:text-base">
            Seus cursos e o quanto já avançou em cada um.
          </p>
        </div>
        {canImport && !!courses.data?.length && importButton}
      </header>

      {courses.isPending ? (
        <CourseGridSkeleton />
      ) : courses.isError ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
            <AlertTriangle className="size-6 text-destructive" aria-hidden />
            <p>Não foi possível carregar seus cursos.</p>
            <Button variant="outline" onClick={() => void courses.refetch()}>
              Tentar de novo
            </Button>
          </CardContent>
        </Card>
      ) : courses.data.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <span className="grid size-12 place-items-center rounded-full bg-muted">
              <FolderOpen className="size-6 text-muted-foreground" aria-hidden />
            </span>
            <h2 className="text-lg font-medium">Nenhum curso ainda</h2>
            <p className="max-w-sm text-sm text-muted-foreground">
              {canImport
                ? "Importe a pasta de um curso do Google Drive para começar."
                : "Conecte sua conta Google e importe a pasta de um curso para começar."}
            </p>
            {canImport ? (
              importButton
            ) : (
              <Button asChild>
                <Link href="/setup">Configurar agora</Link>
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <>
          <LostAccessNotice courses={courses.data} />
          <NewLessonsNotice courses={courses.data} />
          <ContinueCard />
          <ReviewDueBanner />
          <StatsRow />
          <section aria-labelledby="cursos" className="grid grid-cols-1 gap-4">
            <h2 id="cursos" className="text-base font-semibold">
              Cursos
            </h2>
            {activeCount > 1 && (
              <CourseFilters
                courses={[...activeBundles, ...active]}
                filter={filter}
                onChange={setFilter}
              />
            )}
            {shown.length + shownBundles.length > 0 ? (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {shownBundles.map((bundle) => (
                  <BundleCard key={`bundle-${bundle.id}`} bundle={bundle} />
                ))}
                {shown.map((course) => (
                  <CourseCard key={course.id} course={course} />
                ))}
              </div>
            ) : (
              activeCount > 0 && (
                <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed py-10 text-center text-sm text-muted-foreground">
                  <SearchX className="size-5" aria-hidden />
                  Nenhum curso com esse filtro.
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setFilter({ status: "all", tag: null })}
                  >
                    Mostrar todos
                  </Button>
                </div>
              )
            )}
          </section>
          {archivedCount > 0 && (
            <details className="group">
              <summary className="cursor-pointer text-sm font-medium text-muted-foreground hover:text-foreground">
                Arquivados ({archivedCount})
              </summary>
              <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {archivedBundles.map((bundle) => (
                  <BundleCard key={`bundle-${bundle.id}`} bundle={bundle} />
                ))}
                {archived.map((course) => (
                  <CourseCard key={course.id} course={course} />
                ))}
              </div>
            </details>
          )}
          <StudyCalendarSection />
        </>
      )}
      {canImport && <ImportCourseDialog open={importOpen} onOpenChange={setImportOpen} />}
    </div>
  );
}

function CourseGridSkeleton() {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
      {Array.from({ length: 3 }, (_, index) => (
        <div key={index} className="overflow-hidden rounded-xl border">
          <Skeleton className="aspect-video rounded-none" />
          <div className="grid gap-3 p-4">
            <Skeleton className="h-5 w-3/4" />
            <Skeleton className="h-2 w-full" />
          </div>
        </div>
      ))}
    </div>
  );
}
