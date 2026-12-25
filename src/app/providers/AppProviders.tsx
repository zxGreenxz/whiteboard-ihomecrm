import type { ReactNode } from "react";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import ErrorBoundary from "@/components/errors/ErrorBoundary";
import { PendingValveHost } from "@/components/shared/PendingValveHost";
import { RealtimeDataSync } from "@/hooks/useRealtimeDataSync";
import { NotificationsRealtime } from "@/hooks/useNotifications";
import { TamTruKetQuaSync } from "@/hooks/useTamTruKetQuaSync";
import { OrganizationProvider } from "@/contexts/OrganizationContext";
import { ReconcileProvider } from "@/components/bank-reconcile/ReconcileProvider";
import { AuthCacheSync } from "./AuthCacheSync";
import { QueryProvider } from "./QueryProvider";

/**
 * Mọi provider cấp app, gom một chỗ — P1.2 của plan.
 *
 * THỨ TỰ LỒNG NHAU Ở ĐÂY LÀ HỢP ĐỒNG, KHÔNG PHẢI THẨM MỸ
 *   `AuthCacheSync`, `RealtimeDataSync` và `NotificationsRealtime` đều gọi
 *   `useQueryClient()`, nên chúng BẮT BUỘC nằm trong `QueryProvider`. Đặt nhầm ra
 *   ngoài thì lỗi chỉ xuất hiện lúc chạy, ở lần render đầu, dưới dạng "No
 *   QueryClient set" — tức trắng màn hình ngay khi mở app.
 *
 *   `ErrorBoundary` bọc ba cái đó để một lỗi trong listener realtime không hạ cả
 *   cây, nhưng nằm TRONG QueryProvider chứ không ngoài — nếu không, chính lỗi
 *   thiếu QueryClient lại không có ai bắt.
 *
 * VÌ SAO KHÔNG CÓ BrowserRouter Ở ĐÂY
 *   Router thuộc về phần ĐIỀU HƯỚNG, và test render một màn lẻ thường muốn dựng
 *   provider mà tự cấp `MemoryRouter` của mình. Gộp vào đây sẽ buộc mọi test phải
 *   nhận cả BrowserRouter thật.
 *
 * VÌ SAO KHÔNG TÁCH RIÊNG `RealtimeProviders.tsx` — quyết định 08/08/2026
 *   Plan liệt kê một file riêng cho nhóm realtime. Cố ý KHÔNG tách, và ghi ở đây
 *   để lần sau không ai coi đó là việc bỏ quên:
 *
 *   Hiện có ĐÚNG HAI listener (`RealtimeDataSync`, `NotificationsRealtime`), và cả
 *   hai bị ràng buộc bởi chính hợp đồng thứ tự lồng nhau ở trên — chúng phải nằm
 *   trong `QueryProvider` và trong `ErrorBoundary`. Tách ra file khác không gỡ được
 *   ràng buộc đó; nó chỉ chuyển ràng buộc sang một chỗ mà người đọc AppProviders
 *   không còn nhìn thấy. Đổi một file 52 dòng đọc hết trong một màn hình lấy hai
 *   file phải đọc chéo là lỗ, không phải lãi.
 *
 *   ĐIỀU KIỆN ĐỔI Ý: khi có listener realtime THỨ BA. Lúc đó nhóm đủ lớn để tên
 *   file mang thông tin, và việc đọc chéo mới trả đủ giá.
 */
export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <QueryProvider>
      <TooltipProvider>
        <ErrorBoundary>
          <Toaster />
          <Sonner />
          {/* Hộp cảnh báo dùng chung khi một lần ghi bị chặn bởi dấu «chờ đối chiếu» của lần
              gửi trước. Gắn một lần ở đây để mọi màn dùng chung, không sửa từng form. Hộp nạp lười:
              chỉ tải khi có lần ghi đầu tiên bị chặn, để gói tải đầu không phình. */}
          <PendingValveHost />
          {/* Listener auth giữ cache ['auth','user'] / ['auth','session'] tươi.
              Trước đây đăng ký ở module scope ngay trong App.tsx và vứt luôn
              subscription; xem AuthCacheSync để biết vì sao phải có cleanup. */}
          <AuthCacheSync />
          {/* Hub realtime nghiệp vụ: invalidate + hâm cache prefetch khi
              invoices/income_expenses/contracts/jobs/customers đổi. */}
          <RealtimeDataSync />
          {/* Nghe extension iHome Tạm trú báo "cổng vừa nhận hồ sơ" rồi ghi mã
              vào sổ ngay, kể cả khi tab CRM đang ở nền. */}
          <TamTruKetQuaSync />
          {/* Kênh realtime RIÊNG cho hộp thư: hub trên không khai được filter nên
              mỗi thông báo của một người sẽ đánh thức tất cả. Kênh này lọc
              user_id=eq.<uid> ngay ở server. */}
          <NotificationsRealtime />
          {/* Khái niệm "tổ chức hiện tại" (GĐ9). Nằm TRONG QueryProvider vì nó
              dùng useQuery, và trong ErrorBoundary vì RPC hỏng thì chỉ mất phần
              hiển thị tổ chức chứ không được hạ cả cây. Đặt sau các listener để
              chúng không phải chờ một lần gọi mạng nữa mới đăng ký được. */}
          <OrganizationProvider><ReconcileProvider>{children}</ReconcileProvider></OrganizationProvider>
        </ErrorBoundary>
      </TooltipProvider>
    </QueryProvider>
  );
}
