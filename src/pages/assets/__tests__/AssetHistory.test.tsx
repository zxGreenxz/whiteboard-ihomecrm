// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import AssetHistory from "../AssetHistory";

vi.mock("@/contexts/OrganizationContext", () => ({ useOrganization: () => ({ selectedOrganizationId: "demo" }) }));
vi.mock("@/hooks/useMyPermissions", () => ({ useMyPermissions: () => ({ data: {} }) }));
vi.mock("@/hooks/useAssets", () => ({
  useAssetMovements: () => ({ data: [] }),
  useUpdateAssetMaintenance: () => ({ isPending: false }),
  historyMatches: () => true,
  useAssetMaintenance: () => ({
    data: [
      { id: "1", assigned_to: null, assigned_profile: null, status: "PENDING" },
      { id: "2", assigned_to: "hidden-id", assigned_profile: null, status: "IN_PROGRESS" },
      { id: "3", assigned_to: "blank-id", assigned_profile: { full_name: " " }, status: "COMPLETED" },
      { id: "4", assigned_to: "staff-id", assigned_profile: { full_name: "Kỹ thuật mẫu" }, status: "PENDING" },
    ].map(row => ({ ...row, organization_id: "demo", maintenance_date: "2026-12-20", asset: { name: "Máy " + row.id } })),
  }),
}));

afterEach(cleanup);

it("phân biệt chưa giao bảo trì với đã giao nhưng không đọc được tên người nhận", () => {
  render(<AssetHistory maintenance />);
  const cards = screen.getAllByRole("article");
  expect(cards).toHaveLength(4);
  expect(within(cards[0]).getByText("Phụ trách · Chưa phân công")).toBeTruthy();
  for (const card of [cards[1], cards[2]]) {
    expect(within(card).getByText("Phụ trách · Đã phân công (chưa hiển thị tên)")).toBeTruthy();
    expect(card.textContent).not.toMatch(/hidden-id|blank-id/);
  }
  expect(within(cards[3]).getByText("Phụ trách · Kỹ thuật mẫu")).toBeTruthy();
});
