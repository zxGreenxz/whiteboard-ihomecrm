import { supplierUnavailable } from "@/hooks/useSuppliersList";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useOrganization } from "@/contexts/OrganizationContext";
import { supabase } from "@/integrations/supabase/client";
import { getSessionUser } from "@/lib/authSession";
import { normalizeVietnamese } from "@/lib/utils";
import { withOrg } from "@/lib/orgPayload";
import { fetchAllRows } from "@/lib/supabaseFetchAll";
import { confirmedRecordId } from "@/lib/recordWriteOutcome";

export type Catalog = "asset_categories" | "suppliers";
export interface CatalogEntry {
  id: string;
  updated_at: string;
  name: string;
  description?: string | null;
  address?: string | null;
  email?: string | null;
  phone?: string | null;
  deleted_at?: string | null;
}

export type CatalogInput = Pick<CatalogEntry, "name" | "description" | "address" | "email" | "phone">;
export const cleanName = (name: string) => name.trim().replace(/\s+/g, " ");
export const phoneDigits = (value?: string | null) => (value ?? "").replace(/[^0-9]/g, "").replace(/^84(?=\d{9,10}$)/, "0");
export const catalogKey = (kind: Catalog) => kind === "suppliers" ? kind : "asset-categories";

export function conflict(rows: CatalogEntry[], input: CatalogInput, id: string) {
  const name = normalizeVietnamese(cleanName(input.name));
  const phone = phoneDigits(input.phone);
  return rows.find(row => row.id !== id && (normalizeVietnamese(cleanName(row.name)) === name ||
    (phone && phoneDigits(row.phone) === phone)));
}

type Choice = { id: string };

export function assetChoiceError(
  data: { category_id: string; supplier_id?: string; building_id?: string; room_id?: string },
  options: { categories: Choice[]; suppliers: (Choice & { name: string })[]; buildings: Choice[]; rooms: (Choice & { building_id: string | null })[] },
  originalSupplier?: string | null,
) {
  if (data.category_id && !options.categories.some(c => c.id === data.category_id)) return "Hãy chọn lại loại tài sản trong công ty.";
  if (supplierUnavailable(options.suppliers, data.supplier_id, originalSupplier)) {
    return "Nhà cung cấp không còn trong danh sách. Hãy chọn lại.";
  }
  if (data.building_id && !options.buildings.some(b => b.id === data.building_id)) return "Hãy chọn lại tòa nhà.";
  if (data.room_id && (!data.building_id || !options.rooms.some(r => r.id === data.room_id && r.building_id === data.building_id))) {
    return "Hãy chọn căn hộ thuộc tòa nhà đã chọn.";
  }
}

async function loadCatalog(kind: Catalog, org: string, includeInactive: boolean) {
  const rows = await fetchAllRows<CatalogEntry>((from, to) => {
    if (kind === "asset_categories") {
      return supabase.from("asset_categories").select("id,name,description,updated_at")
        .eq("organization_id", org).order("name").order("id").range(from, to);
    }
    const query = supabase.from("suppliers").select("id,name,phone,email,address,updated_at,deleted_at")
      .eq("organization_id", org);
    if (!includeInactive) query.is("deleted_at", null);
    return query.order("name").order("id").range(from, to);
  }, { label: kind });
  if (!rows) throw new Error("Chưa tải được danh mục");
  return rows;
}

export function useAssetCatalog(kind: Catalog, enabled = true, includeInactive = false) {
  const { selectedOrganizationId: org } = useOrganization();
  return useQuery({
    queryKey: [catalogKey(kind), org, includeInactive],
    enabled: !!org && enabled,
    queryFn: () => {
      if (!org) throw new Error("Cần chọn công ty");
      return loadCatalog(kind, org, includeInactive);
    },
  });
}

export function useSupplierImpact(id: string | undefined) {
  const { selectedOrganizationId: org } = useOrganization();
  return useQuery({
    queryKey: ["assets", "supplier-impact", org, id],
    enabled: !!org && !!id,
    queryFn: async () => {
      if (!org || !id) throw new Error("Chưa xác định nhà cung cấp");
      const { count, error } = await supabase.from("assets").select("id", { count: "exact", head: true })
        .eq("organization_id", org).eq("supplier_id", id).is("deleted_at", null);
      if (error) throw error;
      if (typeof count !== "number") throw new Error("Chưa đếm được tài sản");
      return count;
    },
  });
}

type Change =
  | { action: "save"; id: string; input: CatalogInput; previous?: CatalogEntry }
  | { action: "toggle"; previous: CatalogEntry };

export class CatalogConflict extends Error {}

export function useChangeCatalog(kind: Catalog) {
  const { selectedOrganizationId: org } = useOrganization();
  const client = useQueryClient();
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: async (change: Change) => {
      if (!org) throw new CatalogConflict("Hãy chọn công ty trước khi lưu.");
      const previous = change.previous;
      if (change.action === "toggle") {
        if (kind !== "suppliers") throw new CatalogConflict("Không thể ngừng dùng loại tài sản.");
        if (change.previous.deleted_at) {
          const active = await loadCatalog(kind, org, false);
          if (conflict(active, change.previous, change.previous.id)) {
            throw new CatalogConflict("Tên hoặc số điện thoại đang được nhà cung cấp khác sử dụng. Hãy kiểm tra trước khi khôi phục.");
          }
        }
        const { data, error } = await supabase.from("suppliers")
          .update({ deleted_at: change.previous.deleted_at ? null : new Date().toISOString() })
          .eq("organization_id", org).eq("id", change.previous.id).eq("updated_at", change.previous.updated_at)
          .select("id").maybeSingle();
        if (error) throw error;
        if (!data) throw new CatalogConflict("Trạng thái đã đổi hoặc bạn không còn quyền. Hãy tải lại.");
        confirmedRecordId(data, "đổi trạng thái nhà cung cấp", change.previous.id);
        return;
      }
      const { input, id } = change;
      const name = cleanName(input.name);
      const user = await getSessionUser();
      if (!user) throw new CatalogConflict("Phiên đăng nhập đã hết hạn.");
      const rows = await loadCatalog(kind, org, true);
      const duplicate = conflict(rows, input, id);
      if (duplicate) throw new CatalogConflict("Tên hoặc số điện thoại đã dùng cho “" + duplicate.name + "”" +
        (duplicate.deleted_at ? ". Hãy mở danh sách đã ngừng dùng để khôi phục." : "."));
      const supplier = { name, address: input.address?.trim() || null, email: input.email?.trim() || null,
        phone: phoneDigits(input.phone) || null };
      const category = { name, description: input.description?.trim() || null };
      const request = kind === "suppliers"
        ? previous ? supabase.from("suppliers").update(supplier).eq("id", id).eq("organization_id", org)
          .eq("updated_at", previous.updated_at).is("deleted_at", null)
          : supabase.from("suppliers").insert(withOrg({ id, user_id: user.id, ...supplier }, org))
        : previous ? supabase.from("asset_categories").update(category).eq("id", id).eq("organization_id", org)
          .eq("updated_at", previous.updated_at)
          : supabase.from("asset_categories").insert(withOrg({ id, user_id: user.id, ...category }, org));
      const { data, error } = await request.select("id").maybeSingle();
      if (error) throw error;
      if (!data) throw new CatalogConflict("Không xác nhận được thay đổi. Hãy tải lại để kiểm tra quyền và phiên bản mới nhất.");
      confirmedRecordId(data, "lưu danh mục", id);
    },
    onSettled: async () => {
      await Promise.all([catalogKey(kind), "assets"].map(key => client.invalidateQueries({ queryKey: [key] })));
    },
  });
}
