// =============================================================
// Cầu nối service worker ↔ app. (21/10/2026, plan realtime + thông báo, C4/C5/C7.)
//
// Phía phát: public/sw.js (hợp đồng ở đầu file đó). Phía nhận ở đây:
//   push-received             ⇒ làm tươi hộp thư ngay (không chờ realtime).
//   notification-click        ⇒ xác nhận cho SW (để SW thôi tải lại trang), đánh dấu
//                               đã đọc các id, đổi công ty nếu push thuộc công ty khác
//                               mà người dùng là thành viên, rồi điều hướng SPA qua
//                               resolveNotificationUrl (allow-list + kiểm quyền).
//   ?__pn=<ids>&__porg=<id>   ⇒ cùng việc trên khi SW phải mở TAB MỚI; mỗi URL xử lý
//                               một lần rồi gỡ hai tham số khỏi URL (trang đích đã đúng).
//                               Khoá riêng của cầu nối — KHÔNG đụng `?org=` của trang
//                               báo cáo KQKD (NOTIF-CLIENT-1: hai bên từng ghi đè nhau vô hạn).
//   push-subscription-changed ⇒ đối chiếu lại đăng ký push với máy chủ; SW không tự đăng
//                               ký lại được (endpoint null) thì app đăng ký lại bằng khoá
//                               VAPID của app nếu máy từng có dòng (NOTIF-CLIENT-7).
// Url không nằm trong allow-list ⇒ về '/my-day' (khớp đích dự phòng của SQL), không
// "bấm mà không đi đâu" (NOTIF-CLIENT-5).
// Kèm theo, cấp app:
//   - số chưa đọc CỦA CÔNG TY ĐANG CHỌN ⇒ số trên icon PWA; về 0 ⇒ đóng thông báo hộp thư
//     của công ty đó (và thông báo không gắn công ty) trên màn khoá — NOTIF-CLIENT-4;
//   - có phiên + đã chốt công ty ⇒ ensurePushSubscription() một lần mỗi tài khoản;
//   - có phiên + đã chốt công ty ⇒ quét nền dấu «chờ đối chiếu» (đợt 11, `usePendingSweepOnOpen`).
//
// VÌ SAO MOUNT TRONG CÂY ROUTE (src/app/routes/index.tsx) CHỨ KHÔNG Ở AppProviders
//   Cần cả `selectOrganization` (OrganizationProvider, nằm trong AppProviders) lẫn
//   `navigate` (BrowserRouter, nằm NGOÀI AppProviders — xem App.tsx). Chỗ duy nhất
//   có đủ hai là bên trong BrowserRouter, cạnh RouteTreeCommit.
// =============================================================

import { useEffect, useRef, useState, type ReactElement } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { useOrganization } from "@/contexts/OrganizationContext";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { useUnreadNotificationsCount } from "@/hooks/useNotifications";
import { useMarkNotificationsRead } from "@/hooks/useMarkNotificationsRead";
import { usePendingSweepOnOpen } from "@/hooks/usePendingSweepOnOpen";
import { importInBackground } from "@/lib/chunkReload";
import { NOTIFICATION_FALLBACK_URL, resolveNotificationUrl } from "@/lib/notificationRoutes";
import { capNhatSoTrenIcon, dongMoiThongBaoHopThu } from "@/lib/push/osNotifications";
import { docThamSoMoApp, docTinServiceWorker } from "@/lib/push/swMessages";
import { hasPublicIosPush, nativePush, readAppleTap, type AppleTap } from './appleBridge';

/** Chờ đổi công ty tối đa chừng này; quá hạn thì vẫn điều hướng (RLS vẫn là hàng rào). */
export const CHO_DOI_CONG_TY_MS = 8_000;

interface ViecBamPush {
  apple?: AppleTap;
  /** null ⇒ đã ở đúng trang (mở từ tab mới), chỉ cần đánh dấu đọc / đổi công ty. */
  url: string | null;
  notificationIds: string[];
  organizationId: string | null;
}

/**
 * `doiMoi` = tin push-subscription-changed của SW. Endpoint mới null (SW không tự đăng ký
 * lại được) ⇒ thử khôi phục bằng khoá VAPID của app; còn lại ⇒ đối chiếu như thường.
 */
async function doiChieuDangKyPush(
  organizationId: string | null,
  doiMoi?: { endpoint: string | null; oldEndpoint: string | null },
): Promise<void> {
  try {
    const push = await importInBackground(() => import("@/lib/push"));
    if (doiMoi && doiMoi.endpoint === null) await push.recoverPushAfterBrowserChange(doiMoi.oldEndpoint, organizationId);
    else await push.ensurePushSubscription(organizationId);
  } catch (error) {
    console.warn("[push] chưa đối chiếu được đăng ký push của máy này", error);
  }
}

/**
 * Số chưa đọc trên icon ứng dụng, của CÔNG TY ĐANG CHỌN (cùng số với chuông; xem capNhatSoTrenIcon). Chỉ gắn khi đã chốt
 * công ty: hỏi sớm hơn thì nhận số chưa lọc công ty, bị bỏ ngay sau đó và tốn thêm một lệnh mỗi lần mở app.
 * Về 0 chỉ đóng thông báo của công ty đó — công ty khác có thể còn việc chờ.
 */
function SoChuaDocTrenIcon({ organizationId }: { organizationId: string | null }): null {
  const { data: soChuaDoc } = useUnreadNotificationsCount();
  useEffect(() => {
    if (typeof soChuaDoc !== "number") return;
    capNhatSoTrenIcon(soChuaDoc);
    if (soChuaDoc === 0) void dongMoiThongBaoHopThu(organizationId);
  }, [soChuaDoc, organizationId]);
  return null;
}

export function ServiceWorkerBridge(): ReactElement | null {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const { data: user, isSuccess: authResolved } = useAuth();
  const userId = user?.id ?? null;
  const { selectedOrganizationId, organizations, selectOrganization, isLoading: dangTaiCongTy } = useOrganization();
  const { data: perms, isLoading: dangTaiQuyen } = useMyPermissions();
  const danhDau = useMarkNotificationsRead();
  const danhDauRef = useRef(danhDau.mutate);
  danhDauRef.current = danhDau.mutate;
  // Việc cấp app thứ ba gắn ở đây (đợt 11): quét nền dấu «chờ đối chiếu» của người đang đăng nhập. Cầu nối là gói nạp lười
  // có sẵn cả người dùng lẫn công ty đang chọn, nên gói entry (đang sát ngưỡng bundle-inventory) không mang thêm byte nào.
  usePendingSweepOnOpen(userId, selectedOrganizationId);

  const [viec, setViec] = useState<ViecBamPush | null>(null);
  const daDanhDau = useRef<ViecBamPush | null>(null);
  const yeuCauDoiCongTy = useRef<{ viec: ViecBamPush; luc: number } | null>(null);
  // Nhịp hẹn giờ: tăng khi hết hạn chờ đổi công ty để effect xử lý chạy lại.
  const [nhip, setNhip] = useState(0);
  const congTyRef = useRef(selectedOrganizationId);
  congTyRef.current = selectedOrganizationId;

  useEffect(() => {
    if (hasPublicIosPush() && authResolved && user === null) {
      void nativePush('suspend').catch(error => console.warn('[push] chưa dừng thông báo khi mất phiên', error));
    }
  }, [authResolved, user]);

  useEffect(() => {
    if (!hasPublicIosPush() || !userId) return;
    let alive = true;
    const receive = async () => {
      try {
        const tap = await readAppleTap();
        if (!alive || !tap) return;
        if (tap.userId !== userId) { await nativePush('ack', tap.id); return; }
        setViec(previous => previous?.apple?.id === tap.id ? previous : { ...tap, apple: tap });
      } catch (error) { console.warn('[push] chưa đọc được thông báo đã chạm trên iPhone', error); }
    };
    window.addEventListener('ihome-public-push-tap', receive);
    void receive();
    return () => { alive = false; window.removeEventListener('ihome-public-push-tap', receive); };
  }, [userId]);

  // ---- Tin từ service worker ----
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const container = navigator.serviceWorker;
    const onMessage = (event: MessageEvent) => {
      const tin = docTinServiceWorker(event.data);
      if (!tin) return;
      if (tin.type === "push-received") {
        void queryClient.invalidateQueries({ queryKey: ["notifications"] });
        return;
      }
      if (tin.type === "push-subscription-changed") {
        void doiChieuDangKyPush(congTyRef.current, { endpoint: tin.endpoint, oldEndpoint: tin.oldEndpoint });
        return;
      }
      // Báo SW "đã nhận" TRƯỚC mọi việc khác: SW chờ tối đa 1,5 s rồi tự tải lại trang.
      event.ports[0]?.postMessage({ type: "notification-click-ack" });
      setViec({ url: tin.url, notificationIds: tin.notificationIds, organizationId: tin.organizationId });
    };
    container.addEventListener("message", onMessage);
    return () => container.removeEventListener("message", onMessage);
  }, [queryClient]);

  // ---- Mở app từ push khi không có tab nào: ?__pn=&__porg= ----
  // Đọc MỖI KHI URL mang tham số, không chỉ lần đầu: chưa đăng nhập thì ProtectedRoute
  // gói cả query vào /login?next=… và tham số chỉ quay lại URL sau khi đăng nhập xong.
  // Nhưng mỗi URL chỉ xử lý MỘT lần (ref theo path+search đã xử lý): render lại hay
  // effect chạy lại với cùng URL không được đánh dấu/đổi công ty lần nữa.
  const daXuLyUrl = useRef<string | null>(null);
  useEffect(() => {
    if (location.pathname === "/login") return;
    const thamSo = docThamSoMoApp(location.search);
    if (!thamSo) return;
    const khoa = location.pathname + location.search;
    if (daXuLyUrl.current === khoa) return;
    daXuLyUrl.current = khoa;
    // Gỡ tham số NGAY (replace): F5 hay chia sẻ link không lặp lại việc đánh dấu. Chỉ gỡ
    // hai khoá của cầu nối — query còn lại của trang đích (kể cả `org`) giữ nguyên.
    navigate({ pathname: location.pathname, search: thamSo.conLai, hash: location.hash }, { replace: true });
    setViec({ url: null, notificationIds: thamSo.notificationIds, organizationId: thamSo.organizationId });
  }, [location.hash, location.pathname, location.search, navigate]);

  // ---- Xử lý một lần bấm push ----
  useEffect(() => {
    if (!viec || !userId) return;
    if (viec.apple && viec.apple.userId !== userId) { setViec(null); return; }
    if (!viec.apple && daDanhDau.current !== viec) {
      daDanhDau.current = viec;
      if (viec.notificationIds.length > 0) danhDauRef.current(viec.notificationIds);
    }
    if (dangTaiCongTy) return;
    const congTyDich = viec.organizationId;
    // Không thuộc công ty của push (đã bị gỡ khỏi công ty đó) ⇒ không đổi; RLS lo phần dữ liệu.
    if (congTyDich !== null && congTyDich !== selectedOrganizationId && organizations.some((o) => o.id === congTyDich)) {
      const daYeuCau = yeuCauDoiCongTy.current;
      if (daYeuCau?.viec !== viec) {
        yeuCauDoiCongTy.current = { viec, luc: Date.now() };
        selectOrganization(congTyDich);
        const timer = setTimeout(() => setNhip((n) => n + 1), CHO_DOI_CONG_TY_MS);
        return () => clearTimeout(timer);
      }
      if (Date.now() - daYeuCau.luc < CHO_DOI_CONG_TY_MS) {
        const timer = setTimeout(() => setNhip((n) => n + 1), CHO_DOI_CONG_TY_MS - (Date.now() - daYeuCau.luc));
        return () => clearTimeout(timer);
      }
      console.warn("[push] chưa đổi được sang công ty của thông báo — mở trang ở công ty đang chọn");
    }
    if (viec.url === null) {
      setViec(null);
      return;
    }
    // Quyền phải là quyền của công ty ĐÍCH: đợi useMyPermissions nạp xong sau khi đổi.
    if (dangTaiQuyen) return;
    if (viec.apple) {
      const inScope = !congTyDich || congTyDich === selectedOrganizationId;
      const first = viec.notificationIds[0];
      const destination = first && inScope ? '/notifications?thongBao=' + first
        : inScope && viec.url && viec.url !== '/' ? resolveNotificationUrl(viec.url, perms) : null;
      setViec(null);
      navigate(destination ?? '/notifications');
      void nativePush('ack', viec.apple.id).catch(error => console.warn('[push] chưa xác nhận lượt mở trên iPhone', error));
      return;
    }
    // Url lạ/không nằm trong allow-list ⇒ đích dự phòng như SQL (url NULL ⇒ '/my-day'),
    // không để bấm push mà không đi đâu.
    const dich = resolveNotificationUrl(viec.url, perms) ?? NOTIFICATION_FALLBACK_URL;
    setViec(null);
    navigate(dich);
  }, [viec, userId, dangTaiCongTy, selectedOrganizationId, organizations, selectOrganization, dangTaiQuyen, perms, navigate, nhip]);

  useEffect(() => {
    // Đăng xuất: icon không được giữ số của tài khoản vừa thoát.
    if (!userId) capNhatSoTrenIcon(0);
  }, [userId]);

  // ---- Đối chiếu đăng ký push một lần mỗi tài khoản, khi đã chốt công ty ----
  const daDoiChieu = useRef<string | null>(null);
  useEffect(() => {
    if (!hasPublicIosPush() || !userId || !selectedOrganizationId) return;
    const sync = () => { void doiChieuDangKyPush(selectedOrganizationId); };
    const onVisible = () => { if (document.visibilityState === 'visible') sync(); };
    window.addEventListener('ihome-public-push-token', sync);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('ihome-public-push-token', sync);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [userId, selectedOrganizationId]);
  useEffect(() => {
    if (!userId) { daDoiChieu.current = null; return; }
    if (!selectedOrganizationId || daDoiChieu.current === userId) return;
    daDoiChieu.current = userId;
    void doiChieuDangKyPush(selectedOrganizationId);
  }, [userId, selectedOrganizationId]);

  return userId && !dangTaiCongTy ? <SoChuaDocTrenIcon organizationId={selectedOrganizationId} /> : null;
}

export default ServiceWorkerBridge;
