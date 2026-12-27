import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { getSessionUserId } from "@/lib/authSession";
import { openingDirectory } from "@/lib/openingReads";

/**
 * Mirror của SQL function `public.is_admin()` (xem migration
 * 20260506000002_admin_bypass_rls.sql).
 *
 * Trả về true khi current user có ít nhất 1 staff_assignment với role thoả:
 *   - role.permissions @> '{"__superadmin": true}', HOẶC
 *   - role.name = 'Admin'
 *
 * Dùng để mở khoá UI cho super admin (vd cho phép sửa phiếu thu/chi của bất
 * kỳ ai ở bất kỳ trạng thái — RLS đã bypass cho admin nên server đã sẵn sàng).
 */
export const useIsAdmin = () => {
  return useQuery({
    queryKey: ["auth", "is_admin"],
    queryFn: async (): Promise<boolean> => {
      const { data, error } = await supabase.rpc("is_admin");
      if (error) {
        console.error("useIsAdmin error:", error);
        throw error;
      }
      if (typeof data !== "boolean") throw new TypeError("Unconfirmed permission response");
      return data;
    },
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });
};

/**
 * Cờ is_super trong gói danh bạ công ty đọc lúc mở app — do CHÍNH public.is_super_admin() trả, cho đúng người đang đăng
 * nhập. null = không dùng được (không có, hỏng, khác người) ⇒ hỏi thẳng server.
 */
async function openingSuperFlag(): Promise<boolean | null> {
  const userId = await getSessionUserId();
  const reading = openingDirectory.take(userId, "is-super");
  if (!reading) return null;
  const payload = await reading;
  if (!payload || typeof payload !== "object" || !("is_super" in payload) || !("user_id" in payload)) return null;
  return payload.user_id === userId && typeof payload.is_super === "boolean" ? payload.is_super : null;
}

/**
 * Mirror của SQL `public.is_super_admin()` (migration
 * 20260506000003_super_admin_tier.sql): true khi auth.uid() ∈ super_admins.
 *
 * KHÁC `useIsAdmin` (gồm cả role Admin của tenant): đây là tier cao nhất,
 * cross-tenant. Dùng để gate đúng các thao tác CHỈ super admin (vd khôi phục
 * phiếu thu/chi đã huỷ) — khớp chính xác guard của RPC restore_income_expense,
 * tránh hiện nút cho người mà RPC sẽ từ chối.
 */
export const useIsSuperAdmin = () => {
  return useQuery({
    queryKey: ["auth", "is_super_admin"],
    queryFn: async (): Promise<boolean> => {
      try {
        const early = await openingSuperFlag();
        if (early !== null) return early;
      } catch (error) {
        // Gói danh bạ chỉ là đường tắt: đọc nó hỏng thì hỏi thẳng server ngay dưới đây, như khi không có gói.
        console.warn("useIsSuperAdmin: chưa dùng được gói danh bạ", error);
      }
      const { data, error } = await supabase.rpc("is_super_admin");
      if (error) {
        console.error("useIsSuperAdmin error:", error);
        throw error;
      }
      if (typeof data !== "boolean") throw new TypeError("Unconfirmed permission response");
      return data;
    },
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });
};
