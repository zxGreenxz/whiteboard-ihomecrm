// Người đang xem, theo đúng các ô mà bảng luật nút (src/lib/voucherActionRules.ts) cần.
import { useMemo } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useIsAdmin, useIsSuperAdmin } from "@/hooks/useIsAdmin";
import { useIsCompanyOwner } from "@/hooks/useIsCompanyOwner";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import type { VoucherActionViewer } from "@/lib/voucherActionRules";

export function useVoucherViewer(): VoucherActionViewer {
  const { data: isAdmin = false } = useIsAdmin();
  const { data: isSuperAdmin = false } = useIsSuperAdmin();
  const { data: isCompanyOwner = false } = useIsCompanyOwner();
  const { data: authUser } = useAuth();
  const { data: perms } = useMyPermissions();
  const currentUserId = authUser?.id ?? null;
  return useMemo(
    () => ({ perms, isAdmin, isSuperAdmin, isCompanyOwner, currentUserId }),
    [perms, isAdmin, isSuperAdmin, isCompanyOwner, currentUserId],
  );
}
