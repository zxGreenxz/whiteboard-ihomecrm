// @vitest-environment jsdom
// Xóa ngày lễ lúc máy chủ đang bận dời phiếu kiểm tra nhà: màn cài đặt lương nói đúng việc cần làm tiếp.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("@/contexts/OrganizationContext", () => ({ useOrganization: () => ({ selectedOrganizationId: "org" }) }));
vi.mock("@/integrations/supabase/client", () => {
  const error = { code: "55P03", message: "canceling statement due to lock timeout", details: null, hint: null };
  return { supabase: { from: () => ({ delete: () => ({ eq: () => ({ select: async () => ({ data: null, error }) }) }) }) } };
});

import { useDeleteHoliday } from "../useSalaryConfig";

it("máy chủ báo bận: nói ngày lễ còn trong lịch và xóa lại sau, không nhắc sổ quỹ", async () => {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  renderHook(() => useDeleteHoliday(), { wrapper }).result.current.mutate("ngay-le");
  await waitFor(() => expect(h.toast.error).toHaveBeenCalledOnce());
  expect(h.toast.error.mock.calls[0]![0]).toBe("Chưa xóa ngày lễ. Máy chủ đang bận. Ngày lễ vẫn còn trong lịch, đợi vài giây rồi xóa lại.");
  expect(h.toast.success).not.toHaveBeenCalled();
});
