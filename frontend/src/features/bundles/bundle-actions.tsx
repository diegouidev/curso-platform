"use client";

import {
  Archive,
  ArchiveRestore,
  ImageUp,
  Layers,
  Loader2,
  MoreHorizontal,
  Pencil,
  Trash2,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api/client";

import { useBundleCover, useUpdateBundle, type BundleDetail } from "./api";

const MAX_COVER_BYTES = 5 * 1024 * 1024;

/** "More actions" of the bundle page: edit title/cover/description, archive. */
export function BundleActions({ bundle }: { bundle: BundleDetail }) {
  const [editing, setEditing] = useState(false);
  const update = useUpdateBundle(bundle.id);

  const setArchived = (archived: boolean) =>
    update.mutate(
      { is_archived: archived },
      {
        onSuccess: () =>
          toast.success(archived ? "Pacote e cursos arquivados." : "Pacote de volta à lista.", {
            action: archived
              ? { label: "Desfazer", onClick: () => update.mutate({ is_archived: false }) }
              : undefined,
          }),
        onError: () => toast.error("Não foi possível salvar."),
      },
    );

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Mais ações do pacote"
            className="max-sm:size-10"
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-52">
          <DropdownMenuItem onSelect={() => setEditing(true)}>
            <Pencil /> Editar título, capa e descrição
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setArchived(!bundle.is_archived)}>
            {bundle.is_archived ? <ArchiveRestore /> : <Archive />}
            {bundle.is_archived ? "Desarquivar pacote" : "Arquivar pacote"}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Editar pacote</DialogTitle>
            <DialogDescription>Só muda aqui na plataforma; o Drive fica igual.</DialogDescription>
          </DialogHeader>
          {editing && <EditBundleForm bundle={bundle} onDone={() => setEditing(false)} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

function EditBundleForm({ bundle, onDone }: { bundle: BundleDetail; onDone: () => void }) {
  const update = useUpdateBundle(bundle.id);
  const [title, setTitle] = useState(bundle.title_is_custom ? bundle.title : "");
  const [description, setDescription] = useState(bundle.description);
  const ids = { title: useId(), description: useId(), cover: useId() };

  return (
    <form
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        update.mutate(
          { title, description },
          {
            onSuccess: () => {
              toast.success("Pacote atualizado.");
              onDone();
            },
            onError: () => toast.error("Não foi possível salvar."),
          },
        );
      }}
    >
      <CoverField bundle={bundle} inputId={ids.cover} />
      <div className="grid gap-2">
        <Label htmlFor={ids.title}>Título</Label>
        <Input
          id={ids.title}
          value={title}
          maxLength={255}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={bundle.drive_name_original || bundle.title}
          aria-describedby={`${ids.title}-hint`}
          className="h-10 sm:h-9"
        />
        <p id={`${ids.title}-hint`} className="text-xs text-muted-foreground">
          Deixe vazio para usar o nome da pasta no Drive.
        </p>
      </div>
      <div className="grid gap-2">
        <Label htmlFor={ids.description}>Descrição</Label>
        <textarea
          id={ids.description}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          rows={3}
          placeholder="De que escola é, o que tem no pacote…"
          className="w-full resize-y rounded-lg border border-input bg-transparent px-2.5 py-2 text-base outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 sm:text-sm dark:bg-input/30"
        />
      </div>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancelar
          </Button>
        </DialogClose>
        <Button type="submit" disabled={update.isPending}>
          {update.isPending && <Loader2 className="animate-spin" />} Salvar
        </Button>
      </DialogFooter>
    </form>
  );
}

function CoverField({ bundle, inputId }: { bundle: BundleDetail; inputId: string }) {
  const { upload, remove } = useBundleCover(bundle.id);
  const fileInput = useRef<HTMLInputElement>(null);
  const busy = upload.isPending || remove.isPending;

  const onFile = (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_COVER_BYTES) {
      toast.error("A imagem precisa ter no máximo 5 MB.");
      return;
    }
    upload.mutate(file, {
      onSuccess: () => toast.success("Capa atualizada."),
      onError: (error) =>
        toast.error(error instanceof ApiError ? error.message : "Não foi possível enviar a capa."),
    });
  };

  return (
    <div className="grid gap-2">
      <Label htmlFor={inputId}>Capa ou logo</Label>
      <div className="flex flex-wrap items-center gap-4">
        <div className="relative grid size-20 shrink-0 place-items-center overflow-hidden rounded-xl border bg-muted">
          {bundle.thumbnail_url ? (
            // eslint-disable-next-line @next/next/no-img-element -- local uploads, no optimizer needed
            <img
              src={bundle.thumbnail_url}
              alt=""
              className="absolute inset-0 size-full object-cover"
            />
          ) : (
            <Layers className="size-6 text-muted-foreground/60" aria-hidden />
          )}
          {busy && (
            <span className="absolute inset-0 grid place-items-center bg-background/60">
              <Loader2 className="size-5 animate-spin" aria-hidden />
            </span>
          )}
        </div>
        <div className="grid gap-2">
          <input
            ref={fileInput}
            id={inputId}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            className="sr-only"
            onChange={(event) => {
              onFile(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => fileInput.current?.click()}
          >
            <ImageUp /> {bundle.thumbnail_url ? "Trocar imagem" : "Enviar imagem"}
          </Button>
          {bundle.thumbnail_url && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() =>
                remove.mutate(undefined, {
                  onError: () => toast.error("Não foi possível remover a capa."),
                })
              }
            >
              <Trash2 /> Remover
            </Button>
          )}
          <p className="text-xs text-muted-foreground">
            Aparece no pacote e atrás dos cursos que não têm capa própria.
          </p>
        </div>
      </div>
    </div>
  );
}
