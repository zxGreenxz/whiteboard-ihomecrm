import {
  hashKey, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient,
  type QueryFunctionContext, type UseQueryResult,
} from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "@/hooks/useAuth";
import { useBuildings } from "@/hooks/useBuildings";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { useProfile } from "@/hooks/useProfile";
import { canUse } from "@/lib/permissionPages";
import type {
  ArubaNode,
  ArubaPageCursor,
  H196aNode,
  H196aPageCursor,
  MaintenanceInput,
  NetworkActionRequest,
  NetworkBuilding,
  NetworkJob,
  NetworkSettings,
  PhysicalBuildingRecord,
} from "@/lib/network-center/contracts";
import { resolveNetworkActor } from "@/lib/network-center/actorIdentity";
import { DemoNetworkCenterRepository } from "@/lib/network-center/demoRepository";
import {
  NETWORK_CENTER_FLEET_BATCH_SIZE,
  fleetDetailFromBuilding, mergeNetworkCenterBuilding, networkRouterStatusMatches, refreshNetworkBuildingAge,
  type NetworkCenterBuildingDto, type NetworkFleetDetailDto,
} from "@/lib/network-center/dto";
import { createFleetDetailBatch } from "@/lib/network-center/fleetDetailBatch";
import { createIntentRegistry } from "@/lib/network-center/intentRegistry";
import { isMaintenanceActive, type NetworkCenterTab } from "@/lib/network-center/model";
import { networkCenterQueryKeys } from "@/lib/network-center/queryKeys";
import { NETWORK_CENTER_REFRESH_MS } from "@/lib/network-center/refreshPolicy";
import { shouldRetryNetworkCenterQuery } from "@/lib/network-center/retryPolicy";
import {
  createAsyncDemoNetworkCenterRepository,
  synchronizeDemoNetworkCenterRepository,
} from "@/lib/network-center/repositoryLifecycle";
import {
  type NetworkCenterRealtimeContext,
  subscribeNetworkCenterRealtime,
} from "@/lib/network-center/realtimeSync";
import {
  NETWORK_CENTER_RUNTIME_ENABLED,
  NETWORK_CENTER_RUNTIME_MODE,
  selectNetworkCenterRepository,
} from "@/lib/network-center/runtime";
import {
  createFleetDetailQueue,
  NetworkCenterRepositoryError,
  supabaseNetworkCenterRepository,
  type NetworkFleetRow,
  type NetworkListTab,
} from "@/lib/network-center/supabaseRepository";

const EXECUTE_DISABLED_MESSAGE =
  "Tài khoản chỉ có quyền xem. Cần network_center.execute để thực thi thao tác.";

// Kênh mạng đã có một lịch chung và một lượt bù khi nối lại.
const READ_POLICY = {
  staleTime: NETWORK_CENTER_REFRESH_MS,
  gcTime: NETWORK_CENTER_REFRESH_MS,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  retry: shouldRetryNetworkCenterQuery,
  retryOnMount: false,
} as const;

// Chỉ cho useQueries có danh sách khóa thay đổi. Với Query 5.83, mỗi
// observer mặc định tạo một Promise lỗi có stack giữ các observer trước.
// Dùng Promise dữ liệu để giải phóng chúng. useQueries không tải trước khi
// render, không áp dụng tùy chọn này cho useQuery hay useInfiniteQuery.
const DYNAMIC_READ_POLICY = { ...READ_POLICY, experimental_prefetchInRender: true } as const;

// Chỉ đặt một hẹn giờ cho nhãn kế tiếp. Trang chi tiết có tuổi mẫu theo
// phút, còn danh sách chỉ đổi ở mốc sao lưu hoặc bảo trì. Gộp các mốc
// gần nhau để hàng trăm tòa không gây hàng trăm lần dựng lại giao diện.
function useNetworkClock(fleet: NetworkBuilding[] | undefined, building: NetworkBuilding | null | undefined) {
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    if (typeof document === "undefined" || (!fleet?.length && !building)) return;
    const now = Date.now();
    let next = building?.router.lastSeenAt ? now + 60_000 : Infinity;
    const watch = (site: NetworkBuilding) => {
      if (site.lastBackupAt) {
        const base = Date.parse(site.lastBackupAt);
        const hours = Math.max(0, Math.floor((now - base) / 3_600_000));
        if (Number.isFinite(base)) next = Math.min(next, base + (hours + 1) * 3_600_000);
      }
      if (site.maintenance) {
        const start = Date.parse(site.maintenance.startsAt);
        const end = Date.parse(site.maintenance.endsAt) + 1;
        if (start > now) next = Math.min(next, start);
        if (end > now) next = Math.min(next, end);
      }
    };
    fleet?.forEach(watch);
    if (building) watch(building);
    if (!Number.isFinite(next)) return;
    const at = Math.max(now + 60_000, next);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => setClock(Date.now());
    const onVisibility = () => {
      clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      const remaining = at - Date.now();
      if (remaining <= 0) update();
      else timer = setTimeout(update, Math.min(remaining, 2_147_483_647));
    };
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [fleet, building, clock]);
  return clock;
}

function normalizeId(value: string | undefined): string {
  return value?.trim().toLowerCase() ?? "";
}

// TanStack giữ trang trước khi tải tiếp hoặc làm mới thất bại. Chỉ giữ
// trong trường hợp lỗi tạm thời. Mất quyền thì bỏ cả dữ liệu lẫn con trỏ
// trước khi báo lỗi, để lượt thử lại không khôi phục trang đã bị thu hồi.
async function readScopedList<T>(
  { client, queryKey, signal }: Pick<QueryFunctionContext, "client" | "queryKey" | "signal">,
  request: Promise<T>,
  relatedKey?: readonly unknown[],
) {
  try {
    return await request;
  } catch (error) {
    if (!signal.aborted && error instanceof NetworkCenterRepositoryError
      && (error.code === "42501" || error.code === "PGRST301" || error.code === "PGRST302" || error.code === "PGRST303")) {
      const query = client.getQueryCache().find({ queryKey, exact: true });
      if (query?.state.data !== undefined) {
        query.setState({ data: undefined, dataUpdatedAt: 0, fetchMeta: null });
      }
      // Các bản đọc khác kích thước của cùng một dữ liệu đều phải bị thu hồi.
      if (relatedKey) client.removeQueries({ queryKey: relatedKey, exact: true, type: "inactive" });
    }
    throw error;
  }
}

// Chỉ chờ khi chính mục vừa bị bỏ giữa chừng. Mở lần đầu vẫn đọc ngay.
function waitForTabSelection(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, 110);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

// Tách khỏi useNetworkCenter để queryFn còn trong cache không giữ cả kết quả
// của các observer cũ qua từng lần chuyển mục. Chỉ giữ mục đang mở.
function useBuildingTabQuery(
  buildingKey: readonly unknown[],
  site: NetworkBuilding | undefined,
  tab: NetworkListTab | null,
) {
  const scope = useMemo(() => ({ buildingKey, cancelled: new Map<NetworkListTab, number>() }), [buildingKey]);
  // Dùng observer riêng theo mục để retryOnMount chặn đọc lại lỗi từ chối.
  const [result] = useQueries({
    queries: [{
      // Đổi khóa khi mất quyền để tháo observer và hủy cả lần đọc đang chờ.
      queryKey: [...scope.buildingKey, "tab", site && tab ? tab : "none"],
      queryFn: async (context) => {
        if (!site || !tab) return null;
        const { signal } = context;
        try {
          if (Date.now() < (scope.cancelled.get(tab) ?? 0)) await waitForTabSelection(signal);
          const otherAuditKey = tab === "overview" || tab === "audit"
            ? [...scope.buildingKey, "tab", tab === "overview" ? "audit" : "overview"] : undefined;
          return await readScopedList(context,
            supabaseNetworkCenterRepository.listTab(site, tab, signal), otherAuditKey);
        } finally {
          if (signal.aborted) scope.cancelled.set(tab, Date.now() + 2_000);
          else scope.cancelled.delete(tab);
        }
      },
      enabled: Boolean(site && tab),
      meta: { errorDisplay: "inline" },
      ...DYNAMIC_READ_POLICY,
    }],
  });
  return result;
}

function mergeDetail(summary: NetworkBuilding, detail: NetworkCenterBuildingDto | NetworkFleetDetailDto) {
  const building = mergeNetworkCenterBuilding(summary, detail, [], [], [], []);
  // Hai RPC có thể kết thúc theo thứ tự bất kỳ. Chi tiết cũ không được mở
  // nút thực thi khi danh sách vừa chuyển tòa sang chỉ đọc hoặc tắt (và ngược lại).
  if (summary.rolloutState !== detail.rolloutState) {
    building.rolloutState = summary.rolloutState === "OFF" || detail.rolloutState === "OFF"
      ? "OFF"
      : "READ_ONLY";
  }
  return building;
}

// Dấu thời gian nằm cùng dòng trong cache để còn hiệu lực khi xem tòa khác
// hoặc cuộn ra ngoài màn hình. Chỉ so các trường bị chi tiết ghi đè.
type FleetSummary = NetworkFleetRow & { detailChangedAt?: number };

const BUILDING_FIELDS = ["health", "buildingName", "roomsCount"] as const;
const ROUTER_FIELDS = ["lifecycleStatus", "identity", "model", "firmware", "targetFirmware", "cpuPercent", "memoryPercent"] as const;

function summaryChanged(row: FleetSummary, previous: FleetSummary, incoming?: NetworkBuilding) {
  // Chỉ đối chiếu các trường đổi giữa hai lượt đọc danh sách. Hai nguồn
  // có thể dùng tên hiển thị khác nhau cho cùng một router.
  return BUILDING_FIELDS.some(key => row[key] !== previous[key] && (!incoming || row[key] !== incoming[key]))
    || ROUTER_FIELDS.some(key => row.router[key] !== previous.router[key]
      && (!incoming || row.router[key] !== incoming.router[key]));
}

function markFleetChanges(
  rows: FleetSummary[],
  previous: FleetSummary[] | undefined,
  startedAt: number,
  cachedDetail: (id: string) => { data?: NetworkFleetDetailDto; dataUpdatedAt: number } | undefined,
) {
  if (!previous?.length) return rows;
  const byId = new Map(previous.map(row => [row.buildingId, row]));
  for (const row of rows) {
    const before = byId.get(row.buildingId);
    if (!before) continue;
    if (summaryChanged(row, before)) {
      // Chi tiết có thể về trước danh sách trong cùng một lượt làm mới.
      // Chỉ đánh dấu cũ nếu trường vừa thay đổi vẫn chưa khớp.
      const state = cachedDetail(row.buildingId);
      row.detailChangedAt = state?.data && state.dataUpdatedAt >= startedAt
        && summaryChanged(row, before, mergeDetail(row, state.data)) ? Date.now() : startedAt;
    } else if (before.detailChangedAt !== undefined) row.detailChangedAt = before.detailChangedAt;
  }
  return rows;
}

function fleetDetailOutdated(row: FleetSummary, detail: NetworkFleetDetailDto, detailUpdatedAt: number, previous?: FleetSummary) {
  return !networkRouterStatusMatches(row, detail.router)
    || row.rolloutState !== detail.rolloutState
    || row.openIncidents !== detail.incidents.filter((item) => item.status.toUpperCase() !== "RESOLVED").length
    || row.maintenanceActive !== isMaintenanceActive(detail.maintenance)
    || Boolean(row.lastSeenAt && (!detail.router?.lastSeenAt
      || Date.parse(row.lastSeenAt) > Date.parse(detail.router.lastSeenAt)))
    || ((row.detailChangedAt ?? 0) > detailUpdatedAt
      && (!previous || summaryChanged(row, previous, mergeDetail(row, detail))));
}

// Bảng dùng lại bản đầy đủ đã mở, nhưng không làm ngược lại. Chỉ các tòa có
// router, sự cố hoặc lịch bảo trì mới đặt yêu cầu. Không giữ observer của
// các tòa khác khi người dùng đi vào một tòa hay mở cài đặt camera.
function useFleetDetails(
  enabled: boolean,
  rows: FleetSummary[],
  actorId: string,
  buildings: Map<string, PhysicalBuildingRecord>,
  fleetKey: readonly unknown[],
  summaryUpdatedAt: number,
  visibleIds?: ReadonlySet<string> | null,
) {
  const queryClient = useQueryClient();
  const queue = useMemo(() => {
    if (!enabled || !actorId) return null;
    const enqueue = createFleetDetailQueue();
    const batch = createFleetDetailBatch((ids, signal) =>
      enqueue(() => supabaseNetworkCenterRepository.fetchFleetDetails(ids, signal), signal));
    return { enqueue, batch };
  }, [enabled, actorId]);
  const { targets, deferredFleetDetailIds, cached, cachedRestrictions, needsFleetViewport, waitingForRows } = useMemo(() => {
    const deferred = new Set<string>();
    const cached: Record<string, NetworkBuilding> = {};
    const cachedRestrictions: Record<string, NetworkBuilding["rolloutState"]> = {};
    const keyFor = (row: NetworkFleetRow, group = false) => {
      const full = networkCenterQueryKeys.building(
        actorId, buildings.get(normalizeId(row.buildingId))?.organizationId ?? "unscoped", row.buildingId,
      );
      const compact = [...full, "fleet-detail"] as const;
      if (queryClient.getQueryState(compact)) return compact;
      if (!group) return full;
      // Khi cuộn thêm hàng, giữ yêu cầu đang chạy của tòa vẫn trong tầm nhìn.
      const state = queryClient.getQueryState(full);
      return state && (state.status === "error" || state.fetchStatus !== "idle") ? full : compact;
    };
    const requested: FleetSummary[] = [];
    let needsFleetViewport = false;
    if (queue) {
      for (const row of rows) {
        if (!row.detailNeeded) continue;
        const canDefer = visibleIds !== undefined && !row.openIncidents && !row.maintenanceActive;
        needsFleetViewport ||= canDefer;
        if (canDefer && !visibleIds?.has(row.buildingId)) {
          // Bỏ theo dõi để hủy cả tác vụ đang xếp hàng. Dùng lại chi tiết còn khớp
          // để một dòng vừa bị lọc ra không lập tức nhảy trở lại với số liệu cũ.
          const state = queryClient.getQueryState<NetworkFleetDetailDto>(keyFor(row));
          if (state?.status === "error") {
            cached[row.buildingId] = { ...row, detailError: state.error?.message || "Không thể đọc chi tiết tòa nhà." };
          } else if (state?.status === "success" && !state.isInvalidated && state.data
            && (state.dataUpdatedAt >= summaryUpdatedAt || !fleetDetailOutdated(row, state.data, state.dataUpdatedAt))) {
            const site = mergeDetail(row, state.data);
            cached[row.buildingId] = site;
            if (site.rolloutState !== row.rolloutState) cachedRestrictions[row.buildingId] = site.rolloutState;
          } else deferred.add(row.buildingId);
        } else {
          requested.push(row);
        }
      }
    }
    // Sự cố và bảo trì trên thanh bên cần đọc trước cả các cổng trong tầm nhìn.
    const priority = new Map(Array.from(visibleIds ?? [], (id, index) => [id, index] as const));
    requested.sort((a, b) => b.openIncidents - a.openIncidents
      || Number(b.maintenanceActive) - Number(a.maintenanceActive)
      || (priority.get(a.buildingId) ?? 0) - (priority.get(b.buildingId) ?? 0));
    // null là lúc trình duyệt chưa báo các dòng đầu tiên. Ghép vào lô ưu tiên
    // còn chỗ, tránh gửi riêng rồi hủy và đọc lại ngay ở khung hình kế tiếp.
    const waitingForRows = visibleIds === null && needsFleetViewport && requested.length < NETWORK_CENTER_FLEET_BATCH_SIZE;
    return {
      needsFleetViewport, waitingForRows,
      targets: requested.map((row) => ({ row, queryKey: keyFor(row, waitingForRows || requested.length > 1) })),
      deferredFleetDetailIds: deferred as ReadonlySet<string>,
      cached, cachedRestrictions,
    };
  }, [actorId, buildings, queue, queryClient, rows, summaryUpdatedAt, visibleIds]);
  const queries = useMemo(() => targets.map(({ row, queryKey }) => {
    const full = queryKey.length > 5 ? queryKey.slice(0, 5) : undefined;
    // Mượn dữ liệu đã mở nhưng không đăng ký N lượt đọc đầy đủ khi làm mới bảng.
    const state = full || waitingForRows ? queryClient.getQueryState(queryKey) : undefined;
    const seed = full && !state
      ? queryClient.getQueryState<NetworkCenterBuildingDto>(full) : undefined;
    const reuse = seed?.status === "success" && !seed.isInvalidated && seed.data
      && (seed.dataUpdatedAt >= summaryUpdatedAt || !fleetDetailOutdated(row, seed.data, seed.dataUpdatedAt));
    return {
      queryKey,
      // Bật lại một observer đã tắt sẽ tự gọi lại cả lỗi từ chối quyền,
      // dù có retryOnMount: false. Giữ nguyên observer lỗi đến lúc thử lại.
      enabled: !waitingForRows || state?.status === "error",
      ...(reuse && seed.data ? {
        initialData: fleetDetailFromBuilding(seed.data),
        initialDataUpdatedAt: seed.dataUpdatedAt,
      } : {}),
      queryFn: async (context: QueryFunctionContext) => {
        const { signal } = context;
        const load = (): Promise<NetworkFleetDetailDto> => full ? queue!.batch(row.buildingId, signal) : queue!.enqueue(
          () => supabaseNetworkCenterRepository.fetchBuildingDto(row.buildingId, signal), signal,
          detail => detail.rolloutState === row.rolloutState && !queryClient.getQueryData(queryKey),
        );
        const before = queryClient.getQueryData(fleetKey);
        try {
          const detail = await readScopedList(context, load());
          // Danh sách có thể đổi trong lúc chờ lô. Chỉ đọc lại các tòa
          // bị lệch, tối đa một lần và vẫn dùng chung hàng đợi.
          const after = queryClient.getQueryData<FleetSummary[]>(fleetKey);
          if (!signal.aborted && before !== after) {
            const latest = after?.find(site => site.buildingId === row.buildingId);
            if (latest && fleetDetailOutdated(latest, detail, row.detailChangedAt ?? 0, row)) {
              return await readScopedList(context, load());
            }
          }
          return detail;
        } finally {
          // Mở lại tòa phải lấy cấu hình và quyền mới, kể cả khi phản hồi
          // gọn thiếu dữ liệu. Một lần cuộn bị hủy không làm mất bản đã mở.
          if (full && !signal.aborted) {
            const prior = queryClient.getQueryCache().find({ queryKey: full, exact: true });
            if (prior && !prior.isActive()) queryClient.getQueryCache().remove(prior);
          }
        }
      },
      select: (detail: NetworkFleetDetailDto) => mergeDetail(row, detail),
      notifyOnChangeProps: ["data", "isError", "error", "isFetching"] satisfies (keyof UseQueryResult)[],
      meta: { errorDisplay: "inline" },
      ...DYNAMIC_READ_POLICY,
    };
  }), [queue, queryClient, targets, fleetKey, summaryUpdatedAt, waitingForRows]);
  const combine = useCallback((results: UseQueryResult<NetworkBuilding>[]) => {
    const byId = { ...cached };
    const restricted = { ...cachedRestrictions };
    const loadingIds: string[] = [];
    let isFetching = false;
    results.forEach((result, index) => {
      const { row } = targets[index];
      isFetching ||= result.isFetching;
      if (result.isError) {
        byId[row.buildingId] = { ...row, detailError: result.error.message };
      } else if (result.data) {
        // Chờ chi tiết mới vẫn giữ cổng và sự cố, nhưng không để mẫu cũ
        // hiển thị trực tuyến sau khi danh sách vừa báo mất kết nối.
        byId[row.buildingId] = (row.detailChangedAt ?? 0) > result.dataUpdatedAt
          ? { ...result.data, health: row.health, router: { ...result.data.router, lifecycleStatus: row.router.lifecycleStatus } }
          : result.data;
        if (row.rolloutState !== result.data.rolloutState) restricted[row.buildingId] = result.data.rolloutState;
      } else {
        loadingIds.push(row.buildingId);
      }
    });
    return { byId, restricted, loadingIds, isFetching };
  }, [cached, cachedRestrictions, targets]);
  const result = useQueries({ queries, combine });

  // Nếu lỡ sự kiện từ máy chủ, mỗi khi danh sách gọn được làm mới,
  // đối chiếu dữ liệu mới và chỉ nạp chi tiết các tòa đã thay đổi.
  useEffect(() => {
    const outdated = new Set<string>();
    for (const { row, queryKey } of targets) {
      const state = queryClient.getQueryState<NetworkFleetDetailDto>(queryKey);
      if (state?.status !== "success" || state.fetchStatus !== "idle" || !state.data) continue;
      // Khi cuộn, không lấy số tổng cũ để bắt nạp lại chi tiết vừa về sau nó.
      if (state.dataUpdatedAt >= summaryUpdatedAt) continue;
      if (fleetDetailOutdated(row, state.data, state.dataUpdatedAt)) outdated.add(hashKey(queryKey));
    }
    if (outdated.size > 0) {
      void queryClient.invalidateQueries({
        queryKey: networkCenterQueryKeys.user(actorId),
        predicate: (query) => outdated.has(query.queryHash),
      }, { cancelRefetch: false });
    }
  }, [actorId, queryClient, summaryUpdatedAt, targets]);
  const loadingFleetDetailIds = useMemo<ReadonlySet<string>>(
    () => new Set(result.loadingIds),
    [result.loadingIds],
  );
  const fleet = useMemo(() => enabled
    ? rows.map((row) => result.byId[row.buildingId] ?? row)
    : rows, [enabled, result.byId, rows]);
  return { fleet, loadingFleetDetailIds, deferredFleetDetailIds, needsFleetViewport, restricted: result.restricted, isFetching: result.isFetching };
}

function isTerminalCommand(job: NetworkJob) {
  return job.status === "success" || job.status === "failed" || job.status === "rolled_back";
}

export function useNetworkCenter(
  selectedBuildingId?: string,
  tab: NetworkCenterTab | "camera-alerts" | "not-found" = "overview",
  visibleFleetIds?: ReadonlySet<string> | null,
) {
  const queryClient = useQueryClient();
  const buildingsQuery = useBuildings();
  const permissionsQuery = useMyPermissions();
  const authQuery = useAuth();
  const profileQuery = useProfile();
  const mode = NETWORK_CENTER_RUNTIME_MODE;
  const intentRegistryRef = useRef<ReturnType<typeof createIntentRegistry> | null>(null);
  if (!intentRegistryRef.current) intentRegistryRef.current = createIntentRegistry();
  const intentRegistry = intentRegistryRef.current;
  const [intentRevision, setIntentRevision] = useState(0);
  const [submittingIntentId, setSubmittingIntentId] = useState<string | null>(null);
  useEffect(
    () => intentRegistry.subscribe(() => setIntentRevision((current) => current + 1)),
    [intentRegistry],
  );

  const physicalBuildings = useMemo<PhysicalBuildingRecord[]>(
    () =>
      (buildingsQuery.data ?? []).map((building: {
        id: string;
        name: string;
        rooms_count?: number | null;
        organization_id?: string | null;
      }) => ({
        id: building.id,
        name: building.name,
        roomsCount: building.rooms_count ?? 0,
        organizationId: building.organization_id ?? undefined,
      })),
    [buildingsQuery.data],
  );

  const buildingSignature = useMemo(() => mode === "demo"
    ? JSON.stringify(physicalBuildings)
    : "", [mode, physicalBuildings]);
  const demoServiceRef = useRef<DemoNetworkCenterRepository | null>(null);
  if (!demoServiceRef.current) {
    demoServiceRef.current = new DemoNetworkCenterRepository([]);
  }
  const demoSignatureRef = useRef("");
  if (mode === "demo" && demoSignatureRef.current !== buildingSignature) {
    synchronizeDemoNetworkCenterRepository(demoServiceRef.current, physicalBuildings);
    demoSignatureRef.current = buildingSignature;
  }
  const demoRepository = useMemo(
    () => createAsyncDemoNetworkCenterRepository(demoServiceRef.current!),
    [],
  );
  const repository = selectNetworkCenterRepository(
    mode,
    supabaseNetworkCenterRepository,
    demoRepository,
  );
  const requireRepository = useCallback(() => {
    if (!repository) throw new Error("Network Center is disabled.");
    return repository;
  }, [repository]);

  const actor = useMemo(() => resolveNetworkActor(authQuery.data, profileQuery.data),
    [authQuery.data, profileQuery.data]);
  const normalizedSelectedBuildingId = normalizeId(selectedBuildingId);
  const physicalBuildingById = useMemo(
    () => new Map(physicalBuildings.map((building) => [normalizeId(building.id), building])),
    [physicalBuildings],
  );
  const canView = NETWORK_CENTER_RUNTIME_ENABLED
    && Boolean(actor.id)
    && canUse(permissionsQuery.data, "network_center", "view");
  const canExecuteBuilding = useCallback((buildingId: string) => {
    const id = normalizeId(buildingId);
    return canView && Boolean(id) && (mode !== "production" || physicalBuildingById.has(id))
      && canUse(permissionsQuery.data, "network_center", "view", id)
      && canUse(permissionsQuery.data, "network_center", "execute", id);
  }, [canView, mode, permissionsQuery.data, physicalBuildingById]);
  const canExecute = normalizedSelectedBuildingId
    ? canExecuteBuilding(normalizedSelectedBuildingId)
    : canView && canUse(permissionsQuery.data, "network_center", "execute");
  const organizationIds = useMemo(
    () => [...new Set(physicalBuildings
      .map((building) => building.organizationId)
      .filter((value): value is string => Boolean(value)))],
    [physicalBuildings],
  );
  useEffect(() => {
    if (!actor.id || organizationIds.length === 0) return;
    intentRegistry.prune({ actorId: actor.id, organizationIds });
  }, [actor.id, intentRegistry, organizationIds]);
  const fleetKey = useMemo(
    () => networkCenterQueryKeys.fleet(actor.id || "anonymous", organizationIds),
    [actor.id, organizationIds],
  );
  const ready = canView && !buildingsQuery.isLoading && !permissionsQuery.isLoading
    && !authQuery.isError && !buildingsQuery.isError && !permissionsQuery.isError;
  const fleetQuery = useQuery({
    queryKey: fleetKey,
    queryFn: async ({ signal }): Promise<FleetSummary[]> => {
      if (mode === "production") {
        const startedAt = Date.now();
        const rows = await supabaseNetworkCenterRepository.listFleetSummary(signal);
        return markFleetChanges(rows, queryClient.getQueryData<FleetSummary[]>(fleetKey), startedAt, (id) => {
          const org = physicalBuildingById.get(normalizeId(id))?.organizationId ?? "unscoped";
          const key = networkCenterQueryKeys.building(actor.id, org, id);
          return queryClient.getQueryState<NetworkFleetDetailDto>([...key, "fleet-detail"])
            ?? queryClient.getQueryState<NetworkCenterBuildingDto>(key);
        });
      }
      const demo = await requireRepository().listFleet();
      return demo.map((site) => ({
        ...site,
        openIncidents: site.incidents.filter((incident) => incident.status !== "resolved").length,
        maintenanceActive: isMaintenanceActive(site.maintenance),
        detailNeeded: false,
        lastSeenAt: null,
      }));
    },
    enabled: ready,
    ...READ_POLICY,
  });
  // Quyền có thể thu hẹp khi danh sách cũ của cùng tài khoản vẫn còn trong cache.
  const summaries = useMemo(() => ready && fleetQuery.isSuccess
    ? fleetQuery.data.filter(row => (mode !== "production" || physicalBuildingById.has(normalizeId(row.buildingId)))
      && canUse(permissionsQuery.data, "network_center", "view", row.buildingId))
    : [], [ready, mode, fleetQuery.isSuccess, fleetQuery.data, permissionsQuery.data, physicalBuildingById]);
  const fleetCountsById = useMemo(() => new Map(summaries.map((row) => [
    row.buildingId, { openIncidents: row.openIncidents, maintenanceActive: row.maintenanceActive },
  ])), [summaries]);

  const selectedSummary = useMemo(() => normalizedSelectedBuildingId
    ? summaries.find((row) => normalizeId(row.buildingId) === normalizedSelectedBuildingId)
    : undefined, [normalizedSelectedBuildingId, summaries]);
  const selectedOrganizationId = physicalBuildingById.get(normalizedSelectedBuildingId)
    ?.organizationId ?? "unscoped";
  const buildingKey = useMemo(
    () => networkCenterQueryKeys.building(
      actor.id || "anonymous",
      selectedOrganizationId,
      normalizedSelectedBuildingId || "none",
    ),
    [actor.id, normalizedSelectedBuildingId, selectedOrganizationId],
  );
  const devicesVisible = tab === "overview" || tab === "topology";
  const deviceBuildingId = devicesVisible ? normalizedSelectedBuildingId : "";
  const h196aKey = useMemo(
    () => networkCenterQueryKeys.h196a(
      actor.id || "anonymous",
      selectedOrganizationId,
      deviceBuildingId || "none",
    ),
    [actor.id, deviceBuildingId, selectedOrganizationId],
  );
  const arubaKey = useMemo(
    () => networkCenterQueryKeys.aruba(
      actor.id || "anonymous",
      selectedOrganizationId,
      deviceBuildingId || "none",
    ),
    [actor.id, deviceBuildingId, selectedOrganizationId],
  );
  // Mở liên kết thẳng tới tòa có quyền xem: đọc song song với danh sách.
  // select vẫn chờ danh sách xác nhận tòa trước khi hiển thị hoặc mở chức năng.
  const canStartDetail = ready && mode === "production" && fleetQuery.isPending
    && physicalBuildingById.has(normalizedSelectedBuildingId)
    && canUse(permissionsQuery.data, "network_center", "view", normalizedSelectedBuildingId);
  const buildingQuery = useQuery({
    queryKey: buildingKey,
    queryFn: async (context) => {
      if (mode === "production") {
        const compact = [...buildingKey, "fleet-detail"];
        const data = await readScopedList(context,
          supabaseNetworkCenterRepository.fetchBuildingDto(normalizedSelectedBuildingId, context.signal), compact);
        if (!context.signal.aborted) {
          const prior = queryClient.getQueryCache().find({ queryKey: compact, exact: true });
          if (prior && !prior.isActive()) queryClient.getQueryCache().remove(prior);
        }
        return data;
      }
      if (!selectedSummary) return null;
      return requireRepository().getBuilding(normalizedSelectedBuildingId, selectedSummary);
    },
    select: useCallback((data: NetworkBuilding | NetworkCenterBuildingDto | null) => {
      if (!selectedSummary || !data) return null;
      return "health" in data ? data : mergeDetail(selectedSummary, data);
    }, [selectedSummary]),
    enabled: canStartDetail || Boolean(selectedSummary),
    ...READ_POLICY,
  });
  // Đăng ký tòa đang mở trước khi rút các dòng của bảng chung. Nếu chính tòa
  // này đang tải, React Query vẫn còn người đọc và giữ nguyên yêu cầu đó.
  // Mã tòa chỉ có khoảng trắng vẫn là đường dẫn tòa sai, không phải bảng chung.
  const showFleet = ready && mode === "production" && selectedBuildingId === undefined
    && tab !== "camera-alerts" && tab !== "not-found";
  const { fleet: rawFleet, loadingFleetDetailIds, deferredFleetDetailIds, needsFleetViewport, restricted, isFetching: refreshingDetails } = useFleetDetails(
    showFleet,
    summaries,
    actor.id,
    physicalBuildingById,
    fleetKey,
    fleetQuery.dataUpdatedAt,
    visibleFleetIds,
  );
  const showFleetAge = useMemo(() => showFleet && rawFleet.some(site => site.lastBackupAt || site.maintenance),
    [showFleet, rawFleet]);
  const clock = useNetworkClock(
    showFleetAge ? rawFleet : undefined,
    mode === "production" && normalizedSelectedBuildingId ? buildingQuery.data : undefined,
  );
  const fleet = useMemo(() => {
    if (!showFleetAge) return rawFleet;
    const now = Math.max(clock, Date.now());
    return rawFleet.map(site => refreshNetworkBuildingAge(site, now, false));
  }, [clock, rawFleet, showFleetAge]);
  const listTab: NetworkListTab | null = tab === "clients" || tab === "changes"
    || tab === "audit" || tab === "overview" ? tab : null;
  const tabQuery = useBuildingTabQuery(buildingKey, mode === "production" ? selectedSummary : undefined, listTab);
  const activeIntent = useMemo(
    () => selectedSummary ? intentRegistry.list({
      actorId: actor.id,
      organizationId: selectedOrganizationId,
      buildingId: normalizedSelectedBuildingId,
    })[0] ?? null : null,
    [
      actor.id,
      intentRegistry,
      intentRevision,
      normalizedSelectedBuildingId,
      selectedOrganizationId,
      selectedSummary,
    ],
  );
  const [recentCommand, setRecentCommand] = useState<{
    actorId: string; organizationId: string; buildingId: string; job: NetworkJob;
  } | null>(null);
  const recentJob = recentCommand?.actorId === actor.id
    && recentCommand.organizationId === selectedOrganizationId
    && recentCommand.buildingId === normalizedSelectedBuildingId
    ? recentCommand.job : null;
  const verifiedJob = recentJob?.commandReadAt && recentJob.id === activeIntent?.commandId
    ? recentJob : undefined;
  const activeCommandQuery = useQuery({
    queryKey: [
      ...buildingKey,
      "intent",
      activeIntent?.commandId ?? activeIntent?.id ?? "none",
    ],
    queryFn: async ({ signal }) => {
      const currentRepository = requireRepository();
      if (!currentRepository.getCommand || !activeIntent) return null;
      return currentRepository.getCommand(normalizedSelectedBuildingId, {
        commandId: activeIntent.commandId,
        requestId: activeIntent.commandId ? null : activeIntent.id,
      }, signal);
    },
    enabled: Boolean(activeIntent && activeIntent.id !== submittingIntentId && repository?.getCommand),
    ...READ_POLICY,
    // executeAction đã đọc đúng lệnh vừa tạo. Tái dùng tới lượt kiểm tra sau
    // 5 giây, không dùng biên nhận gửi hoặc dữ liệu của tài khoản khác.
    initialData: verifiedJob,
    initialDataUpdatedAt: verifiedJob?.commandReadAt,
    staleTime: 5_000,
    refetchIntervalInBackground: false,
    refetchInterval: (query) => {
      if (!activeIntent || (query.state.data && isTerminalCommand(query.state.data))) return false;
      const error = query.state.error;
      if (error instanceof NetworkCenterRepositoryError && error.code && error.code !== "P0002") return false;
      // Giãn nhịp nếu worker chưa thể kết luận. Không gửi lại lệnh ghi.
      return activeIntent.status === "UNCERTAIN" || query.state.errorUpdateCount >= 3 ? 30_000 : 5_000;
    },
  });
  useEffect(() => {
    const command = activeCommandQuery.data;
    if (!activeIntent || activeIntent.id === submittingIntentId) return;
    if (!command) {
      // Người dùng có thể đã đóng trang lúc gửi. Chỉ cho thử lại cùng mã sau
      // khi máy chủ xác nhận chưa tìm thấy lệnh của yêu cầu đó.
      if (!activeIntent.commandId && activeIntent.status === "SUBMITTING"
        && activeCommandQuery.error instanceof NetworkCenterRepositoryError && activeCommandQuery.error.code === "P0002") {
        intentRegistry.observe(activeIntent.id, "SUBMISSION_UNKNOWN");
      }
      return;
    }
    if (isTerminalCommand(command)) {
      setRecentCommand({
        actorId: actor.id, organizationId: selectedOrganizationId,
        buildingId: normalizedSelectedBuildingId, job: command,
      });
    }
    intentRegistry.attachCommand(activeIntent.id, command.id, command.status);
  }, [activeCommandQuery.data, activeCommandQuery.error, activeIntent, actor.id, intentRegistry,
    normalizedSelectedBuildingId, selectedOrganizationId, submittingIntentId]);
  const arubaQuery = useInfiniteQuery({
    queryKey: arubaKey,
    initialPageParam: null as ArubaPageCursor | null,
    queryFn: (context) => readScopedList(context, requireRepository().listArubaPage(
      normalizedSelectedBuildingId,
      context.pageParam,
      undefined,
      context.signal,
    )),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    maxPages: 1,
    enabled: devicesVisible && Boolean(selectedSummary && selectedSummary.arubaTotal !== 0),
    ...READ_POLICY,
  });
  const arubaNodes = useMemo<ArubaNode[]>(
    () => selectedSummary?.arubaTotal === 0 ? [] : arubaQuery.data?.pages.at(-1)?.items ?? [],
    [arubaQuery.data, selectedSummary?.arubaTotal],
  );
  const h196aQuery = useInfiniteQuery({
    queryKey: h196aKey,
    initialPageParam: null as H196aPageCursor | null,
    queryFn: (context) => readScopedList(context, requireRepository().listH196aPage(
      normalizedSelectedBuildingId,
      context.pageParam,
      undefined,
      context.signal,
    )),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    maxPages: 1,
    enabled: devicesVisible && Boolean(selectedSummary),
    ...READ_POLICY,
  });
  const h196aNodes = useMemo<H196aNode[]>(
    () => h196aQuery.data?.pages.at(-1)?.items ?? [],
    [h196aQuery.data],
  );
  const isFirstPageAruba = arubaQuery.data?.pageParams[0] == null;
  const isFirstPageH196a = h196aQuery.data?.pageParams[0] == null;
  const jobs = useMemo(() => {
    const list = tabQuery.data?.jobs ?? buildingQuery.data?.jobs ?? [];
    const command = activeIntent ? activeCommandQuery.data
      : recentJob && isTerminalCommand(recentJob) ? recentJob : null;
    if (!command) return list;
    // Một phản hồi trễ không được đè trạng thái kết thúc đã thấy trong lịch sử.
    const current = list.find((item) => item.id === command.id);
    if (current && isTerminalCommand(current)) return list;
    return [{ ...command, isStableIntent: true }, ...list.filter((item) => item.id !== command.id)];
  }, [activeCommandQuery.data, activeIntent, buildingQuery.data?.jobs, recentJob, tabQuery.data?.jobs]);
  const selectedBuilding = useMemo(() => {
    if (!buildingQuery.data || !selectedSummary) return null;
    const building = refreshNetworkBuildingAge(buildingQuery.data, Math.max(clock, Date.now()), true);
    const hasLoadedAruba = Boolean(arubaQuery.data?.pages.length);
    const arubaTotal = Math.max(building.arubaTotal ?? 0, arubaNodes.length);
    const loadedEveryArubaPage = hasLoadedAruba && isFirstPageAruba
      && !arubaQuery.hasNextPage
      && arubaNodes.length >= arubaTotal;
    const h196aPage = h196aQuery.data?.pages.at(-1);
    const h196aTotal = h196aPage ? Math.max(h196aPage.total ?? 0, h196aNodes.length) : undefined;
    return {
      ...building,
      ...tabQuery.data,
      arubaNodes,
      arubaTotal,
      arubaOnline: arubaTotal === 0 ? 0 : loadedEveryArubaPage
        ? arubaNodes.filter((node) => node.status === "online").length
        : null,
      h196aNodes,
      h196aTotal,
      // Giữ một trang duy nhất. Trang cuối không đồng nghĩa đủ mọi thiết bị.
      h196aOnline: h196aTotal !== undefined && isFirstPageH196a && !h196aQuery.hasNextPage && h196aNodes.length >= h196aTotal
        ? h196aNodes.filter((node) => node.status === "online").length
        : null,
      jobs,
    };
  }, [
    jobs,
    selectedSummary,
    tabQuery.data,
    isFirstPageAruba,
    isFirstPageH196a,
    arubaNodes,
    h196aNodes,
    h196aQuery.data,
    h196aQuery.hasNextPage,
    arubaQuery.data,
    arubaQuery.hasNextPage,
    buildingQuery.data,
    clock,
  ]);

  const selectedRolloutState = selectedBuilding?.rolloutState;
  const availableBuildings = useMemo<PhysicalBuildingRecord[]>(
    () => summaries.map((building) => ({
      id: building.buildingId,
      name: building.buildingName,
      roomsCount: building.roomsCount,
      organizationId: physicalBuildingById.get(normalizeId(building.buildingId))?.organizationId,
      rolloutState: normalizeId(building.buildingId) === normalizedSelectedBuildingId
        ? selectedRolloutState ?? building.rolloutState
        : restricted[building.buildingId] ?? building.rolloutState,
    })),
    [summaries, normalizedSelectedBuildingId, physicalBuildingById, restricted, selectedRolloutState],
  );

  const invalidateBuilding = useCallback(async (buildingId: string, refreshDevices = false) => {
    const normalizedBuildingId = normalizeId(buildingId);
    const organizationId = physicalBuildingById.get(normalizedBuildingId)?.organizationId
      ?? "unscoped";
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: fleetKey, exact: true }),
      queryClient.invalidateQueries({
        queryKey: networkCenterQueryKeys.building(
          actor.id || "anonymous",
          organizationId,
          normalizedBuildingId,
        ),
        predicate: ({ queryKey }) => queryKey.length === 5 || queryKey[5] === "fleet-detail" || queryKey[5] === "tab"
          || (refreshDevices && (queryKey[5] === "aruba" || queryKey[5] === "h196a")),
      }),
    ]);
  }, [actor.id, fleetKey, physicalBuildingById, queryClient]);

  const acknowledgeMutation = useMutation({
    meta: { handlesFeedback: true },
    mutationFn: (variables: { buildingId: string; incidentId: string; requestId: string }) =>
      requireRepository().acknowledgeIncident(
        variables.buildingId,
        variables.incidentId,
        actor,
        variables.requestId,
      ),
    onSuccess: (_, variables) => invalidateBuilding(variables.buildingId),
  });
  const createMaintenanceMutation = useMutation({
    meta: { handlesFeedback: true },
    mutationFn: (variables: {
      buildingId: string;
      input: MaintenanceInput;
      requestId: string;
    }) => requireRepository().createMaintenance(
      variables.buildingId,
      variables.input,
      actor,
      variables.requestId,
    ),
    onSuccess: (_, variables) => invalidateBuilding(variables.buildingId),
  });
  const cancelMaintenanceMutation = useMutation({
    meta: { handlesFeedback: true },
    mutationFn: (variables: {
      buildingId: string;
      maintenanceId: string;
      requestId: string;
    }) => requireRepository().cancelMaintenance(
      variables.buildingId,
      variables.maintenanceId,
      actor,
      variables.requestId,
    ),
    onSuccess: (_, variables) => invalidateBuilding(variables.buildingId),
  });
  const captureConfigurationMutation = useMutation({
    meta: { handlesFeedback: true },
    mutationFn: (variables: { buildingId: string; label: string; requestId: string; routerId: string }) =>
      requireRepository().captureConfiguration(
        variables.buildingId,
        variables.label,
        actor,
        variables.requestId,
        variables.routerId,
      ),
    onSuccess: (_, variables) => invalidateBuilding(variables.buildingId),
  });
  const executeActionMutation = useMutation({
    meta: { handlesFeedback: true },
    mutationFn: (variables: {
      buildingId: string;
      request: NetworkActionRequest;
      requestId: string;
      routerId: string;
    }) => requireRepository().executeAction(
      variables.buildingId,
      variables.request,
      actor,
      variables.requestId,
      variables.routerId,
    ),
    onSuccess: (_, variables) => invalidateBuilding(variables.buildingId, true),
  });
  const updateSettingsMutation = useMutation({
    meta: { handlesFeedback: true },
    mutationFn: (variables: {
      buildingId: string;
      settings: Partial<NetworkSettings>;
      requestId: string;
      expectedVersion: number;
    }) => requireRepository().updateSettings(
      variables.buildingId,
      variables.settings,
      actor,
      variables.requestId,
      variables.expectedVersion,
    ),
    onSuccess: (_, variables) => invalidateBuilding(variables.buildingId),
  });

  // Toà đang chọn / fleetKey / bản đồ toà → công ty đi qua REF, không qua deps
  // của effect kênh (RT-OTHER-7): bản cũ để chúng trong deps nên mỗi lần đổi toà
  // là leave/join lại kênh và vứt các invalidate đang chờ. Ref cập nhật trong
  // effect không deps (không ghi ref lúc render); kênh đọc nó lúc nhả.
  const realtimeContextRef = useRef<NetworkCenterRealtimeContext>({
    selectedBuildingId: normalizedSelectedBuildingId,
    fleetKey,
    organizationIdOf: (buildingId) => physicalBuildingById.get(buildingId)?.organizationId ?? "unscoped",
  });
  useEffect(() => {
    realtimeContextRef.current = {
      selectedBuildingId: normalizedSelectedBuildingId,
      fleetKey,
      organizationIdOf: (buildingId) => physicalBuildingById.get(buildingId)?.organizationId ?? "unscoped",
    };
  });

  useEffect(() => {
    if (mode !== "production" || !canView || !actor.id) return undefined;
    return subscribeNetworkCenterRealtime({
      actorId: actor.id,
      queryClient,
      getContext: () => realtimeContextRef.current,
    });
  }, [actor.id, canView, mode, queryClient]);

  const requireExecute = (buildingId: string) => {
    const id = normalizeId(buildingId);
    const building = normalizedSelectedBuildingId === id
      ? selectedBuilding : fleet.find((row) => normalizeId(row.buildingId) === id);
    if (!canExecuteBuilding(id) || !building || building.rolloutState !== "EXECUTE" || building.detailError) {
      throw new NetworkCenterRepositoryError(EXECUTE_DISABLED_MESSAGE, { code: "42501" });
    }
    return building;
  };

  useEffect(() => {
    if (!activeIntent?.commandId) return;
    const job = selectedBuilding?.jobs.find((item) => item.id === activeIntent.commandId);
    if (job && isTerminalCommand(job)) intentRegistry.observeCommand(job.id, job.status);
  }, [activeIntent?.commandId, intentRegistry, selectedBuilding?.jobs]);

  return {
    mode,
    isDemo: mode === "demo",
    buildingsQuery,
    permissionsQuery,
    authQuery,
    profileQuery,
    fleetQuery,
    buildingQuery,
    tabQuery,
    physicalBuildings,
    availableBuildings,
    fleet,
    fleetCountsById,
    loadingFleetDetailIds,
    deferredFleetDetailIds,
    needsFleetViewport,
    isLoadingFleetDetails: loadingFleetDetailIds.size > 0,
    selectedBuilding,
    activeActionIntent: activeIntent,
    arubaNodes,
    hasNextArubaPage: Boolean(selectedSummary?.arubaTotal && arubaQuery.hasNextPage),
    isFirstPageAruba,
    isLoadingAruba: arubaQuery.isLoading,
    isLoadingMoreAruba: arubaQuery.isFetchingNextPage,
    arubaPageError: arubaQuery.isError
      ? "Không thể tải danh sách Aruba. Vui lòng thử lại."
      : "",
    isLoadingH196a: h196aQuery.isLoading,
    isLoadingMoreH196a: h196aQuery.isFetchingNextPage,
    hasNextH196aPage: Boolean(h196aQuery.hasNextPage),
    isFirstPageH196a,
    h196aPageError: h196aQuery.isError
      ? "Không thể tải danh sách H196A. Bấm “Làm mới” để thử lại."
      : "",
    actor,
    canView,
    canExecute,
    canExecuteBuilding,
    executeDisabledMessage: EXECUTE_DISABLED_MESSAGE,
    /**
     * Nạp lại phần đang xem. Đánh dấu cả những tòa khác là cũ ở đây sẽ
     * buộc trang danh sách tải lại mọi tòa ngay khi người dùng quay ra.
     *
     * Có mặt vì hai lớp làm tươi tự động đều cố ý chậm: server poll router 30
     * phút một lần, và sự kiện realtime còn bị gom 5 giây. Ai muốn biết ngay
     * thì bấm, thay vì ngồi đợi hoặc F5 cả trang.
     */
    isRefreshing: fleetQuery.isFetching || refreshingDetails || buildingQuery.isFetching
      || tabQuery.isFetching || arubaQuery.isFetching || h196aQuery.isFetching || activeCommandQuery.isFetching,
    async refreshAll() {
      if (!ready) return;
      await queryClient.invalidateQueries({
        queryKey: networkCenterQueryKeys.user(actor.id),
        type: "active",
      }, { cancelRefetch: false });
    },
    async loadMoreAruba() {
      if (!arubaQuery.hasNextPage || arubaQuery.isFetching) return;
      await arubaQuery.fetchNextPage({ cancelRefetch: false });
    },
    async firstPageAruba() {
      await queryClient.resetQueries({ queryKey: arubaKey, exact: true });
    },
    async retryAruba() {
      if (arubaQuery.isFetchNextPageError) await arubaQuery.fetchNextPage({ cancelRefetch: false });
      else await arubaQuery.refetch({ cancelRefetch: false });
    },
    async loadMoreH196a() {
      if (!h196aQuery.hasNextPage || h196aQuery.isFetching) return;
      await h196aQuery.fetchNextPage({ cancelRefetch: false });
    },
    async firstPageH196a() {
      await queryClient.resetQueries({ queryKey: h196aKey, exact: true });
    },
    async retryH196a() {
      if (h196aQuery.isFetchNextPageError) await h196aQuery.fetchNextPage({ cancelRefetch: false });
      else await h196aQuery.refetch({ cancelRefetch: false });
    },
    async acknowledgeIncident(buildingId: string, incidentId: string) {
      requireExecute(buildingId);
      return acknowledgeMutation.mutateAsync({
        buildingId,
        incidentId,
        requestId: crypto.randomUUID(),
      });
    },
    async createMaintenance(buildingId: string, input: MaintenanceInput) {
      requireExecute(buildingId);
      return createMaintenanceMutation.mutateAsync({
        buildingId,
        input,
        requestId: crypto.randomUUID(),
      });
    },
    async cancelMaintenance(buildingId: string, maintenanceId: string) {
      requireExecute(buildingId);
      return cancelMaintenanceMutation.mutateAsync({
        buildingId,
        maintenanceId,
        requestId: crypto.randomUUID(),
      });
    },
    async captureConfiguration(buildingId: string, label: string) {
      const routerId = requireExecute(buildingId).router.id;
      if (!routerId) throw new Error("Tòa nhà chưa kết nối MikroTik để sao lưu.");
      return captureConfigurationMutation.mutateAsync({
        buildingId,
        label,
        routerId,
        requestId: crypto.randomUUID(),
      });
    },
    compareRevisions(
      buildingId: string,
      fromRevisionId: string,
      toRevisionId: string,
    ) {
      return requireRepository().compareRevisions(
        buildingId,
        fromRevisionId,
        toRevisionId,
      );
    },
    async executeAction(buildingId: string, request: NetworkActionRequest) {
      const building = requireExecute(buildingId);
      const normalizedBuildingId = normalizeId(buildingId);
      const organizationId = physicalBuildingById.get(normalizedBuildingId)?.organizationId;
      if (!actor.id || !organizationId || !building?.router.id) {
        throw new Error("Không thể xác định phạm vi intent Network Center.");
      }
      const interfaceId = typeof request.fields.interfaceId === "string"
        ? request.fields.interfaceId
        : null;
      const target = {
        actorId: actor.id,
        organizationId,
        buildingId: normalizedBuildingId,
        deviceId: building.router.id,
        actionType: request.type,
        interfaceId,
        parameters: request.fields,
        reason: request.reason,
        confirmation: request.confirmation ?? null,
      };
      // Một tab khác có thể đã nhận kết quả trước khi giao diện này cập nhật.
      // Thử lại chỉ tra đúng yêu cầu còn chờ, tuyệt đối không cấp mã mới.
      const intent = activeIntent ? intentRegistry.lookup(target) : intentRegistry.begin(target);
      const allowed = activeIntent
        ? activeIntent.status === "SUBMISSION_UNKNOWN" && intent?.id === activeIntent.id
          && intent.status === "SUBMISSION_UNKNOWN" && !intent.commandId
        : intent?.status === "PENDING";
      if (!intent || !allowed) {
        setIntentRevision((revision) => revision + 1);
        throw new NetworkCenterRepositoryError(
          "Chưa thực hiện được thao tác vì yêu cầu trước đã thay đổi. Kiểm tra lại mục Thay đổi.",
          { code: "INTENT_CHANGED" },
        );
      }
      const frozenRequest: NetworkActionRequest = {
        type: intent.target.actionType,
        reason: intent.target.reason,
        fields: intent.target.parameters,
        ...(intent.target.confirmation
          ? { confirmation: intent.target.confirmation }
          : {}),
      };
      setSubmittingIntentId(intent.id);
      setRecentCommand(null);
      intentRegistry.observe(intent.id, "SUBMITTING");
      try {
        const job = await executeActionMutation.mutateAsync({
          buildingId: intent.target.buildingId,
          request: frozenRequest,
          requestId: intent.id,
          routerId: intent.target.deviceId,
        });
        intentRegistry.attachCommand(intent.id, job.id, job.status);
        if (job.commandReadAt || isTerminalCommand(job)) {
          setRecentCommand({ actorId: actor.id, organizationId, buildingId: normalizedBuildingId, job });
        }
        return job;
      } catch (error) {
        if (error instanceof NetworkCenterRepositoryError && error.commandId) {
          intentRegistry.attachCommand(intent.id, error.commandId, "PENDING");
        } else {
          // Kiểm tra thất bại trước lần thử lại không kết luận được lần gửi trước.
          const rejected = error instanceof NetworkCenterRepositoryError && error.code
            && intent.status !== "SUBMISSION_UNKNOWN";
          intentRegistry.observe(intent.id, rejected ? "FAILED" : "SUBMISSION_UNKNOWN");
        }
        throw error;
      } finally {
        setSubmittingIntentId(null);
      }
    },
    async updateSettings(
      buildingId: string,
      settings: Partial<NetworkSettings>,
      expectedVersion: number,
    ) {
      requireExecute(buildingId);
      return updateSettingsMutation.mutateAsync({
        buildingId,
        settings,
        requestId: crypto.randomUUID(),
        expectedVersion,
      });
    },
  };
}

export type NetworkCenterController = ReturnType<typeof useNetworkCenter>;
