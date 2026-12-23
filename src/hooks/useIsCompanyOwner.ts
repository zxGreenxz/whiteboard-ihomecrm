// =============================================================================
// useIsCompanyOwner — cờ hiển thị "chủ công ty", KHÁC useIsOrgOwner.
//
// VÌ SAO KHÔNG DÙNG LẠI useIsOrgOwner. Hook kia gọi `is_org_owner_self_v1`, mà
// hàm đó neo `app_private.is_org_owner_v1` → chỉ khớp vai có
// `system_key = 'TENANT_OWNER'` (hoặc tên "Chủ sở hữu tổ chức"). Vai **"Chủ công
// ty"** dựng ở migration 20260811030000 cố ý là vai TỰ TẠO, `system_key = NULL`,
// nên nó KHÔNG khớp — đo trên prod 27/08/2026 với tài khoản `nguyentam`:
// `is_org_owner_v1` trả **false** cho chính chủ doanh nghiệp.
//
// Hệ quả nếu dùng nhầm hook: chủ công ty mở phiếu bỏ cọc đã duyệt thì form khoá
// read-only, không thấy công tắc KQKD, và không hiểu vì sao.
//
// Hook này gọi `is_company_owner_self_v1` — wrapper mirror ĐÚNG vị ngữ mà
// `set_forfeit_voucher_kqkd_v1` dùng ở server, để nút bấm và writer không lệch.
// Vẫn là cờ HIỂN THỊ: nó không nhận org nên trả true khi người dùng là chủ ở ít
// nhất một tổ chức. Hàng rào thật nằm ở RPC và kiểm theo đúng org của phiếu.
// =============================================================================

import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

/**
 * Vai chủ công ty đổi vài lần một năm, nhưng hook này mounted ở mọi trang.
 *
 * Bản trước để 60 giây kèm `refetchInterval` + `refetchOnWindowFocus: 'always'`:
 * ~960 request mỗi ngày mỗi người, hỏi đi hỏi lại một sự thật gần như bất biến.
 * Chủ dự án chốt 24 giờ ngày 30/08/2026.
 *
 * Vì sao cắt được mà không mất an toàn: đây chỉ là cờ HIỂN THỊ (ẩn/hiện nút).
 * Mọi thao tác vẫn đi qua RPC + RLS phía server, nên quyền vừa bị thu hồi là
 * thao tác bị chặn NGAY, dù giao diện còn vẽ nút cho tới lần nạp sau.
 */
const AUTHORIZATION_STALE_TIME = 24 * 60 * 60_000;

/** Câu hỏi dùng chung của hook dưới và lượt hỏi sớm lúc mở app (src/app/opening.ts). */
export const companyOwnerQuery = {
  queryKey: ['auth', 'is_company_owner_self'],
  queryFn: async (): Promise<boolean> => {
    const { data, error } = await supabase.rpc('is_company_owner_self_v1');
    if (error) {
      // Không đọc được quyền là lỗi nguồn; không suy ra một quyết định quyền.
      console.error('useIsCompanyOwner error:', error);
      throw error;
    }
    if (typeof data !== "boolean") throw new TypeError("Unconfirmed permission response");
    return data;
  },
  staleTime: AUTHORIZATION_STALE_TIME,
  retry: 1,
};

/** true ⇔ đang đăng nhập và là chủ công ty ở ≥1 tổ chức. */
export const useIsCompanyOwner = () => useQuery(companyOwnerQuery);
