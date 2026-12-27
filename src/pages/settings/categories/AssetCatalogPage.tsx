import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Archive, ChevronLeft, Pencil, Plus, RotateCcw, Store, Tags } from "lucide-react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import MainLayout from "@/components/layout/MainLayout";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { QueryRegion } from "@/components/errors/QueryRegion";
import { useOrganization } from "@/contexts/OrganizationContext";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { canUse } from "@/lib/permissionCheck";
import { normalizeVietnamese } from "@/lib/utils";
import { recordWriteMessage } from "@/lib/recordWriteOutcome";
import { type Catalog, type CatalogEntry, CatalogConflict, phoneDigits, useAssetCatalog, useChangeCatalog, useSupplierImpact } from "@/hooks/useAssetCatalog";

const schema = z.object({
  name: z.string().trim().min(1, "Vui lòng nhập tên.").max(180, "Tên tối đa 180 ký tự."),
  phone: z.string().trim().refine(v => !v || (/^\+?[\d ().-]+$/.test(v) && /^\d{8,15}$/.test(phoneDigits(v))), "Kiểm tra lại số điện thoại."),
  email: z.union([z.literal(""), z.string().email("Email chưa đúng định dạng.")]),
  address: z.string().trim().max(500, "Địa chỉ tối đa 500 ký tự."),
  description: z.string().trim().max(1000, "Mô tả tối đa 1.000 ký tự."),
});

type Editor = { action: "save"; entry?: CatalogEntry } | { action: "toggle"; entry: CatalogEntry };
const pageSize = 20;

function CatalogDialog({ kind, editor, close }: { kind: Catalog; editor: Editor; close: () => void }) {
  const supplier = kind === "suppliers";
  const row = editor.entry;
  const toggle = editor.action === "toggle";
  const [id] = useState(() => row?.id ?? crypto.randomUUID());
  const saving = useRef(false);
  const change = useChangeCatalog(kind);
  const impact = useSupplierImpact(toggle && !row?.deleted_at ? row?.id : undefined);
  const [error, setError] = useState("");
  const verb = toggle ? (row?.deleted_at ? "Khôi phục" : "Ngừng dùng") : row ? "Sửa" : "Thêm";
  const label = supplier ? "nhà cung cấp" : "loại tài sản";
  const { register, handleSubmit, formState: { errors } } = useForm<z.infer<typeof schema>>({
    resolver: toggle ? undefined : zodResolver(schema),
    defaultValues: { name: row?.name ?? "", phone: row?.phone ?? "", email: row?.email ?? "",
      address: row?.address ?? "", description: row?.description ?? "" },
  });
  const blocked = toggle && !row?.deleted_at && (impact.isError || typeof impact.data !== "number");
  const submit = handleSubmit(async input => {
    if (saving.current || blocked) return;
    saving.current = true;
    setError("");
    try {
      await change.mutateAsync(editor.action === "toggle" ? { action: "toggle", previous: editor.entry }
        : { action: "save", id, input, previous: row });
      toast.success(verb + " " + label + " thành công");
      close();
    } catch (e) {
      setError(e instanceof CatalogConflict ? e.message : recordWriteMessage(e, verb.toLowerCase() + " " + label));
    } finally { saving.current = false; }
  });
  return <Dialog open onOpenChange={open => { if (!open && !saving.current) close(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{verb} {label}</DialogTitle>
        <DialogDescription className="[overflow-wrap:anywhere]">{toggle ? row?.name : "Tên là thông tin bắt buộc."}</DialogDescription>
      </DialogHeader>
      <form className="space-y-4" onSubmit={submit} noValidate>
        {toggle ? row?.deleted_at ? <p>Nhà cung cấp sẽ xuất hiện lại trong danh sách chọn khi tạo tài sản.</p> :
          <QueryRegion label="tài sản liên quan" queries={[impact]} skeleton="list">
            <p>Có <strong>{impact.data}</strong> tài sản trong phạm vi bạn xem được đang dùng nhà cung cấp này. Dữ liệu cũ vẫn giữ nguyên. Khi tạo tài sản mới, bạn sẽ không thể chọn nhà cung cấp này.</p>
          </QueryRegion> : <>
          <label className="block space-y-1 text-sm font-medium">Tên {label} *
            <Input {...register("name")} autoComplete="off" className="h-11 text-base" aria-invalid={!!errors.name} />
          </label>
          {supplier ? <>
            <label className="block space-y-1 text-sm font-medium">Số điện thoại<Input type="tel" {...register("phone")} className="h-11 text-base" aria-invalid={!!errors.phone} /></label>
            <label className="block space-y-1 text-sm font-medium">Email<Input type="email" {...register("email", { setValueAs: (s: string) => s.trim() })} className="h-11 text-base" aria-invalid={!!errors.email} /></label>
            <label className="block space-y-1 text-sm font-medium">Địa chỉ<Textarea {...register("address")} rows={2} className="text-base" /></label>
          </> : <label className="block space-y-1 text-sm font-medium">Mô tả<Textarea {...register("description")} rows={3} className="text-base" /></label>}
        </>}
        {Object.entries(errors).map(([field, e]) => <p role="alert" key={field} className="text-sm text-destructive">{e.message}</p>)}
        {error && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" className="h-11" disabled={change.isPending} onClick={close}>Hủy</Button>
          <Button type="submit" className="h-11" disabled={change.isPending || blocked}>{change.isPending ? "Đang lưu…" : toggle ? verb : "Lưu"}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

function CatalogBody({ kind }: { kind: Catalog }) {
  const supplier = kind === "suppliers";
  const permissions = useMyPermissions();
  const can = (action: "create" | "edit" | "delete") => supplier ? canUse(permissions.data, "suppliers", action)
    : canUse(permissions.data, "asset_types", action) && canUse(permissions.data, "assets", action);
  const canToggle = supplier && can("edit") && can("delete");
  const canRead = supplier || canUse(permissions.data, "assets", "view");
  const query = useAssetCatalog(kind, canRead, supplier);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [term, setTerm] = useState("");
  const [inactive, setInactive] = useState(false);
  const [page, setPage] = useState(0);
  const words = normalizeVietnamese(term.trim()).split(/\s+/);
  const matches = (query.data ?? []).filter(row => !!row.deleted_at === inactive &&
    words.every(word => normalizeVietnamese([row.name, row.description, row.phone, row.address, row.email].join(" ")).includes(word)));
  const last = Math.max(0, Math.ceil(matches.length / pageSize) - 1);
  const current = Math.min(page, last);
  const label = supplier ? "nhà cung cấp" : "loại tài sản";
  const title = supplier ? "Nhà cung cấp" : "Loại tài sản";
  const editingAllowed = editor && (editor.action === "toggle" ? canToggle : can(editor.entry ? "edit" : "create"));
  return <MainLayout title={title} subtitle={supplier ? "Liên hệ và nguồn cung tài sản" : "Phân loại tài sản trong công ty"} icon={supplier ? Store : Tags}>
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" className="h-11 px-2" asChild><Link to="/settings/categories"><ChevronLeft className="size-4" />Danh mục</Link></Button>
        {canRead && can("create") && !inactive && <Button className="h-11" onClick={() => setEditor({ action: "save" })}><Plus className="mr-1 size-4" />Thêm {label}</Button>}
      </div>
      {!canRead ? <p role="status">Cần quyền xem tài sản để đọc danh mục này.</p> : <>
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <Input type="search" aria-label={"Tìm " + label} placeholder={supplier ? "Tên, số điện thoại, địa chỉ, email" : "Tìm theo tên, mô tả"} className="h-11 text-base md:max-w-sm" value={term} onChange={e => { setTerm(e.target.value); setPage(0); }} />
          {supplier && <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
            {["Đang dùng", "Đã ngừng"].map((title, index) => <Button key={title} className="h-11" variant={inactive === !!index ? "default" : "ghost"} aria-pressed={inactive === !!index} onClick={() => { setInactive(!!index); setPage(0); }}>{title}</Button>)}
          </div>}
        </div>
        <QueryRegion label={label} queries={[query]} skeleton="list">
          <p role="status" className="text-sm text-muted-foreground">{matches.length} {label}{inactive && " đã ngừng dùng"}</p>
          <div className="divide-y overflow-hidden rounded-xl border bg-card">
            {!!matches.length && <div className="hidden bg-muted/50 px-4 py-3 text-sm font-medium text-muted-foreground md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_13rem] md:gap-4">
              <span>{title}</span><span>{supplier ? "Liên hệ" : "Mô tả"}</span><span className="text-right">Thao tác</span>
            </div>}
            {!matches.length && <p className="p-6 text-center text-muted-foreground">{term ? "Không tìm thấy kết quả phù hợp" : inactive ? "Chưa có nhà cung cấp ngừng dùng" : "Chưa có " + label}</p>}
            {matches.slice(current * pageSize, (current + 1) * pageSize).map(row =>
              <article key={row.id} className="grid min-w-0 gap-2 p-4 [overflow-wrap:anywhere] md:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_13rem] md:items-center md:gap-4">
                <h2 className="font-semibold">{row.name}</h2>
                <div className="space-y-1 text-sm text-muted-foreground">
                  {supplier ? <>
                    {row.phone && <a className="block text-primary" href={"tel:" + phoneDigits(row.phone)}>{row.phone}</a>}
                    {row.email && <p>{row.email}</p>}<p>{row.address}</p>
                    {!row.phone && !row.email && !row.address && "Chưa có thông tin liên hệ"}
                  </> : <p className="whitespace-pre-line">{row.description || "Chưa có mô tả"}</p>}
                </div>
                <div className="flex flex-wrap gap-2 empty:hidden md:justify-end">
                  {can("edit") && !inactive && <Button variant="outline" size="sm" className="h-11" onClick={() => setEditor({ action: "save", entry: row })}><Pencil className="mr-1 size-4" />Sửa</Button>}
                  {canToggle && <Button variant="ghost" size="sm" className="h-11" onClick={() => setEditor({ action: "toggle", entry: row })}>{inactive ? <RotateCcw className="mr-1 size-4" /> : <Archive className="mr-1 size-4" />}{inactive ? "Khôi phục" : "Ngừng dùng"}</Button>}
                </div>
              </article>)}
          </div>
          {last > 0 && <div className="flex items-center justify-between gap-2 text-sm">
            <Button className="h-11" variant="outline" disabled={!current} onClick={() => setPage(current - 1)}>Trước</Button>
            <span>Trang {current + 1}/{last + 1}</span>
            <Button className="h-11" variant="outline" disabled={current === last} onClick={() => setPage(current + 1)}>Sau</Button>
          </div>}
        </QueryRegion>
      </>}
    </div>
    {canRead && editor && editingAllowed && <CatalogDialog kind={kind} editor={editor} close={() => setEditor(null)} />}
  </MainLayout>;
}

export default function AssetCatalogPage({ kind }: { kind: Catalog }) {
  const { selectedOrganizationId } = useOrganization();
  return <CatalogBody kind={kind} key={selectedOrganizationId} />;
}
