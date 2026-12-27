// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import WorkAIEntry from "@/components/my-day/WorkAIEntry";
import { countPendingPhotos, countWorkAI } from "@/lib/workAI";

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: "m" } }) }));
vi.mock("@/contexts/OrganizationContext", () => ({
  useOrganization: () => ({ selectedOrganizationId: "org" }),
}));
vi.mock("@/components/my-day/MorningSuggestions", () => ({ MorningSuggestions: () => null }));
vi.mock("@/lib/workAI", () => ({ countWorkAI: vi.fn(), countPendingPhotos: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(countWorkAI).mockResolvedValue(2);
  vi.mocked(countPendingPhotos).mockResolvedValue(3);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

async function open(time: string, owner = false) {
  vi.setSystemTime(new Date("2026-12-27T" + time + "Z"));
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <WorkAIEntry owner={owner} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await advance(10);
  return client;
}

it("tự bật nhắc lúc 16 giờ Việt Nam, giữ hai liên kết độc lập và tắt khi đã cập nhật", async () => {
  const client = await open("08:59:59");
  expect(screen.getByText("Gợi ý từ Zalo · 2 đang chờ")).toBeTruthy();
  expect(countPendingPhotos).not.toHaveBeenCalled();
  await advance(990);
  await advance(10);
  expect(countPendingPhotos).toHaveBeenCalledWith("org");
  const zalo = screen.getByRole("link", { name: /Cần cập nhật · Gợi ý từ Zalo/ });
  const photos = screen.getByRole("link", { name: /Cần góp ý · 3 ảnh/ });
  expect(zalo.getAttribute("href")).toBe("/my-day/ai?tab=zalo");
  expect(photos.getAttribute("href")).toBe("/my-day/ai?tab=photo&feedback=none");
  expect(zalo.nextElementSibling).toBe(photos);
  for (const link of [zalo, photos]) {
    expect(link.className).toContain("text-red-");
    expect(link.querySelector("svg")?.classList.contains("motion-safe:animate-pulse")).toBe(true);
  }
  vi.mocked(countWorkAI).mockResolvedValue(0);
  await act(async () => { await client.invalidateQueries({ queryKey: ["work-ai"] }); });
  await advance(10);
  expect(screen.queryByText(/Cần cập nhật/)).toBeNull();
  expect(screen.getByRole("link", { name: /Cần góp ý · 3 ảnh/ }).getAttribute("href"))
    .toBe("/my-day/ai?tab=photo&feedback=none");
  vi.mocked(countPendingPhotos).mockResolvedValue(0);
  await act(async () => { await client.invalidateQueries({ queryKey: ["work-ai"] }); });
  await advance(10);
  expect(screen.queryByText(/Cần cập nhật|Cần góp ý/)).toBeNull();
  expect(screen.getByText("Gợi ý từ Zalo và đánh giá AI")).toBeTruthy();
});

it("vẫn nhắc khi chỉ còn ảnh và tự dừng đúng nửa đêm Việt Nam", async () => {
  vi.mocked(countWorkAI).mockResolvedValue(0);
  await open("16:59:59");
  expect(screen.getByText("Cần góp ý · 3 ảnh kiểm tra nhà")).toBeTruthy();
  expect(screen.queryByText(/Cần cập nhật/)).toBeNull();
  await advance(990);
  expect(screen.queryByText(/Cần góp ý/)).toBeNull();
});

it("chủ công ty vẫn có liên kết Zalo thông thường và không tải số ảnh chờ góp ý", async () => {
  await open("10:00:00", true);
  expect(screen.getByText("Gợi ý từ Zalo · 2 đang chờ")).toBeTruthy();
  expect(countPendingPhotos).not.toHaveBeenCalled();
});

it("khi đếm ảnh lỗi vẫn nhắc Zalo và cho phép mở kiểm tra ảnh", async () => {
  vi.mocked(countPendingPhotos).mockRejectedValueOnce(new Error("offline"));
  await open("10:00:00");
  expect(screen.getByText(/Cần cập nhật · Gợi ý từ Zalo/)).toBeTruthy();
  expect(screen.getByRole("link", { name: /Chưa tải được số ảnh/ }).className).not.toContain("text-red-");
});
