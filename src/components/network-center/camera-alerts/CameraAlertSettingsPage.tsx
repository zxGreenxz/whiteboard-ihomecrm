import { AlertTriangle, ArrowLeft, ShieldAlert } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { LoadingState } from "@/components/loading/LoadingState";
import { Button } from "@/components/ui/button";
import { isTemporaryAlertReadError, useCameraAlertSettings, type CameraAlertScope } from "@/hooks/network-center/useCameraAlerts";
import type { NetworkCenterController } from "@/hooks/network-center/useNetworkCenter";
import { cameraAlertFailure, formatVnDateTime } from "@/lib/network-center/cameraAlertForm";
import type { CameraAlertRepository, CameraAlertSettingsPatch, CameraAlertSettingsView } from "@/lib/network-center/cameraContracts";
import { CameraAlertDeliveryLog } from "./CameraAlertDeliveryLog";
import { CameraAlertSettingsForm } from "./CameraAlertSettingsForm";

const NO_VIEW_PERMISSION = "Bạn chưa có quyền xem cài đặt cảnh báo camera của công ty này (cần quyền xem Trung tâm mạng ở ít nhất một toà).";

const SettingsForm = memo(CameraAlertSettingsForm);
const DeliveryLog = memo(CameraAlertDeliveryLog);

export type CameraAlertPageController = Pick<NetworkCenterController, "actor" | "canView" | "mode" | "isDemo" | "physicalBuildings">;

/**
 * Cài đặt cảnh báo camera — CẤP CÔNG TY (spec 2026-11-24 §6). Đặt ở
 * /network-center/camera-alerts chứ không ở tab "Cài đặt" của toà: tab đó là
 * chính sách router của MỘT toà, còn cài đặt này áp cho mọi toà của công ty.
 */
type SettingsPageProps = {
  controller: CameraAlertPageController;
  organizationId: string | null;
  organizationName?: string | null;
  repository?: CameraAlertRepository;
};

export function CameraAlertSettingsPage(props: SettingsPageProps) {
  const { controller, organizationId } = props;
  const key = [controller.actor.id, organizationId, controller.mode, controller.canView].join(":");
  return <ScopedSettings key={key} {...props} />;
}

function ScopedSettings({ controller, organizationId, organizationName, repository }: SettingsPageProps) {
  const scope = useMemo<CameraAlertScope>(() => ({
    actorId: controller.actor.id, organizationId: organizationId ?? "", mode: controller.mode, canView: controller.canView,
  }), [controller.actor.id, organizationId, controller.mode, controller.canView]);
  const { settingsQuery, saveMutation, testMutation, testBlocked } = useCameraAlertSettings(scope, repository);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const buildingNames = useMemo(
    () => new Map(controller.physicalBuildings.map((building) => [building.id, building.name])),
    [controller.physicalBuildings],
  );
  // Bản mà form đang sửa. Form sạch thì luôn theo bản mới nhất của máy chủ; form
  // đang có thay đổi chưa lưu thì GIỮ bản cũ và báo "có bản mới" thay vì dựng lại
  // form dưới tay người dùng (lần nạp nền do "Làm mới", realtime, tin thử…).
  const [pinned, setPinned] = useState<CameraAlertSettingsView | null>(null);
  const readFailure = cameraAlertFailure(settingsQuery.error, "tải cài đặt cảnh báo camera", NO_VIEW_PERMISSION);
  // Chỉ bản đang sửa được giữ qua lỗi mạng. Khi quyền/phiên bị từ chối, bỏ cả
  // bản ghim để lỗi mạng tiếp theo không thể làm hiện lại dữ liệu bị chặn.
  const keepDraft = pinned && settingsQuery.isError && isTemporaryAlertReadError(settingsQuery.error);
  const latest = settingsQuery.isSuccess || keepDraft ? settingsQuery.data : undefined;
  useEffect(() => {
    if (!latest?.canEdit) {
      setPinned(null);
      setSavedAt(null);
    }
  }, [latest?.canEdit]);
  const trackDraft = useCallback((dirty: boolean) => {
    setPinned(current => dirty && latest?.canEdit ? current ?? latest : null);
  }, [latest]);
  const [generation, setGeneration] = useState(0);
  const pinnedValid = pinned && latest && pinned.organizationId === latest.organizationId ? pinned : null;
  // Chỉ giữ nội dung đang sửa. Quyền thao tác luôn lấy từ phản hồi mới nhất.
  const base = latest?.canEdit && pinnedValid ? pinnedValid : latest;
  const newerOnServer = Boolean(base && latest && (
    latest.settings.version !== base.settings.version
    || latest.settings.zaloConversationId !== base.settings.zaloConversationId
    || latest.settings.zaloAccountId !== base.settings.zaloAccountId
    || (saveMutation.variables?.expectedVersion === base.settings.version
      && cameraAlertFailure(saveMutation.error, "").kind === "conflict")
  ));
  const view = useMemo(() => {
    if (!latest || !base || base === latest) return latest;
    return { ...base, canEdit: latest.canEdit, today: latest.today, zalo: newerOnServer ? base.zalo : latest.zalo };
  }, [base, latest, newerOnServer]);
  const { refetch } = settingsQuery;
  const { mutateAsync: saveSettings } = saveMutation;
  const reload = async () => {
    const result = await refetch({ cancelRefetch: false });
    if (!result.isSuccess) return;
    setSavedAt(null);
    setPinned(null);
    setGeneration((value) => value + 1);
  };
  const save = useCallback(async (expectedVersion: number, patch: CameraAlertSettingsPatch) => {
    const next = await saveSettings({ expectedVersion, patch });
    setPinned(null);
    setSavedAt(Date.now());
    return next;
  }, [saveSettings]);

  let body;
  if (!controller.canView) {
    body = <StateNote icon="denied" text="Bạn không có quyền xem Trung tâm mạng." />;
  } else if (!organizationId) {
    body = <StateNote icon="warn" text="Chưa xác định được công ty. Chọn công ty ở góc trên của iHomeCRM rồi mở lại trang này." />;
  } else if (settingsQuery.isPending) {
    body = <LoadingState label="cài đặt cảnh báo camera" variant="cards" rows={4} />;
  } else if (!view) {
    // Chưa có dữ liệu, hoặc máy chủ vừa từ chối quyền / phiên hết hạn: không để form cũ mở để sửa.
    body = <StateNote icon={readFailure.kind === "permission" ? "denied" : "warn"} text={readFailure.text}
      retry={() => void refetch({ cancelRefetch: false })} />;
  } else {
    body = (
      <>
        {settingsQuery.isError ? (
          <StateNote icon="warn" text={`Chưa tải lại được cài đặt mới nhất — đang giữ bản trên màn hình. ${readFailure.text}`}
            retry={() => void refetch({ cancelRefetch: false })} />
        ) : null}
        {newerOnServer ? (
          <div className="nc-locked-note nc-display-note" role="alert">
            <AlertTriangle aria-hidden="true" />
            <p className="flex-1">Có người vừa sửa cài đặt này. Bấm “Tải lại” để xem bản mới nhất — thay đổi chưa lưu trên màn hình sẽ bỏ.</p>
            <Button type="button" variant="outline" disabled={settingsQuery.isFetching} onClick={() => void reload()}>Tải lại</Button>
          </div>
        ) : null}
        {testBlocked && !newerOnServer && settingsQuery.isSuccess ? (
          <p className="nc-inline-feedback nc-tone-warn" role="alert">Chưa gửi tin thử. Kiểm tra lại tài khoản và nhóm Zalo đang nhận cảnh báo.</p>
        ) : null}
        {savedAt ? <p className="nc-inline-feedback nc-tone-good" role="status">Đã lưu cài đặt lúc {formatVnDateTime(savedAt)}.</p> : null}
        <SettingsForm
          // Dựng lại form khi bản gốc đổi (lưu xong, Tải lại, hoặc form sạch nhận bản mới).
          key={`${view.organizationId}:${view.settings.version}:${view.settings.zaloAccountId}:${view.settings.zaloConversationId}:${view.canEdit}:${generation}`}
          view={view}
          scope={scope}
          repository={repository}
          isDemo={controller.isDemo}
          conflict={newerOnServer}
          settingsConfirmed={settingsQuery.isSuccess && settingsQuery.fetchStatus === "idle"}
          onDirtyChange={trackDraft}
          onSave={save}
          onTest={testMutation.mutateAsync}
        />
        <DeliveryLog scope={scope} repository={repository} buildingNames={buildingNames} />
      </>
    );
  }

  return (
    <div className="nc-page-stack">
      <section className="nc-page-heading">
        <div>
          <Link to="/network-center" className="nc-inline-back"><ArrowLeft aria-hidden="true" /> Danh sách mạng</Link>
          <h2>Cảnh báo camera</h2>
          <p className="nc-eyebrow">Toàn công ty{organizationName ? ` · ${organizationName}` : ""} / {controller.isDemo ? "dữ liệu mô phỏng" : "dữ liệu trực tiếp"}</p>
          <p>Chọn loại sự cố cần báo, cách báo và nhóm Zalo nhận tin. Cài đặt áp dụng cho mọi toà của công ty; từng kênh camera tắt báo ở tab Camera của toà.</p>
        </div>
      </section>
      {body}
    </div>
  );
}

function StateNote({ icon, text, retry }: { icon: "denied" | "warn"; text: string; retry?: () => void }) {
  return (
    <div className="nc-locked-note nc-display-note" role="alert">
      {icon === "denied" ? <ShieldAlert aria-hidden="true" /> : <AlertTriangle aria-hidden="true" />}
      <p className="flex-1">{text}</p>
      {retry ? <Button type="button" variant="outline" onClick={retry}>Thử lại</Button> : null}
    </div>
  );
}
