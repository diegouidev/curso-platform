import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { courseKeys, isJobActive } from "@/features/courses/api";
import { ApiError, api, apiFetch, unwrap } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";

export type Bundle = components["schemas"]["Bundle"];
export type BundleDetail = components["schemas"]["BundleDetail"];
export type BundleImportResult = components["schemas"]["BundleImportResponse"];

export const bundleKeys = {
  all: ["bundles"] as const,
  detail: (id: number) => ["bundles", id] as const,
};

const POLL_MS = 2000;

/** Courses are still being imported: a run, a course job or courses waiting their turn. */
export function isBundleBusy(bundle: BundleDetail | undefined): boolean {
  if (!bundle) return false;
  return (
    bundle.running ||
    bundle.courses.some((course) => isJobActive(course.latest_job) || course.queued)
  );
}

export function useBundles() {
  return useQuery({
    queryKey: bundleKeys.all,
    queryFn: () => unwrap(api.GET("/api/bundles")),
    refetchInterval: (query) =>
      query.state.data?.some((bundle) => bundle.running) ? POLL_MS * 2 : false,
  });
}

export function useBundle(id: number) {
  return useQuery({
    queryKey: bundleKeys.detail(id),
    queryFn: () => unwrap(api.GET("/api/bundles/{id}", { params: { path: { id } } })),
    // Keep the page fresh while the courses are imported one after another.
    refetchInterval: (query) => (isBundleBusy(query.state.data) ? POLL_MS : false),
  });
}

function useStoreBundle() {
  const queryClient = useQueryClient();
  return (bundle: BundleDetail) => {
    queryClient.setQueryData(bundleKeys.detail(bundle.id), bundle);
    void queryClient.invalidateQueries({ queryKey: bundleKeys.all, exact: true });
    void queryClient.invalidateQueries({ queryKey: courseKeys.all, exact: true });
  };
}

export function useImportBundle() {
  const store = useStoreBundle();
  return useMutation({
    mutationFn: (body: { folder: string; clean_titles: boolean }) =>
      unwrap(api.POST("/api/bundles/import", { body })),
    onSuccess: (result) => store(result.bundle),
  });
}

export function useSyncBundle(id: number) {
  const store = useStoreBundle();
  return useMutation({
    mutationFn: () => unwrap(api.POST("/api/bundles/{id}/sync", { params: { path: { id } } })),
    onSuccess: store,
  });
}

export function useUpdateBundle(id: number) {
  const store = useStoreBundle();
  return useMutation({
    mutationFn: (body: components["schemas"]["PatchedBundleUpdateRequest"]) =>
      unwrap(api.PATCH("/api/bundles/{id}", { params: { path: { id } }, body })),
    onSuccess: store,
  });
}

export function useBundleCover(id: number) {
  const store = useStoreBundle();
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const body = new FormData();
      body.append("file", file);
      const response = await apiFetch(`/api/bundles/${id}/thumbnail`, { method: "PUT", body });
      const data: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new ApiError(response.status, data);
      return data as BundleDetail;
    },
    onSuccess: store,
  });
  const remove = useMutation({
    mutationFn: () =>
      unwrap(api.DELETE("/api/bundles/{id}/thumbnail", { params: { path: { id } } })),
    onSuccess: store,
  });
  return { upload, remove };
}
