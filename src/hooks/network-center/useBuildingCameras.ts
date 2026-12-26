import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type { CameraAlertRepository, CameraEvent, CameraEventCursor, CameraEventPage, CameraRepository, CameraScope } from "@/lib/network-center/cameraContracts";
import { cameraAlertRepositoryFor } from "./useCameraAlerts";
import { demoCameraRepository } from "@/lib/network-center/cameraDemo";
import { supabaseCameraRepository } from "@/lib/network-center/cameraRepository";
import { shouldRetryNetworkCenterQuery } from "@/lib/network-center/retryPolicy";
import type { NetworkCenterMode } from "@/lib/network-center/runtime";
import { NetworkCenterRepositoryError } from "@/lib/network-center/supabaseRepository";

const temporaryCameraErrors = new Set(["PGRST000", "PGRST001", "PGRST002", "PGRST003", "57014"]);
const cameraAccessErrors = new Set(["42501", "PGRST301", "PGRST302", "PGRST303", "28000", "28P01", "CAMERA_SCOPE_MISMATCH"]);
export function isTemporaryCameraError(error: unknown) {
  if (error instanceof NetworkCenterRepositoryError) return !error.code || temporaryCameraErrors.has(error.code);
  return error instanceof Error && ["TypeError", "AbortError", "TimeoutError"].includes(error.name);
}
// Query identity includes actor/org/building/mode. Keep a denial through retries
// and remounts until a current request validates the same scope successfully.
const blockedCameraQueries = new WeakMap<object, Error>();
function cameraQuery(client: QueryClient, key: QueryKey) {
  const { queryHash } = client.defaultQueryOptions({ queryKey: key });
  return client.getQueryCache().get(queryHash);
}
function cameraQueryBlock(client: QueryClient, key: QueryKey) {
  const query = cameraQuery(client, key);
  return query && blockedCameraQueries.get(query);
}
async function readCameraQuery<T>(client: QueryClient, key: QueryKey, signal: AbortSignal, read: () => Promise<T>,
  blocks: (error: unknown) => boolean, complete?: (value: T) => boolean): Promise<T> {
  const query = cameraQuery(client, key);
  if (!query) throw new NetworkCenterRepositoryError("Chưa xác định được phạm vi camera.", { code: "CAMERA_SCOPE_MISMATCH" });
  try {
    const result = await read();
    if (!signal.aborted && (!complete || complete(result))) blockedCameraQueries.delete(query);
    return result;
  } catch (error) {
    if (signal.aborted) throw error;
    if (blocks(error) && !blockedCameraQueries.has(query)) blockedCameraQueries.set(query, error instanceof Error ? error : new Error("Không thể xác minh dữ liệu camera."));
    throw blockedCameraQueries.get(query) ?? error;
  }
}

export interface BuildingCameraScope extends CameraScope {
  actorId: string;
  canView: boolean;
  mode: NetworkCenterMode;
}

export const cameraQueryKey = (scope: BuildingCameraScope) => [
  "network-center", scope.actorId, scope.organizationId, "building", scope.buildingId, "camera", scope.mode,
] as const;

type EventPageParam = { index: number; cursor: CameraEventCursor } | undefined;
type EventPage = CameraEventPage & { readAt?: number };
// The newest page is always read from the server, including the access check. Reuse an older
// page only while both cursor fields still match. A short expiry catches late recorder events.
function recentHistoryPage(client: QueryClient, key: QueryKey, param: NonNullable<EventPageParam>) {
  const state = client.getQueryState<InfiniteData<EventPage, EventPageParam>>(key);
  if (!state?.data || state.status !== "success" || state.isInvalidated) return;
  const prior = state.data.pageParams[param.index]?.cursor;
  const page = state.data.pages[param.index];
  if (!prior || prior.id !== param.cursor.id || prior.observedAt !== param.cursor.observedAt || !page?.readAt) return;
  const age = Date.now() - page.readAt;
  if (age >= 0 && age < 120_000) return page;
}

export function useBuildingCameras(scope: BuildingCameraScope, repository?: CameraRepository, alertRepository?: CameraAlertRepository) {
  const queryClient = useQueryClient();
  const service = repository ?? (scope.mode === "demo" ? demoCameraRepository : supabaseCameraRepository);
  const alerts = alertRepository ?? cameraAlertRepositoryFor(scope.mode);
  const enabled = scope.canView && Boolean(scope.actorId && scope.organizationId && scope.buildingId) && scope.mode !== "off";
  const key = cameraQueryKey(scope);
  const snapshotQuery = useQuery({
    queryKey: [...key, "snapshot"],
    queryFn: ({ queryKey, signal }) => readCameraQuery(queryClient, queryKey, signal, () => service.getBuilding(scope, signal), (error) => !isTemporaryCameraError(error)),
    enabled, refetchInterval: 30_000, retry: shouldRetryNetworkCenterQuery, retryOnMount: false,
    notifyOnChangeProps: "all",
  });
  // Age the status even offline, but only schedule work when a currently fresh recorder expires.
  const [, setExpiredAt] = useState(0);
  const now = Date.now();
  const nextExpiry = snapshotQuery.data?.recorders.reduce((next, recorder) => {
    if (!recorder.enabled || !recorder.snapshot) return next;
    const expiry = Date.parse(recorder.snapshot.checked_at) + recorder.stale_after_seconds * 1000 + 1;
    return expiry > now ? Math.min(next, expiry) : next;
  }, Infinity) ?? Infinity;
  useEffect(() => {
    if (!enabled || !Number.isFinite(nextExpiry)) return;
    const timer = setTimeout(() => setExpiredAt(nextExpiry), Math.min(nextExpiry - Date.now(), 2_147_483_647));
    return () => clearTimeout(timer);
  }, [enabled, nextExpiry]);
  const eventsQuery = useInfiniteQuery({
    queryKey: [...key, "events"],
    initialPageParam: undefined as EventPageParam,
    queryFn: async ({ pageParam, queryKey, signal }): Promise<EventPage> => {
      const cached = pageParam && recentHistoryPage(queryClient, queryKey, pageParam);
      if (cached) return cached;
      const page = await readCameraQuery(queryClient, queryKey, signal,
        () => service.listEvents(scope, pageParam?.cursor, signal),
        (error) => error instanceof NetworkCenterRepositoryError && cameraAccessErrors.has(error.code ?? ""),
        // A successful first page cannot clear a denial while an older page is still pending.
        (result) => !result.hasMore || (pageParam?.index ?? 0) + 1 >= (queryClient.getQueryData<InfiniteData<EventPage>>(queryKey)?.pages.length ?? 1));
      return pageParam ? { ...page, readAt: Date.now() } : page;
    },
    getNextPageParam: (lastPage, pages) => {
      const last = lastPage.items[lastPage.items.length - 1];
      return lastPage.hasMore && last ? { index: pages.length, cursor: { observedAt: last.observed_at, id: last.id } } : undefined;
    },
    enabled: enabled && snapshotQuery.isSuccess,
    refetchInterval: 30_000, retry: shouldRetryNetworkCenterQuery, retryOnMount: false,
    // The permission barrier also changes when a successful response is equal
    // to cached data; status changes must still update a currently locked view.
    notifyOnChangeProps: "all",
  });
  // Sự cố camera đang mở (bộ cảnh báo v2, giữ từ #384). Cùng quyền với snapshot
  // nên từ chối quyền ở đây cũng khoá tab; lỗi khác (kể cả RPC chưa triển khai)
  // chỉ hiện tại chỗ, không che trạng thái camera đã đo được.
  const incidentsQuery = useQuery({
    queryKey: [...key, "incidents"],
    queryFn: ({ queryKey, signal }) => readCameraQuery(queryClient, queryKey, signal, () => alerts.listIncidents(scope, signal), (error) => error instanceof NetworkCenterRepositoryError && cameraAccessErrors.has(error.code ?? "")),
    enabled: enabled && snapshotQuery.isSuccess,
    refetchInterval: 30_000, retry: shouldRetryNetworkCenterQuery, retryOnMount: false,
    notifyOnChangeProps: "all",
  });
  // Trạng thái tắt báo theo kênh + quyền sửa (chủ công ty/superadmin). Lỗi chỉ
  // hiện tại chỗ: thiếu dữ liệu này không làm sai trạng thái camera.
  const mutesQuery = useQuery({
    queryKey: [...key, "mutes"],
    queryFn: ({ signal }) => alerts.listBuildingMutes(scope, signal),
    enabled: enabled && snapshotQuery.isSuccess,
    refetchInterval: 60_000, retry: shouldRetryNetworkCenterQuery, retryOnMount: false,
  });
  const events = useMemo(() => {
    const rows = new Map<string, CameraEvent>();
    for (const page of eventsQuery.data?.pages ?? []) for (const event of page.items) rows.set(event.id, event);
    return [...rows.values()];
  }, [eventsQuery.data]);
  return {
    now, enabled, key, snapshotQuery, eventsQuery, incidentsQuery, mutesQuery,
    refreshEvents: () => queryClient.invalidateQueries({ queryKey: [...key, "events"], exact: true }),
    blockingError: cameraQueryBlock(queryClient, [...key, "snapshot"]) ?? cameraQueryBlock(queryClient, [...key, "events"])
      ?? cameraQueryBlock(queryClient, [...key, "incidents"]),
    recorders: snapshotQuery.data?.recorders ?? [],
    incidents: incidentsQuery.data?.items ?? [],
    mutes: mutesQuery.data?.items ?? [],
    canEditAlerts: mutesQuery.isSuccess && mutesQuery.data.canEdit === true,
    events,
  };
}
