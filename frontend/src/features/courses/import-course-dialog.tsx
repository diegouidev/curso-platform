"use client";

import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import type { BundleImportResult } from "@/features/bundles/api";
import { ImportBundleForm } from "@/features/bundles/import-bundle-form";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

import { ImportCourseForm } from "./import-course-form";

type Props = {
  /** Controlled mode: the parent opens it from its own buttons (see the dashboard). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

export function ImportCourseDialog({ open: controlledOpen, onOpenChange }: Props) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const controlled = controlledOpen !== undefined;
  const open = controlled ? controlledOpen : uncontrolledOpen;
  const setOpen = onOpenChange ?? setUncontrolledOpen;
  const router = useRouter();
  const [mode, setMode] = useState<"course" | "bundle">("course");

  const onImported = useCallback(
    (courseId: number) => {
      toast.success("Curso importado.");
      setOpen(false);
      router.push(`/courses/${courseId}`);
    },
    [router, setOpen],
  );

  const onBundleImported = useCallback(
    (result: BundleImportResult) => {
      const total = result.created + result.attached;
      toast.success(total === 1 ? "Pacote com 1 curso." : `Pacote com ${total} cursos.`, {
        description: "Os cursos são importados um de cada vez; acompanhe na página do pacote.",
      });
      if (result.loose_videos) {
        toast.info(
          result.loose_videos === 1
            ? "1 vídeo solto na pasta do pacote ficou de fora."
            : `${result.loose_videos} vídeos soltos na pasta do pacote ficaram de fora.`,
          { description: "Só as subpastas viram cursos." },
        );
      }
      if (result.duplicate_course_id) {
        const courseId = result.duplicate_course_id;
        toast("Esta pasta já tinha sido importada como um curso só.", {
          description: "Se não precisar mais dele, arquive o curso antigo.",
          duration: 15_000,
          action: { label: "Abrir", onClick: () => router.push(`/courses/${courseId}`) },
        });
      }
      setOpen(false);
      router.push(`/bundles/${result.bundle.id}`);
    },
    [router, setOpen],
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {!controlled && (
        <DialogTrigger asChild>
          <Button>
            <Plus className="size-4" /> Importar curso
          </Button>
        </DialogTrigger>
      )}
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Importar do Google Drive</DialogTitle>
          <DialogDescription>
            {mode === "course"
              ? "Cole o link da pasta principal do curso. Nada é alterado no Drive."
              : "Cole o link da pasta com os cursos da escola. Nada é alterado no Drive."}
          </DialogDescription>
        </DialogHeader>
        <div
          role="radiogroup"
          aria-label="O que importar"
          className="grid grid-cols-2 rounded-lg border bg-muted/40 p-0.5 text-sm"
        >
          {(
            [
              { value: "course", label: "Um curso" },
              { value: "bundle", label: "Pacote de cursos" },
            ] as const
          ).map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={mode === option.value}
              onClick={() => setMode(option.value)}
              className={cn(
                "h-9 rounded-md text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:h-10",
                mode === option.value && "bg-background font-medium text-foreground shadow-xs",
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
        {/* Remount on open so a finished import doesn't linger. */}
        {open &&
          (mode === "course" ? (
            <ImportCourseForm key="course" onImported={onImported} autoFocus />
          ) : (
            <ImportBundleForm key="bundle" onImported={onBundleImported} autoFocus />
          ))}
      </DialogContent>
    </Dialog>
  );
}
