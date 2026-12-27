"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Eraser, Loader2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { bundleKeys } from "@/features/bundles/api";
import { courseKeys } from "@/features/courses/api";
import { usePreferences, useUpdatePreferences } from "@/features/lessons/api";

const normalize = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");

/**
 * Terms removed from every title that comes from the Drive (a re-uploader's channel name, for
 * one). Saving cleans the titles already there; imports and syncs never bring them back.
 */
export function TitleRemovalsCard() {
  const { data, isPending } = usePreferences();
  const update = useUpdatePreferences();
  const queryClient = useQueryClient();
  const inputId = useId();
  const saved = data?.title_removals ?? "";
  const [draft, setDraft] = useState(saved);
  useEffect(() => setDraft(saved), [saved]);
  const changed = normalize(draft) !== normalize(saved);

  const save = () =>
    update.mutate(
      { title_removals: normalize(draft) },
      {
        onSuccess: () => {
          toast.success(
            normalize(draft)
              ? "Termos salvos e tirados dos títulos."
              : "Lista vazia: nada é removido dos títulos.",
          );
          // Course, module and lesson titles may all have changed.
          void queryClient.invalidateQueries({ queryKey: courseKeys.all });
          void queryClient.invalidateQueries({ queryKey: bundleKeys.all });
          void queryClient.invalidateQueries({ queryKey: ["lessons"] });
        },
        onError: () => toast.error("Não foi possível salvar. Tente de novo."),
      },
    );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Eraser className="size-4" aria-hidden /> Limpar títulos
        </CardTitle>
        <CardDescription>
          Termos tirados de todos os títulos que vêm do Drive (cursos, módulos, seções, aulas e
          materiais), nos que já existem e nas próximas importações. Maiúsculas e acentos não
          importam. Títulos que você editou à mão não mudam.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {isPending ? (
          <Skeleton className="h-28 w-full rounded-lg" />
        ) : (
          <>
            <Label htmlFor={inputId}>Um termo por linha</Label>
            <textarea
              id={inputId}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              rows={4}
              spellCheck={false}
              placeholder={"Catálogo Telegram\n@nomedocanal"}
              className="w-full resize-y rounded-lg border border-input bg-transparent px-2.5 py-2 font-mono text-base outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 sm:text-sm dark:bg-input/30"
            />
            <Button
              className="w-fit max-sm:h-10"
              disabled={!changed || update.isPending}
              onClick={save}
            >
              {update.isPending && <Loader2 className="animate-spin" />} Salvar e aplicar
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}
