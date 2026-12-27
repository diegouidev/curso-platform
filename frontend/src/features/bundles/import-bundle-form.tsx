"use client";

import { FolderInput, Loader2 } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ImportError } from "@/features/courses/import-course-form";
import { ApiError } from "@/lib/api/client";

import { useImportBundle, type BundleImportResult } from "./api";

type Props = {
  onImported: (result: BundleImportResult) => void;
  disabled?: boolean;
  autoFocus?: boolean;
};

/** A folder of courses: each sub-folder becomes a course of the bundle. */
export function ImportBundleForm({ onImported, disabled, autoFocus }: Props) {
  const ids = { folder: useId(), clean: useId(), error: useId(), hint: useId() };
  const [folder, setFolder] = useState("");
  const [cleanTitles, setCleanTitles] = useState(true);
  const importBundle = useImportBundle();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!folder.trim()) return;
    importBundle.mutate(
      { folder: folder.trim(), clean_titles: cleanTitles },
      { onSuccess: onImported },
    );
  };

  const error = importBundle.error instanceof ApiError ? importBundle.error : null;
  const busy = importBundle.isPending || importBundle.isSuccess;

  return (
    <form onSubmit={submit} noValidate className="grid gap-4">
      <div className="grid gap-2">
        <Label htmlFor={ids.folder}>Link da pasta do pacote no Google Drive</Label>
        <Input
          id={ids.folder}
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://drive.google.com/drive/folders/…"
          value={folder}
          onChange={(event) => {
            setFolder(event.target.value);
            importBundle.reset();
          }}
          disabled={disabled || busy}
          autoFocus={autoFocus}
          aria-invalid={!!error}
          aria-describedby={error ? ids.error : ids.hint}
          className="h-10 sm:h-9"
        />
        {error ? (
          <ImportError id={ids.error} error={error} />
        ) : (
          <p id={ids.hint} className="text-sm text-muted-foreground">
            Cada subpasta vira um curso do pacote, e dentro de cada curso as subpastas viram
            módulos. Os cursos são importados um de cada vez; você já pode abrir o pacote enquanto
            isso.
          </p>
        )}
      </div>

      <div className="flex items-start gap-2">
        <Checkbox
          id={ids.clean}
          checked={cleanTitles}
          onCheckedChange={(value) => setCleanTitles(value === true)}
          disabled={disabled || busy}
          className="mt-0.5"
        />
        <div className="grid gap-0.5">
          <Label htmlFor={ids.clean} className="font-normal">
            Limpar títulos
          </Label>
          <p className="text-xs text-muted-foreground">
            Remove extensões, underscores e números de prefixo repetidos dos nomes das pastas e dos
            vídeos.
          </p>
        </div>
      </div>

      <Button
        type="submit"
        className="w-full sm:w-auto sm:justify-self-start"
        disabled={disabled || !folder.trim() || busy}
      >
        {busy ? <Loader2 className="size-4 animate-spin" /> : <FolderInput className="size-4" />}
        {busy ? "Lendo o pacote…" : "Importar pacote"}
      </Button>
    </form>
  );
}
