// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import WorkAIEntry from "@/components/my-day/WorkAIEntry";
import Page from "../WorkAIPage";

const api = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: api }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: "m" } }) }));
vi.mock("@/contexts/OrganizationContext", () => ({
  useOrganization: () => ({ selectedOrganizationId: "org" }),
}));
vi.mock("@/lib/storage", () => ({
  createSignedUrlFromStored: async () => "/fake.png",
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const board = (owner: boolean) => ({
  owner,
  revision: 4,
  settings: { timeline: true, photos: true, zalo: true },
  people: [{ id: "m", name: "An" }],
  buildings: [{ id: "b", name: "Toà A" }],
  accounts: [
    {
      id: "a-001122",
      name: "Ihome",
      status: "connected",
      mine: true,
      manager: "m",
    },
  ],
  reviews: [
    {
      id: "r",
      kind: "photo",
      name: "An",
      actor: "m",
      day: "2026-12-17",
      building: "Toà A",
      area: "hanh_lang_1",
      state: "done",
      answer: { verdict: "redo", note: "Có thùng chắn lối." },
      image: "stored",
      feedback: null,
      redo: null,
      metrics: null,
    },
    {
      id: "d",
      kind: "day",
      name: "An",
      actor: "m",
      day: "2026-12-17",
      building: null,
      area: null,
      state: "done",
      answer: { verdict: "attention", note: "Còn một việc chưa xong." },
      image: null,
      feedback: null,
      redo: null,
      metrics: {
        due: 3,
        done: 2,
        urgent: 1,
        events: [["09:30", "job_done"]],
        plan: [],
      },
    },
  ],
  suggestions: [
    {
      id: "s",
      title: "Sửa quạt",
      reason: "Quạt phòng 401 bị hỏng",
      account: "Ihome",
      state: "new",
      job: null,
      source_day: "2026-12-17",
    },
  ],
  stats: [],
});
function open(owner: boolean, tab = "zalo", data: unknown = board(owner)) {
  api.rpc.mockImplementation(async (fn) => ({
    data: fn === "work_ai_board_v1" ? data : { ok: true, revision: 5, job: "j" },
    error: null,
  }));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/my-day/ai?tab=" + tab]}>
        <Page />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
function renderEntry() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <WorkAIEntry />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const called = (action: string) => api.rpc.mock.calls.filter((x) => x[1]?.p_action === action);
beforeEach(() => {
  vi.clearAllMocks();
  api.rpc.mockReset();
});
afterEach(cleanup);
describe("Gợi ý và đánh giá", () => {
  it("chỉ ghi hai giờ Việt Nam ở cuối dòng đã giải quyết", async () => {
    const data = board(false);
    const item = {
      ...data.suggestions[0]!,
      reported_at: "2026-12-17T01:05:54Z",
      resolved_at: "2026-12-17T09:30:00+07:00",
    };
    open(false, "zalo", {
      ...data,
      suggestions: [
        { ...item, state: "resolved" },
        { ...item, id: "other", state: "ignored", title: "Sửa đèn" },
      ],
    });
    expect((await screen.findByText(/Đã giải quyết · Sửa quạt/)).textContent).toBe(
      "Đã giải quyết · Sửa quạt · Khách báo 08:05 · QL giải quyết 09:30",
    );
    expect(screen.getByText(/Bỏ qua · Sửa đèn/).textContent).toBe("Bỏ qua · Sửa đèn");
  });
  it("ghi thêm ngày khi qua nửa đêm Việt Nam và không đoán giờ bị thiếu", async () => {
    const data = board(false);
    const item = { ...data.suggestions[0]!, state: "resolved", resolved_at: "2026-12-17T17:06:00Z" };
    open(false, "zalo", {
      ...data,
      suggestions: [
        { ...item, reported_at: "2026-12-17T16:53:00Z" },
        { ...item, id: "old", title: "Tin cũ", reported_at: null },
      ],
    });
    expect((await screen.findByText(/Đã giải quyết · Sửa quạt/)).textContent).toBe(
      "Đã giải quyết · Sửa quạt · Khách báo 23:53 17/12 · QL giải quyết 00:06 18/12",
    );
    expect(screen.getByText(/Đã giải quyết · Tin cũ/).textContent).toContain("Khách báo — · QL giải quyết 00:06");
  });
  it("Hôm nay hiện tên gợi nhớ riêng, giữ đúng tòa và không gửi tên khách khi tạo việc", async () => {
    const data = board(false);
    api.rpc.mockImplementation(async (fn) => ({
      error: null,
      data:
        fn === "work_ai_unread_v1"
          ? 1
          : fn === "work_ai_board_v1"
            ? {
                ...data,
                suggestions: [
                  {
                    ...data.suggestions[0],
                    contact_alias: "Khách Mẫu - 401 - Toà A",
                    building_id: "b",
                    room: "401",
                    source_kind: "video",
                  },
                ],
              }
            : { ok: true, job: "j" },
    }));
    const entry = renderEntry();
    expect(await screen.findByText(/Video ngày/)).toBeTruthy();
    expect(screen.getByText("Khách Mẫu - 401 - Toà A")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Sửa quạt" })).toBeTruthy();
    expect(screen.getByText("Toà A · Phòng 401")).toBeTruthy();
    expect(screen.queryByLabelText("Chọn toà nếu có")).toBeNull();
    fireEvent.click(screen.getByText("Tạo nhanh"));
    await waitFor(() =>
      expect(called("create")[0]?.[1].p_options).toEqual({
        id: "s",
        building: "b",
      }),
    );
    entry.unmount();
  });
  it("Gợi ý chỉ hiện tên trên đúng thẻ chờ, chấp nhận thiếu tên hoặc tên null", async () => {
    const data = board(false);
    const item = data.suggestions[0]!;
    api.rpc.mockResolvedValueOnce({
      error: null,
      data: {
        ...data,
        suggestions: [
          item,
          { ...item, id: "s2", title: "Sửa đèn", contact_alias: null },
          { ...item, id: "s3", title: "Sửa cửa", contact_alias: "Khách Mẫu - 402 - Toà A" },
          { ...item, id: "s4", state: "confirmed", contact_alias: "Khách cũ - 403 - Toà A" },
        ],
      },
    });
    open(false);
    const card = await screen.findByRole("article", { name: "Sửa cửa" });
    expect(within(card).getByText("Khách Mẫu - 402 - Toà A")).toBeTruthy();
    expect(screen.getAllByText("Khách Zalo")).toHaveLength(1);
    expect(screen.queryByText("Khách cũ - 403 - Toà A")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Tạo nhanh" })).toHaveLength(3);
  });
  it("chỉ cho đọc lại tệp của chính người dùng", async () => {
    open(false);
    await screen.findByText("Tạo nhanh");
    const data = board(false);
    api.rpc.mockResolvedValueOnce({
      error: null,
      data: {
        ...data,
        reviews: ["m", "other"].map((actor) => ({
          ...data.reviews[0],
          kind: "zalo",
          actor,
          id: "batch-" + actor,
          answer: { count: 0, media: 2, unreadable: 1 },
        })),
      },
    });
    fireEvent.click(screen.getByLabelText("Tải lại"));
    expect(await screen.findByText("Đọc lại")).toBeTruthy();
    fireEvent.click(screen.getByText("Đọc lại"));
    await waitFor(() => expect(called("retry_zalo")[0]?.[1].p_options).toEqual({ id: "batch-m" }));
  });
  it("nhân viên chỉ tạo khi bấm Tạo nhanh và không thấy cài đặt qua liên kết", async () => {
    open(false, "settings");
    const quick = await screen.findByRole("button", { name: "Tạo nhanh" });
    expect(screen.queryByText("Cài đặt")).toBeNull();
    expect(called("create")).toHaveLength(0);
    fireEvent.change(screen.getByLabelText("Chọn toà nếu có"), {
      target: { value: "b" },
    });
    expect(called("create")).toHaveLength(0);
    fireEvent.click(quick);
    await waitFor(() =>
      expect(called("create")[0]?.[1].p_options).toEqual({
        id: "s",
        building: "b",
      }),
    );
    expect(called("confirmed")).toHaveLength(0);
  });
  it("xác nhận tự tạo không tạo thêm, không ghi là đã giải quyết", async () => {
    open(false);
    fireEvent.click(await screen.findByText("Xác nhận đã tạo"));
    fireEvent.click(screen.getByText("Quay lại"));
    expect(called("confirmed")).toHaveLength(0);
    fireEvent.click(screen.getByText("Xác nhận đã tạo"));
    api.rpc.mockResolvedValueOnce({
      data: { ok: true, confirmed: true },
      error: null,
    });
    fireEvent.click(screen.getByText("Đúng, tôi đã tạo"));
    await waitFor(() => expect(called("confirmed")[0]?.[1].p_options).toEqual({ id: "s" }));
    expect(called("create")).toHaveLength(0);
    expect(called("resolved")).toHaveLength(0);
  });
  it("phải có biên nhận xác nhận từ máy chủ, không tự chuyển thành tạo nhanh", async () => {
    open(false);
    fireEvent.click(await screen.findByText("Xác nhận đã tạo"));
    api.rpc.mockResolvedValueOnce({ data: { ok: true }, error: null });
    fireEvent.click(screen.getByText("Đúng, tôi đã tạo"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/Chưa xác nhận/)));
    expect(called("create")).toHaveLength(0);
  });
  it("khóa các nút trong khi chờ lưu rồi chỉ hiện lịch sử đã tự tạo", async () => {
    open(false);
    fireEvent.click(await screen.findByText("Xác nhận đã tạo"));
    let finish!: () => void;
    api.rpc.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ data: { ok: true, confirmed: true }, error: null });
        }),
    );
    const submit = screen.getByText("Đúng, tôi đã tạo");
    fireEvent.click(submit);
    await waitFor(() => expect(submit.closest("fieldset")?.disabled).toBe(true));
    expect(called("confirmed")).toHaveLength(1);
    const after = board(false);
    after.suggestions[0]!.state = "confirmed";
    api.rpc.mockResolvedValueOnce({ data: after, error: null });
    finish();
    expect(await screen.findByText("Đã tự tạo · Sửa quạt")).toBeTruthy();
    expect(screen.queryByText("Tạo nhanh")).toBeNull();
  });
  it("hiện ba gợi ý chờ đầu tiên trên Hôm nay và tạo nhanh đúng dòng đã bấm", async () => {
    const result = board(false);
    const original = result.suggestions[0]!;
    result.suggestions = ["confirmed", "new", "new", "new", "new"].map((state, i) => ({
      ...original,
      state,
      title: "Việc " + i,
      id: "s" + i,
    }));
    api.rpc.mockImplementation(async (fn) => ({
      error: null,
      data: fn === "work_ai_unread_v1" ? 4 : fn === "work_ai_board_v1" ? result : { ok: true, job: "j" },
    }));
    renderEntry();
    expect(await screen.findByText("Việc 3")).toBeTruthy();
    expect(screen.queryByText("Việc 4")).toBeNull();
    expect(screen.queryByText("Việc 0")).toBeNull();
    expect(screen.getByText("Xem tất cả").closest("a")?.getAttribute("href")).toBe("/my-day/ai?tab=zalo");
    expect(called("create")).toHaveLength(0);
    fireEvent.click(within(screen.getByRole("article", { name: "Việc 2" })).getByText("Tạo nhanh"));
    await waitFor(() =>
      expect(called("create")[0]?.[1].p_options).toEqual({
        id: "s2",
        building: null,
      }),
    );
  });
  it("không tải nội dung khi chưa có gợi ý", async () => {
    api.rpc.mockResolvedValue({ error: null, data: 0 });
    renderEntry();
    await waitFor(() =>
      expect(api.rpc).toHaveBeenCalledWith("work_ai_unread_v1", {
        p_org: "org",
      }),
    );
    expect(api.rpc.mock.calls.some((x) => x[0] === "work_ai_board_v1")).toBe(false);
    expect(screen.queryByText("Tạo nhanh")).toBeNull();
  });
  it("chủ bỏ gán đúng nick theo mã và phiên bản", async () => {
    open(true, "settings");
    fireEvent.change(await screen.findByLabelText("Quản lý Ihome 001122"), {
      target: { value: "" },
    });
    await waitFor(() =>
      expect(called("assign")[0]?.[1].p_options).toEqual({
        manager: null,
        account: "a-001122",
        revision: 4,
      }),
    );
  });
  it("bỏ qua cần lý do", async () => {
    open(false);
    fireEvent.click(await screen.findByText("Bỏ qua"));
    const button = screen.getByText("Xác nhận bỏ qua") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Lý do bỏ qua"), {
      target: { value: "Trùng việc" },
    });
    fireEvent.click(button);
    await waitFor(() => expect(called("ignored")[0]?.[1].p_options.reason).toBe("Trùng việc"));
  });
  it("đếm đủ ảnh, lọc cả ảnh ngoài nhóm đang hiện và giữ lựa chọn phản hồi", async () => {
    const data = board(true);
    const reviews = Array.from({length: 29}, (_, i) => ({
      ...data.reviews[0], id: "photo-" + i, feedback: i === 28 ? "wrong" : null,
      answer: {verdict: i < 27 ? "pass" : "redo", note: "Minh chứng " + i},
    }));
    open(true, "photo", { ...data, reviews });
    expect(await screen.findByText("Đang hiện 24/29 ảnh")).toBeTruthy();
    expect(screen.getByText(/Chủ đã phản hồi 1\/29/)).toBeTruthy();
    expect(screen.getAllByRole("article")).toHaveLength(24);
    expect(screen.queryByText("Minh chứng 28")).toBeNull();
    fireEvent.click(screen.getByRole("button", {name:"Xem thêm 5 ảnh"}));
    expect(screen.getAllByRole("article")).toHaveLength(29);
    const status = screen.getByLabelText("Lọc theo kết quả AI");
    const feedback = screen.getByLabelText("Lọc theo phản hồi");
    fireEvent.change(status, {target: {value: "redo"}});
    expect(screen.getAllByRole("article")).toHaveLength(2);
    fireEvent.change(feedback, {target: {value: "none"}});
    expect(screen.getByText("Minh chứng 27")).toBeTruthy();
    expect(screen.queryByText("Minh chứng 28")).toBeNull();
    fireEvent.change(feedback, {target: {value: "wrong"}});
    expect(screen.getByText("Minh chứng 28")).toBeTruthy();
    expect(screen.queryByText("Tạo việc làm lại")).toBeNull();
    fireEvent.change(status, {target: {value: "pass"}});
    expect(screen.getByText("Không có ảnh khớp bộ lọc.")).toBeTruthy();
    expect(called("redo")).toHaveLength(0);
  });
  it("quản lý đánh giá và góp ý độc lập, không thực hiện thay chủ", async () => {
    open(false, "photo");
    fireEvent.click(await screen.findByRole("button", { name: "AI sai" }));
    await waitFor(() => expect(called("photo_feedback")[0]?.[1].p_options).toEqual({ id: "r", vote: "wrong" }));
    expect(screen.queryByText("Tạo việc làm lại")).toBeNull();
    await waitFor(() => expect(screen.getByText("Góp ý").closest("fieldset")?.disabled).toBe(false));
    fireEvent.click(screen.getByText("Góp ý"));
    const note = screen.getByLabelText("Góp ý của bạn");
    fireEvent.change(note, { target: { value: "  Không có thùng  " } });
    api.rpc.mockResolvedValueOnce({ error: { code: "42501" } });
    fireEvent.click(screen.getByText("Lưu góp ý"));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.getByLabelText("Góp ý của bạn")).toHaveProperty("value", "  Không có thùng  ");
    expect(called("photo_feedback")[1]?.[1].p_options).toEqual({ id: "r", note: "Không có thùng" });
    expect(called("wrong")).toHaveLength(0);
    expect(called("redo")).toHaveLength(0);
  });
  it("liên kết nhắc chỉ hiện ảnh hoàn tất còn thiếu phản hồi của quản lý", async () => {
    const data = board(false);
    const photo = data.reviews[0]!;
    const reviews = [
      { ...photo, feedback: "agree" },
      { ...photo, id: "2", manager_note: "Không đúng" },
      { ...photo, id: "3", manager_feedback: "wrong" },
      { ...photo, id: "4", state: "pending" },
    ];
    open(false, "photo&feedback=none", { ...data, reviews });
    expect(await screen.findByText("Bạn đã phản hồi 2/3 ảnh")).toBeTruthy();
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByText("Đồng ý").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByText("Góp ý"));
    fireEvent.change(screen.getByLabelText("Góp ý của bạn"), { target: { value: "Lối đi vẫn trống" } });
    for (const name of ["AI sai", "Đồng ý"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toHaveProperty("disabled", true);
      fireEvent.click(button);
    }
    expect(called("photo_feedback")).toHaveLength(0);
    expect(screen.getByLabelText("Góp ý của bạn")).toHaveProperty("value", "Lối đi vẫn trống");
    fireEvent.click(screen.getByText("Hủy"));
    fireEvent.click(screen.getByRole("button", { name: "AI sai" }));
    await waitFor(() => expect(called("photo_feedback")[0]?.[1].p_options).toEqual({ id: "r", vote: "wrong" }));
  });
  it("chủ xem được góp ý của quản lý và vẫn có đánh giá riêng", async () => {
    const data = board(true);
    const review = { ...data.reviews[0], manager_feedback: "wrong", manager_note: "Lối đi vẫn trống" };
    open(true, "photo", { ...data, reviews: [review] });
    expect(await screen.findByText("Lối đi vẫn trống")).toBeTruthy();
    expect(screen.getByText("Chủ đã phản hồi 0/1 ảnh")).toBeTruthy();
    expect(screen.getByRole("button", { name: "AI sai" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByText("Sửa góp ý")).toBeNull();
  });
  it("chủ phản hồi ảnh sai không tự tạo việc làm lại", async () => {
    open(true, "photo");
    fireEvent.click(await screen.findByText("AI sai"));
    await waitFor(() => expect(called("wrong")).toHaveLength(1));
    expect(called("redo")).toHaveLength(0);
  });
  it("lịch trình tách riêng lúc bắt đầu kiểm tra, chụp ảnh và xong lượt", async () => {
    const data = board(false);
    data.reviews[1]!.metrics!.events = [
      ["09:00", "session_open"], ["09:05", "session_photos"], ["09:15", "session_done"],
    ];
    open(false, "day", data);
    expect(await screen.findByText("Bắt đầu kiểm tra")).toBeTruthy();
    expect(screen.getByText("Ảnh kiểm tra")).toBeTruthy();
    expect(screen.getByText("Xong lượt")).toBeTruthy();
  });
  it("lịch trình chỉ hiển thị dữ liệu thực trả về", async () => {
    open(false, "day");
    expect(await screen.findByText("Còn một việc chưa xong.")).toBeTruthy();
    expect(screen.getByText(/Đã xong đến cuối ngày 2\/3/)).toBeTruthy();
    expect(screen.getByText("09:30")).toBeTruthy();
  });
  it("đọc ngay có ngày được chọn và không tự tạo việc", async () => {
    open(false);
    fireEvent.click(await screen.findByText("Đọc tin ngay"));
    await waitFor(() => expect(called("zalo")[0]?.[1].p_options.day).toMatch(/^\d{4}-\d\d-\d\d$/));
    expect(called("create")).toHaveLength(0);
  });
});
