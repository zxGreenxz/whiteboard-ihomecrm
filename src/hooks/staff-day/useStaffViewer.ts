// Cờ ẩn/hiện giao diện cho các màn «xem theo người». Tách khỏi useStaffDay vì cửa route
// StaffDayViewerRoute nạp sớm, không được kéo zod và các biên nhận vào chunk đầu của app.
import { useIsCompanyOwner } from "@/hooks/useIsCompanyOwner";
import { useIsSuperAdmin } from "@/hooks/useIsAdmin";

export function useStaffViewer() {
  const owner = useIsCompanyOwner();
  const admin = useIsSuperAdmin();
  // Cờ chủ công ty nằm trong khoá truy vấn của Hôm nay: chưa biết thì chưa mở, kẻo người vừa là siêu quản trị vừa là chủ
  // tải trọn một lượt theo vai siêu quản trị rồi tải lại theo vai chủ.
  const canView = owner.data === true || (!owner.isLoading && admin.data === true);
  return {
    canView,
    isOwner: owner.data === true,
    isLoading: !canView && (owner.isLoading || admin.isLoading),
    isError: !canView && (owner.isError || admin.isError),
    refetch: () => Promise.allSettled([owner.refetch(), admin.refetch()]),
  };
}
