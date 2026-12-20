import { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRightLeft, Building2, Calculator, ChevronRight, ClipboardList, Gauge, Landmark, Layers, List, Package, Phone, Receipt, Search, Store, Tags, Wallet, Warehouse, Wrench, X, type LucideIcon } from "lucide-react";
import MainLayout from "@/components/layout/MainLayout";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { normalizeVietnamese } from "@/lib/utils";
import { canUse } from "@/lib/permissionCheck";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { QueryRegion } from "@/components/errors/QueryRegion";

type Item = [string, string, string, string, LucideIcon];
const groups: { title: string; items: Item[] }[] = [
  { title: "Tài chính", items: [
    ["Sổ quỹ", "Xem và quản lý các quỹ", "/finance/cashbooks", "cashbooks", Wallet],
    ["Tài khoản ngân hàng", "Sổ quỹ có thông tin ngân hàng", "/finance/cashbooks?tab=ngan-hang", "cashbooks", Landmark],
    ["Gạch nợ tự động", "Thiết lập đối soát", "/settings/categories/auto-debt", "auto_debt", Calculator],
    ["Loại thu chi", "Phân nhóm các khoản thu, chi", "/settings/income-expense-types", "categories", Receipt],
    ["Định mức dịch vụ", "Quản lý hạn mức sử dụng", "/settings/categories/service-quotas", "service_quotas", Gauge],
    ["Đồng hồ công tơ", "Quản lý các đồng hồ", "/settings/meters", "meters", Building2],
  ] },
  { title: "Tài sản", items: [
    ["Nhà cung cấp", "Thông tin liên hệ và trạng thái", "/settings/categories/suppliers", "suppliers", Store],
    ["Kho tài sản", "Quản lý kho lưu trữ", "/settings/categories/warehouses", "warehouses", Warehouse],
    ["Loại tài sản", "Phân loại thiết bị và nội thất", "/settings/categories/asset-types", "asset_types", Tags],
    ["Lịch sử di chuyển", "Nơi đi, nơi đến và số lượng", "/assets?tab=movements", "assets", ArrowRightLeft],
    ["Lịch sử sửa chữa", "Tiến độ và chi phí bảo trì", "/assets?tab=maintenance", "assets", Wrench],
  ] },
  { title: "Vận hành", items: [
    ["Quản lý Hotline", "Danh sách số liên hệ", "/settings/categories/hotlines", "hotline", Phone],
    ["Danh sách tầng", "Các tầng của tòa nhà", "/settings/categories/floors", "categories", Layers],
    ["Loại công việc", "Phân nhóm việc vận hành", "/settings/categories/task-types", "task_types", ClipboardList],
  ] },
];

export default function CategoriesPage() {
  const permissions = useMyPermissions();
  const [search, setSearch] = useState("");
  const [group, setGroup] = useState("");
  const words = normalizeVietnamese(search.trim()).split(/\s+/);
  const available = groups.map(g => ({ ...g, items: g.items.filter(item => canUse(permissions.data, item[3], "view") &&
    (item[3] !== "asset_types" || canUse(permissions.data, "assets", "view"))) }))
    .filter(g => g.items.length > 0);
  const active = available.some(g => g.title === group) ? group : "";
  const visible = available.filter(g => !active || g.title === active).map(g => ({
    ...g, items: g.items.filter(([name, detail]) => words.every(w => normalizeVietnamese([g.title, name, detail].join(" ")).includes(w))),
  })).filter(g => g.items.length);
  return (
    <MainLayout title="Danh mục khác" subtitle="Tìm và mở các danh mục của công ty" icon={List}>
      <QueryRegion queries={[permissions]} label="danh mục được phép xem" skeleton="list">
        <div className="space-y-5">
          <div className="relative max-w-xl">
            <Search className="absolute left-3 top-3 size-5 text-muted-foreground" />
            <Input type="search" aria-label="Tìm danh mục" placeholder="Tìm theo tên hoặc nhóm" className="h-11 pl-10 pr-10 text-base" value={search} onChange={e => setSearch(e.target.value)} />
            {search && <Button variant="ghost" className="absolute right-0 top-0 size-11" onClick={() => setSearch("")} aria-label="Xóa tìm kiếm"><X /></Button>}
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Nhóm danh mục">
            {["", ...available.map(g => g.title)].map(title => <Button key={title} aria-pressed={active === title} variant={active === title ? "default" : "outline"} className="h-11 rounded-full px-3 text-sm" onClick={() => setGroup(title)}>{title || "Tất cả"}</Button>)}
          </div>
          {visible.map(g => <section key={g.title}>
            <h2 className="mb-2 text-base font-semibold">{g.title} <span className="ml-1 text-sm font-normal text-muted-foreground">{g.items.length}</span></h2>
            <div className="grid grid-cols-1 overflow-hidden rounded-xl border bg-card max-md:divide-y md:grid-cols-2 md:gap-3 md:border-0 md:bg-transparent xl:grid-cols-3">
              {g.items.map(([title, detail, href, , Icon]) => <Link key={href} to={href} className="flex min-w-0 items-center gap-3 bg-card p-3 transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary md:rounded-xl md:border md:p-4">
                <span className="rounded-xl bg-primary/10 p-2.5 text-primary"><Icon className="size-5" /></span>
                <span className="min-w-0 flex-1"><span className="block font-medium">{title}</span><span className="block text-sm text-muted-foreground">{detail}</span></span><ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </Link>)}
            </div>
          </section>)}
          {!visible.length && <div role="status" className="rounded-xl border bg-card p-6 text-center"><Package className="mx-auto mb-2 text-muted-foreground" />{available.length ? "Không tìm thấy danh mục phù hợp" : "Chưa có danh mục được cấp quyền"}
            {available.length > 0 && <Button variant="link" className="mx-auto block" onClick={() => { setGroup(""); setSearch(""); }}>Xóa bộ lọc</Button>}
          </div>}
        </div>
      </QueryRegion>
    </MainLayout>
  );
}
