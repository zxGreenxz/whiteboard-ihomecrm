import { beforeEach, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({ useQuery: (q: unknown) => q }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: io }));
vi.mock("@/lib/authSession", () => ({ getSessionUser: async () => ({ id: "me" }) }));
vi.mock("@/contexts/OrganizationContext", () => ({ useOrganization: () => ({ selectedOrganizationId: "org" }) }));
import { useAssetMaintenance, useAssetMovements } from "../useAssets";
import { useMaterialPurchases } from "../useMaterialPurchases";
import { useMaterialUsages } from "../useMaterialUsages";
import { useMaterialAdjustments } from "../useMaterialAdjustments";

const cases = [
  ["asset_movements", () => useAssetMovements("asset")],
  ["asset_maintenance", () => useAssetMaintenance({ status: "PENDING" })],
  ["material_purchases", () => useMaterialPurchases({ from: "2026-09-01", to: "2026-09-30" })],
  ["material_usages", () => useMaterialUsages()],
  ["material_adjustments", () => useMaterialAdjustments()],
] as const;
beforeEach(() => io.from.mockReset());

it.each(cases)("%s lấy đủ 1.001 dòng khi mỗi trang chỉ trả tối đa 500", async (name, hook) => {
  const offsets: number[] = [];
  const rows = Array.from({ length: 1001 }, (_, i) => ({ id: String(i), user_id: "me" }));
  io.from.mockImplementation((table: string) => {
    const ordered: string[] = [];
    const applied: string[] = [];
    const page = {
      select: () => page,
      order: (key: string) => { ordered.push(key); return page; },
      eq: (key: string) => { applied.push(key); return page; },
      gte: (key: string) => { applied.push(key); return page; },
      lte: (key: string) => { applied.push(key); return page; },
      in: () => page,
      range: async (from: number, to: number) => {
        expect(ordered.at(-1)).toBe("id");
        if (table === "profiles") return { data: from ? [] : [{ id: "me", full_name: "Nhân viên" }], error: null };
        expect(table).toBe(name);
        if (table === "asset_movements") expect(applied).toContain("asset_id");
        if (table === "asset_maintenance") expect(applied).toContain("status");
        if (table === "material_purchases") expect(applied).toEqual(["purchase_date", "purchase_date"]);
        offsets.push(from);
        return { data: rows.slice(from, Math.min(from + 500, to + 1)), error: null };
      },
    };
    return page;
  });
  const { queryFn } = hook() as unknown as { queryFn: () => Promise<{ id: string }[]> };
  const data = await queryFn();
  expect(offsets).toEqual([0, 500, 1000, 1001]);
  expect(data).toHaveLength(1001);
  expect(data.at(-1)?.id).toBe("1000");
  if (name === "material_usages") expect(data.at(-1)).toMatchObject({ creator: { full_name: "Nhân viên" } });
});
