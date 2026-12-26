"use client";

import { useQueryClient } from "@tanstack/react-query";
import { FolderCheck, FolderSync, FolderX, Loader2, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { GOOGLE_ERROR_MESSAGES } from "@/features/google/api";
import { ApiError } from "@/lib/api/client";
import { formatRelative } from "@/lib/format";

import {
  courseKeys,
  describeAccessCheck,
  isJobActive,
  useCheckAccess,
  useCourses,
  useImportJob,
  useRelinkCourse,
  useSyncCourse,
  type AccessCheck,
  type Course,
  type CourseDetail,
} from "./api";
import { ImportError } from "./import-course-form";
import { ImportJobProgress } from "./import-job-progress";

function errorMessage(error: Error): string {
  return (
    (error instanceof ApiError && error.code && GOOGLE_ERROR_MESSAGES[error.code]) || error.message
  );
}

/** "Trocar pasta do Drive": for when the course's link changed (the old folder was removed,
 * moved or shared again). Lessons are matched by name and folders, keeping their progress. */
export function RelinkCourseDialog({
  course,
  open,
  onOpenChange,
}: {
  course: CourseDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Trocar pasta do Drive</DialogTitle>
          <DialogDescription>
            Para quando o curso ganhou um link novo. As aulas são reconhecidas pelo nome e pelas
            pastas, então progresso, anotações e marcações continuam nelas.
          </DialogDescription>
        </DialogHeader>
        {open && <RelinkForm course={course} />}
      </DialogContent>
    </Dialog>
  );
}

function RelinkForm({ course }: { course: CourseDetail }) {
  const ids = { folder: useId(), hint: useId(), error: useId() };
  const [folder, setFolder] = useState("");
  const [jobId, setJobId] = useState<number | null>(null);
  const relink = useRelinkCourse(course.id);
  const job = useImportJob(jobId);
  const queryClient = useQueryClient();
  const error = relink.error instanceof ApiError ? relink.error : null;
  // Another import/sync of this course already running: the server would refuse.
  const busyElsewhere = jobId == null && isJobActive(course.latest_job);
  const working = relink.isPending || isJobActive(job.data);
  const done = job.data?.status === "success";
  const finished = job.data && !isJobActive(job.data) ? job.data.status : null;

  // A quick job can end before the course page ever sees it running: refresh it here.
  useEffect(() => {
    if (finished) void queryClient.invalidateQueries({ queryKey: courseKeys.all });
  }, [finished, queryClient]);

  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!folder.trim()) return;
        relink.mutate(folder.trim(), { onSuccess: (started) => setJobId(started.id) });
      }}
    >
      <div className="grid gap-1 rounded-lg border bg-muted/40 px-3 py-2.5 text-sm">
        <span className="text-xs text-muted-foreground">
          {done ? "Pasta anterior" : "Pasta atual"}
        </span>
        <span className="font-medium break-all">{course.drive_name_original || course.title}</span>
        {course.folder_access_lost_at && !done && (
          <span className="text-destructive">
            Não abre mais (notado {formatRelative(course.folder_access_lost_at)}).
          </span>
        )}
      </div>
      <div className="grid gap-2">
        <Label htmlFor={ids.folder}>Link da nova pasta</Label>
        <Input
          id={ids.folder}
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://drive.google.com/drive/folders/…"
          value={folder}
          disabled={working || done}
          onChange={(event) => {
            setFolder(event.target.value);
            setJobId(null);
            relink.reset();
          }}
          aria-invalid={!!error}
          aria-describedby={error ? ids.error : ids.hint}
          className="h-10 sm:h-9"
        />
        {error ? (
          <ImportError id={ids.error} error={error} />
        ) : (
          <p id={ids.hint} className="text-xs text-muted-foreground">
            {busyElsewhere
              ? "Espere a sincronização em andamento terminar."
              : "Aulas que não estiverem na pasta nova continuam na lista como “Fora do Drive”, com o progresso guardado. Se a pasta nova não abrir, nada muda."}
          </p>
        )}
      </div>
      {job.data && <ImportJobProgress job={job.data} />}
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant={done ? "default" : "outline"}>
            {done || working ? "Fechar" : "Cancelar"}
          </Button>
        </DialogClose>
        {!done && (
          <Button type="submit" disabled={!folder.trim() || working || busyElsewhere}>
            {working ? <Loader2 className="animate-spin" /> : <FolderSync />}
            {working ? "Trocando…" : "Trocar pasta"}
          </Button>
        )}
      </DialogFooter>
    </form>
  );
}

/** Course page: its folder no longer opens. */
/** The relink dialog stays with the page (`onRelink`): this notice goes away as soon as the
 * new folder reads, and must not take the dialog showing the result with it. */
export function CourseAccessNotice({
  course,
  onRelink,
}: {
  course: CourseDetail;
  onRelink: () => void;
}) {
  const sync = useSyncCourse(course.id);
  const busy = sync.isPending || isJobActive(course.latest_job);

  return (
    <section
      aria-labelledby="sem-acesso"
      className="grid gap-3 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm"
    >
      <div className="grid gap-1">
        <h2 id="sem-acesso" className="flex items-center gap-2 font-medium">
          <FolderX className="size-4 shrink-0 text-destructive" aria-hidden />A pasta deste curso no
          Drive não abre mais
        </h2>
        <p className="text-muted-foreground">
          Ela foi removida ou deixou de ser compartilhada com a sua conta Google (notado{" "}
          {formatRelative(course.folder_access_lost_at)}). Enquanto isso os vídeos não tocam. Se o
          curso tem um link novo, troque a pasta: o progresso e as anotações continuam.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button className="max-sm:h-10" onClick={onRelink}>
          <FolderSync className="size-4" /> Trocar pasta do Drive
        </Button>
        <Button
          variant="outline"
          className="max-sm:h-10"
          disabled={busy}
          onClick={() =>
            sync.mutate(undefined, { onError: (error) => toast.error(errorMessage(error)) })
          }
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
          Verificar de novo
        </Button>
      </div>
    </section>
  );
}

function useCheckAccessAction() {
  const check = useCheckAccess();
  const run = () =>
    check.mutate(undefined, {
      onSuccess: (result) =>
        result.lost.length
          ? toast.warning(describeAccessCheck(result))
          : toast.success(describeAccessCheck(result)),
      onError: (error) => toast.error(errorMessage(error)),
    });
  return { run, pending: check.isPending, result: check.data };
}

/** Dashboard: courses whose folder no longer opens (archived ones left out). */
export function LostAccessNotice({ courses }: { courses: Course[] }) {
  const lost = courses.filter((course) => !course.is_archived && course.folder_access_lost_at);
  const check = useCheckAccessAction();
  if (!lost.length) return null;

  return (
    <section
      aria-labelledby="sem-acesso-titulo"
      className="grid grid-cols-1 gap-2 rounded-xl border border-destructive/40 bg-destructive/5 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="sem-acesso-titulo" className="flex items-center gap-2 text-sm font-medium">
          <FolderX className="size-4 shrink-0 text-destructive" aria-hidden />
          {lost.length === 1
            ? "1 curso perdeu o acesso à pasta do Drive"
            : `${lost.length} cursos perderam o acesso à pasta do Drive`}
        </h2>
        <Button
          variant="outline"
          size="sm"
          className="max-sm:h-9"
          disabled={check.pending}
          onClick={check.run}
        >
          {check.pending ? <Loader2 className="animate-spin" /> : <RefreshCw />} Verificar agora
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        A pasta foi removida ou deixou de ser compartilhada com a sua conta. Se o curso tem um link
        novo, abra-o e use “Trocar pasta do Drive”.
      </p>
      <ul className="grid grid-cols-1 gap-1 text-sm">
        {lost.map((course) => (
          <li key={course.id}>
            <Link
              href={`/courses/${course.id}`}
              className="inline-block py-1 font-medium break-words underline-offset-4 hover:underline"
            >
              {course.title}
            </Link>{" "}
            <span className="text-muted-foreground">
              · desde {formatRelative(course.folder_access_lost_at)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Settings: check every course folder right now. */
export function FolderAccessCard() {
  const { data: courses } = useCourses();
  const check = useCheckAccessAction();
  const lost = (courses ?? []).filter((course) => course.folder_access_lost_at);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FolderCheck className="size-4" aria-hidden /> Acesso às pastas dos cursos
        </CardTitle>
        <CardDescription>
          Se a pasta de um curso for removida ou deixar de ser compartilhada com a sua conta, o
          curso ganha um aviso no início. A sincronização diária confere isso sozinha; aqui você
          confere agora.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <AccessSummary lost={lost} result={check.result} />
      </CardContent>
      <CardFooter>
        <Button variant="outline" disabled={check.pending} onClick={check.run}>
          {check.pending ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <RefreshCw className="size-4" />
          )}
          Verificar agora
        </Button>
      </CardFooter>
    </Card>
  );
}

function AccessSummary({ lost, result }: { lost: Course[]; result: AccessCheck | undefined }) {
  if (!lost.length) {
    return (
      <p className="text-sm text-muted-foreground" role="status">
        {result ? describeAccessCheck(result) : "Nenhum curso sem acesso à pasta."}
      </p>
    );
  }
  return (
    <div className="grid gap-1.5 text-sm" role="status">
      <p>{lost.length === 1 ? "1 curso sem acesso:" : `${lost.length} cursos sem acesso:`}</p>
      <ul className="grid gap-1">
        {lost.map((course) => (
          <li key={course.id} className="flex items-center gap-2">
            <FolderX className="size-3.5 shrink-0 text-destructive" aria-hidden />
            <Link
              href={`/courses/${course.id}`}
              className="font-medium break-words underline-offset-4 hover:underline"
            >
              {course.title}
            </Link>
            {course.is_archived && <span className="text-muted-foreground">(arquivado)</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
