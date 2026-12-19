import PlaceholderPage from "./PlaceholderPage";
import { Wrench } from "lucide-react";

export default function AssetMaintenancePage() {
  return (
    <PlaceholderPage
      title="Lịch sử sửa chữa tài sản"
      subtitle="Trong Tài sản, chọn thẻ Lịch sử sửa chữa."
      destination={{ href: "/assets", label: "Mở Tài sản" }}
      icon={Wrench}
    />
  );
}
