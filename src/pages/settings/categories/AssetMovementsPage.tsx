import PlaceholderPage from "./PlaceholderPage";
import { ArrowRightLeft } from "lucide-react";

export default function AssetMovementsPage() {
  return (
    <PlaceholderPage
      title="Lịch sử di chuyển tài sản"
      subtitle="Trong Tài sản, chọn thẻ Lịch sử di chuyển."
      destination={{ href: "/assets", label: "Mở Tài sản" }}
      icon={ArrowRightLeft}
    />
  );
}
