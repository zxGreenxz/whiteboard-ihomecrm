import PlaceholderPage from "./PlaceholderPage";
import { Landmark } from "lucide-react";

export default function BankAccountsPage() {
  return (
    <PlaceholderPage
      title="Tài khoản ngân hàng"
      subtitle="Tài khoản ngân hàng được quản lý trong Sổ quỹ."
      destination={{ href: "/finance/cashbooks", label: "Mở Sổ quỹ" }}
      icon={Landmark}
    />
  );
}
