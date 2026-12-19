import PlaceholderPage from "./PlaceholderPage";
import { Tag } from "lucide-react";

export default function AssetTypesPage() {
  return (
    <PlaceholderPage
      title="Loại tài sản"
      subtitle="Chưa hỗ trợ quản lý loại tài sản tại đây. Bạn có thể chọn loại có sẵn khi thêm hoặc sửa tài sản."
      destination={{ href: "/assets", label: "Mở Tài sản" }}
      icon={Tag}
    />
  );
}
