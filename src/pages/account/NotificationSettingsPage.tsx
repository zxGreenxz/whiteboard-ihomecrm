import { useState } from "react";
import { PushSetupNotice } from "@/components/notifications/PushSetupNotice";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft, BellRing, ListTodo } from "lucide-react";
import "@/styles/mobileApp.css";
import MainLayout from "@/components/layout/MainLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/components/loading/LoadingState";
import { usePhoneViewport } from "@/hooks/use-mobile";
import { useOrganization } from "@/contexts/OrganizationContext";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { canUse } from "@/lib/permissionPages";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import NotificationMembers from "@/components/notifications/NotificationMembers";
import PushNotificationSettings from "@/components/notifications/PushNotificationSettings";
import PushDevicesCard from "@/components/notifications/PushDevicesCard";
import NotificationPreferencesCard from "@/components/notifications/NotificationPreferencesCard";
import NotificationQuietHoursCard from "@/components/notifications/NotificationQuietHoursCard";
import NotificationOrgConfigCard from "@/components/notifications/NotificationOrgConfigCard";
import NotificationDeliveryHealthCard from "@/components/notifications/NotificationDeliveryHealthCard";

/** Đường mở thẳng ô "Nhắc hẹn" của trang Việc của tôi (PersonalTasksPage đọc `?mo=nhac-hen`). */
export const PERSONAL_TASK_REMINDER_SETTINGS_URL = "/viec-cua-toi?mo=nhac-hen";

function DeviceRemindersCard() {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ListTodo className="h-5 w-5" />
          Nhắc trên thiết bị
        </CardTitle>
        <CardDescription>
          Nhắc hẹn của "Việc của tôi" là nhắc cục bộ trên thiết bị này: cài đặt lưu trong trình duyệt,
          chỉ chạy khi trang Việc của tôi đang mở và không đi qua máy chủ — khác với các thông báo ở trên.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button asChild variant="outline" size="sm">
          <Link to={PERSONAL_TASK_REMINDER_SETTINGS_URL}>Mở cài đặt nhắc hẹn của Việc của tôi</Link>
        </Button>
      </CardContent>
    </Card>
  );
}

export function NotificationSettingsContent() {
  const { selectedOrganizationId, organization, isLoading: orgLoading, isError: orgError, isMultiOrg, refetchOrganizations } = useOrganization();
  const { data: perms } = useMyPermissions();
  const canView = canUse(perms, "settings", "view");
  const canEdit = canUse(perms, "settings", "edit");

  const org = !orgLoading && !orgError && selectedOrganizationId;
  const showAdmin = canView && !!org;
  // Chỉ mở dữ liệu quản trị khi người dùng yêu cầu, giữ bản nháp khi đổi mục.
  const location = useLocation();
  const [current, setCurrent] = useState<{ org: string | null; key: string; tab: string } | null>(null);
  const tab = current?.org === selectedOrganizationId && current?.key === location.key
    ? current.tab : new URLSearchParams(location.search).get("tab") === "device" ? "device" : "mine";
  const changeTab = (value: string) => {
    if (value === "org") setOpenedOrg(selectedOrganizationId);
    setCurrent({ org: selectedOrganizationId, key: location.key, tab: value });
  };
  const [openedOrg, setOpenedOrg] = useState<string | null>(null);

  return (
    <Tabs key={selectedOrganizationId} value={showAdmin || tab === "device" ? tab : "mine"} onValueChange={changeTab} className="min-w-0 space-y-4">
      <TabsList aria-label="Phạm vi thông báo" className="flex h-auto w-full flex-wrap justify-start gap-1 sm:w-fit">
        <TabsTrigger value="mine" className="min-h-10 grow px-2 text-xs sm:px-4 sm:text-sm">Của tôi</TabsTrigger>
        {showAdmin && <TabsTrigger value="people" className="min-h-10 grow px-2 text-xs sm:px-4 sm:text-sm">Thành viên</TabsTrigger>}
        {showAdmin && <TabsTrigger value="org" className="min-h-10 grow px-2 text-xs sm:px-4 sm:text-sm">Công ty</TabsTrigger>}
        <TabsTrigger value="device" className="min-h-10 grow px-2 text-xs sm:px-4 sm:text-sm">Thiết bị</TabsTrigger>
      </TabsList>
      <TabsContent value="device" className="max-w-3xl space-y-4">
        <PushNotificationSettings />
        <PushDevicesCard />
        <DeviceRemindersCard />
      </TabsContent>
      {orgLoading ? (
        <LoadingState label="công ty đang chọn" variant="cards" rows={2} onRetry={() => void refetchOrganizations()} />
      ) : orgError ? (
        <Card><CardContent className="space-y-3 p-4">
          <p role="alert">Chưa tải được danh sách công ty của bạn nên chưa đọc được tuỳ chọn thông báo.</p>
          <Button variant="outline" onClick={() => void refetchOrganizations()}>Tải lại</Button>
        </CardContent></Card>
      ) : (
        <>
          {organization && <p className="text-sm text-muted-foreground">
            Áp dụng cho <b className="text-foreground">{organization.name}</b>
            {isMultiOrg ? ". Đổi công ty đang chọn để chỉnh thông báo của công ty khác." : "."}
          </p>}
          <TabsContent forceMount value="mine" className="max-w-3xl space-y-4 data-[state=inactive]:hidden">
            <PushSetupNotice openDevice={() => changeTab("device")} />
            <NotificationPreferencesCard organizationId={selectedOrganizationId} />
            <NotificationQuietHoursCard organizationId={selectedOrganizationId} />
          </TabsContent>
          {showAdmin && org && <>
            <TabsContent value="people">
              <NotificationMembers organizationId={org} canEdit={canEdit} />
            </TabsContent>
            <TabsContent forceMount={openedOrg === org ? true : undefined} value="org" className="max-w-3xl space-y-4 data-[state=inactive]:hidden">
              <NotificationOrgConfigCard organizationId={org} organizationName={organization?.name ?? null} canEdit={canEdit} />
              <NotificationDeliveryHealthCard organizationId={org} />
            </TabsContent>
          </>}
        </>
      )}
    </Tabs>
  );
}

/**
 * Có trang trước TRONG APP không? React Router ghi `idx` vào history.state cho mỗi mục nó đẩy;
 * `idx > 0` ⇒ quay lại vẫn ở trong app (vào từ bánh răng ở /notifications, từ chuông…). Mở thẳng
 * link/tab mới thì idx = 0 — navigate(-1) sẽ rời app, nên về trang Tài khoản.
 */
function coTrangTruocTrongApp(): boolean {
  if (typeof window === "undefined") return false;
  const idx = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof idx === "number" && idx > 0;
}

function NotificationSettingsMobile() {
  const navigate = useNavigate();
  const quayLai = () => {
    if (coTrangTruocTrongApp()) navigate(-1);
    else navigate("/account/profile");
  };
  return (
    <div className="cm-stage">
      <div className="cm-app">
        <div className="route route-anim">
          <div className="mtop">
            <button className="mback" onClick={quayLai} aria-label="Quay lại">
              <ArrowLeft />
            </button>
            <div className="mtitle">
              <h1>Cài đặt thông báo</h1>
              <p>Theo chức năng và người nhận</p>
            </div>
          </div>
          <div className="mbody">
            <NotificationSettingsContent />
          </div>
        </div>
      </div>
    </div>
  );
}

export default function NotificationSettingsPage() {
  const isPhone = usePhoneViewport();
  if (isPhone) return <NotificationSettingsMobile />;
  return (
    <MainLayout title="Cài đặt thông báo" subtitle="Chọn người nhận và kênh theo từng nhóm chức năng" icon={BellRing}>
      <div className="max-w-5xl">
        <NotificationSettingsContent />
      </div>
    </MainLayout>
  );
}
