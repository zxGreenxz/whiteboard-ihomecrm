import {
  useInfiniteQuery, useMutation, useQuery, useQueryClient,
  type InfiniteData, type QueryClient, type QueryKey,
} from "@tanstack/react-query";
import type {
  CameraAlertDeliveryPage, CameraAlertDeliveryStatus, CameraAlertRepository, CameraAlertSettingsPatch, CameraAlertSettingsView,
  CameraChannelMuteInput,
} from "@/lib/network-center/cameraContracts";
import { createDemoCameraAlertRepository } from "@/lib/network-center/cameraDemo";
import { supabaseCameraAlertRepository } from "@/lib/network-center/cameraRepository";
import { shouldRetryNetworkCenterQuery } from "@/lib/network-center/retryPolicy";
import type { NetworkCenterMode } from "@/lib/network-center/runtime";
import { NetworkCenterRepositoryError } from "@/lib/network-center/supabaseRepository";

// Cảnh báo camera v2 — dữ liệu của màn cài đặt (cấp công ty) và thao tác trên tab
// Camera. Component không gọi RPC: mọi đường đi qua CameraAlertRepository.

let demoAlertRepository: CameraAlertRepository | null = null;
/** DEMO chỉ khi đang ở chế độ demo; không bao giờ là đường lui khi truy vấn thật lỗi. */
export function cameraAlertRepositoryFor(mode: NetworkCenterMode): CameraAlertRepository {
  if (mode !== "demo") return supabaseCameraAlertRepository;
  demoAlertRepository ??= createDemoCameraAlertRepository();
  return demoAlertRepository;
}

const normalize = (value: string) => value.trim().toLowerCase();

export interface CameraAlertScope {
  actorId: string;
  organizationId: string;
  mode: NetworkCenterMode;
  canView: boolean;
}

export const cameraAlertQueryKey = (scope: Pick<CameraAlertScope, "actorId" | "organizationId" | "mode">) => [
  "network-center", normalize(scope.actorId), normalize(scope.organizationId), "camera-alerts", scope.mode,
] as const;

const DELIVERY_PAGE_SIZE = 50;
const DELIVERY_REFRESH_LIMIT = 200; // Giới hạn của camera_alert_list_deliveries_v1.
// Kênh Trung tâm mạng đã phụ trách lịch định kỳ và lượt bù khi nối lại.
const ALERT_READ_POLICY = {
  retry: shouldRetryNetworkCenterQuery,
  retryOnMount: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const;

export function isTemporaryAlertReadError(error: unknown) {
  if (error instanceof NetworkCenterRepositoryError) {
    return !error.code || ["PGRST000", "PGRST001", "PGRST002", "PGRST003", "57014"].includes(error.code);
  }
  return error instanceof Error && ["TypeError", "AbortError", "TimeoutError"].includes(error.name);
}

// Quyền đọc áp dụng cho cả danh sách, không riêng từ khoá / bộ lọc vừa chọn.
// Bỏ các kết quả còn lại khi bị từ chối, giữ nguyên lỗi của truy vấn hiện tại
// để người dùng chủ động thử lại, không tự phát thêm yêu cầu.
async function readAlertData<T>(client: QueryClient, key: QueryKey, signal: AbortSignal, read: () => Promise<T>) {
  try {
    return await read();
  } catch (error) {
    if (!signal.aborted && !isTemporaryAlertReadError(error)) {
      const queryKey = key.slice(0, -1);
      client.removeQueries({ queryKey, type: "inactive" });
      for (const query of client.getQueryCache().findAll({ queryKey, type: "active" })) {
        if (query.queryKey[queryKey.length] !== key[queryKey.length]) query.reset();
      }
    }
    throw error;
  }
}

export function cameraAlertTestTarget(view?: CameraAlertSettingsView) {
  if (!view?.canEdit) return null;
  const { account, conversation, warning } = view.zalo;
  const { version, zaloAccountId, zaloConversationId } = view.settings;
  if (warning || !account || !conversation || !zaloAccountId || !zaloConversationId
    || account.id !== zaloAccountId || account.kind !== "personal" || account.status !== "connected"
    || conversation.id !== zaloConversationId || conversation.accountId !== zaloAccountId || conversation.threadType !== "group") {
    return null;
  }
  return { version, zaloAccountId, zaloConversationId };
}

export type CameraAlertTestTarget = NonNullable<ReturnType<typeof cameraAlertTestTarget>>;
class UnverifiedTestTarget extends NetworkCenterRepositoryError {}

export function useCameraAlertSettings(scope: CameraAlertScope, repository?: CameraAlertRepository) {
  const queryClient = useQueryClient();
  const service = repository ?? cameraAlertRepositoryFor(scope.mode);
  const enabled = scope.canView && Boolean(scope.actorId && scope.organizationId) && scope.mode !== "off";
  const key = cameraAlertQueryKey(scope);
  const settingsKey = [...key, "settings"] as const;

  const settingsQuery = useQuery({
    queryKey: settingsKey,
    queryFn: ({ queryKey, signal }) => readAlertData(queryClient, queryKey, signal, () => service.getSettings(scope.organizationId, signal)),
    enabled,
    ...ALERT_READ_POLICY,
  });

  const saveMutation = useMutation({
    mutationFn: ({ expectedVersion, patch }: { expectedVersion: number; patch: CameraAlertSettingsPatch }) =>
      service.saveSettings(scope.organizationId, expectedVersion, patch),
    onSuccess: async (view) => {
      // Lần nạp settings đang bay (vd. sau tin thử) về muộn sẽ đè bản vừa lưu bằng bản cũ ⇒ huỷ trước.
      await queryClient.cancelQueries({ queryKey: settingsKey });
      // Ngược lại, phản hồi lưu cũng có thể đến sau khi mất quyền hoặc có bản mới hơn.
      const state = queryClient.getQueryState<CameraAlertSettingsView>(settingsKey);
      if (state?.status !== "success" || !state.data?.canEdit || state.data.settings.version > view.settings.version) {
        if (state?.status === "error" && isTemporaryAlertReadError(state.error)) {
          void queryClient.invalidateQueries({ queryKey: settingsKey });
        }
        return;
      }
      queryClient.setQueryData<CameraAlertSettingsView>(settingsKey, view);
      void queryClient.invalidateQueries({ queryKey: [...key, "deliveries"] });
    },
  });

  const testMutation = useMutation({
    mutationFn: async (target: CameraAlertTestTarget) => {
      const unverified = () => new UnverifiedTestTarget(
        "Chưa xác minh được nhóm Zalo nhận tin thử. Vui lòng tải lại cài đặt.", { code: "22023" },
      );
      const checkTarget = () => {
        const query = queryClient.getQueryCache().find<CameraAlertSettingsView>({ queryKey: settingsKey, exact: true });
        const state = query?.state;
        const current = cameraAlertTestTarget(state?.data);
        if (!enabled || !query?.isActive() || state?.status !== "success" || state.fetchStatus !== "idle"
          || state.data?.organizationId !== scope.organizationId || !current || current.version !== target.version
          || current.zaloAccountId !== target.zaloAccountId || current.zaloConversationId !== target.zaloConversationId) {
          throw unverified();
        }
      };
      // Chặn ngay nếu bộ nhớ đổi trước khi React vẽ lại nút. RPC gửi thử chỉ
      // nhận mã công ty nên đọc lại nhóm đã lưu ngay trước một lượt gửi thật.
      checkTarget();
      if (scope.mode === "production") {
        try {
          await settingsQuery.refetch({ cancelRefetch: false, throwOnError: true });
        } catch {
          throw unverified();
        }
        checkTarget();
      }
      return service.sendTest(scope.organizationId);
    },
    onSettled: (_data, error) => {
      if (error instanceof UnverifiedTestTarget) return;
      void queryClient.invalidateQueries({ queryKey: settingsKey });
      void queryClient.invalidateQueries({ queryKey: [...key, "deliveries"] });
    },
  });

  const testBlocked = testMutation.error instanceof UnverifiedTestTarget;
  return { enabled, key, settingsQuery, saveMutation, testMutation, testBlocked };
}

export function useCameraAlertDeliveries(scope: CameraAlertScope, status: CameraAlertDeliveryStatus | null, repository?: CameraAlertRepository) {
  const client = useQueryClient();
  const service = repository ?? cameraAlertRepositoryFor(scope.mode);
  const enabled = scope.canView && Boolean(scope.actorId && scope.organizationId) && scope.mode !== "off";
  const key = [...cameraAlertQueryKey(scope), "deliveries", status ?? "ALL"] as const;
  return useInfiniteQuery({
    queryKey: key,
    initialPageParam: undefined as { createdAt: string; id: string } | undefined,
    queryFn: ({ queryKey, pageParam, signal }) => readAlertData(client, queryKey, signal, () => {
      // Mỗi tin có thể thuộc nhiều tòa, phải kiểm tra lại quyền với máy chủ.
      // Làm mới một lần đủ số tin đang xem, không giữ tin ngoài kết quả mới.
      const pages = pageParam ? undefined : client.getQueryData<InfiniteData<CameraAlertDeliveryPage>>(queryKey)?.pages;
      const count = pages?.reduce((sum, page) => sum + page.items.length, 0) ?? 0;
      const limit = Math.min(DELIVERY_REFRESH_LIMIT, Math.max(DELIVERY_PAGE_SIZE, count));
      return service.listDeliveries(scope.organizationId, { status: status ?? undefined, limit, before: pageParam }, signal);
    }),
    getNextPageParam: (lastPage, pages) => {
      // TanStack tự lần theo các con trỏ cũ khi refetch. Dừng ở trang vừa
      // gộp, vẫn cho phép bấm Xem tin cũ hơn bằng con trỏ mới.
      const state = client.getQueryState<InfiniteData<CameraAlertDeliveryPage>>(key);
      if (state?.fetchStatus === "fetching" && !state.fetchMeta?.fetchMore && pages !== state.data?.pages) return undefined;
      const last = lastPage.items[lastPage.items.length - 1];
      return lastPage.hasMore && last ? { createdAt: last.createdAt, id: last.id } : undefined;
    },
    enabled,
    ...ALERT_READ_POLICY,
  });
}

/** Danh sách nhóm Zalo chỉ dành cho người sửa được (máy chủ trả 42501 với người chỉ xem). */
export function useCameraAlertZaloGroups(scope: CameraAlertScope, search: string, open: boolean, repository?: CameraAlertRepository) {
  const client = useQueryClient();
  const service = repository ?? cameraAlertRepositoryFor(scope.mode);
  const term = search.trim();
  return useQuery({
    queryKey: [...cameraAlertQueryKey(scope), "zalo-groups", term],
    queryFn: ({ queryKey, signal }) => readAlertData(client, queryKey, signal, () => service.listZaloGroups(scope.organizationId, term || undefined, 200, signal)),
    enabled: open && scope.canView && Boolean(scope.actorId && scope.organizationId) && scope.mode !== "off",
    ...ALERT_READ_POLICY,
    staleTime: 30_000,
  });
}

/** Tắt báo kênh và "Đã biết" trên tab Camera; xong thì nạp lại trạng thái tắt và sự cố của toà. */
export function useCameraChannelAlertActions(
  mode: NetworkCenterMode,
  invalidateKey: readonly unknown[],
  repository?: CameraAlertRepository,
) {
  const queryClient = useQueryClient();
  const service = repository ?? cameraAlertRepositoryFor(mode);
  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: [...invalidateKey, "mutes"] }),
    queryClient.invalidateQueries({ queryKey: [...invalidateKey, "incidents"] }),
  ]);
  const setMute = useMutation({
    mutationFn: (input: CameraChannelMuteInput) => service.setChannelMute(input),
    onSuccess: refresh,
  });
  const clearMute = useMutation({
    mutationFn: ({ recorderId, channel }: { recorderId: string; channel: number }) => service.clearChannelMute(recorderId, channel),
    onSuccess: refresh,
  });
  const acknowledge = useMutation({
    mutationFn: (incidentId: string) => service.acknowledgeIncident(incidentId),
    // Success only changes incidents. A denial may mean the editor's permissions also changed.
    onSettled: (_result, error) => error ? refresh() : queryClient.invalidateQueries({ queryKey: [...invalidateKey, "incidents"] }),
  });
  return { setMute, clearMute, acknowledge };
}
