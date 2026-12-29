// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { WorkForm } from "./WorkForm";
import { DayList } from "./DayList";
import DayQuickEntry from "./DayQuickEntry";
import { vnDateOf } from "@/lib/staffDay";
const m = vi.hoisted(() => ({
  create: vi.fn(),
  upload: vi.fn(),
  save: vi.fn(),
  saved: vi.fn(),
}));
vi.mock("@/hooks/useBuildings", () => ({
  useBuildings: () => ({ data: [{ id: "b", code: "TA", name: "Tòa A" }] }),
}));
vi.mock("@/hooks/useRooms", () => ({
  useRooms: () => ({
    data: [{ id: "rm", code: "201", name: "201", building_id: "b" }],
  }),
}));
vi.mock("@/hooks/useJobTypes", () => ({
  useJobTypes: () => ({ data: [{ id: "type", name: "Sửa" }] }),
  useCreateJobType: () => ({}),
}));
vi.mock("@/hooks/useJobs", () => ({
  useProfiles: () => ({ data: [] }),
  useCreateJob: () => ({ mutateAsync: m.create }),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ data: { id: "u" } }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/lib/storage", () => ({ uploadFile: m.upload, deleteFile: vi.fn() }));
vi.mock("@/components/ui/storage-image", () => ({
  StorageImage: ({ value, alt }: { value: string; alt: string }) => (
    <img src={value} alt={alt} />
  ),
}));
const day = vnDateOf(new Date());
const sample = {
  today: day,
  who: "u",
  owner: true,
  confirmed: null,
  summary: null,
  rules: [],
  items: [],
  contacts: [],
  members: [{ id: "a", name: "Quản lý" }],
};
const draw = (who = "u") =>
  render(
    <DayQuickEntry
      me="u"
      who={who}
      data={sample}
      today={day}
      date={day}
      canCreate
      busy={false}
      save={m.save}
      onSaved={m.saved}
      onJobChange={vi.fn()}
    />,
  );
const input = () => screen.getByLabelText("Nhập việc nhanh");
const send = () => screen.getByRole("button", { name: "Thêm việc" });
const type = (value: string) =>
  fireEvent.change(input(), { target: { value } });
beforeEach(() => {
  vi.resetAllMocks();
  m.create.mockResolvedValue({ id: "job" });
  m.save.mockResolvedValue({ ids: ["plan"] });
  m.upload.mockResolvedValue("https://storage.test/door.jpg");
});
afterEach(cleanup);
it("chung: tạo phiếu cho đúng người, giữ số cuối nội dung và dùng hạn ngày đang xem", async () => {
  draw("a");
  fireEvent.click(screen.getByRole("button", { name: /Việc chung không gắn tòa/ }));
  expect((input() as HTMLInputElement).value).toBe("chung: ");
  expect(document.activeElement).toBe(input());
  expect(send().hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("alert").textContent).toContain("Nhập nội dung việc chung");
  type("Chung: Tạo tài khoản Zalo 2");
  expect(screen.getByRole("status").textContent).toContain("Việc chung");
  fireEvent.click(send());
  await waitFor(() => expect(m.saved).toHaveBeenCalledWith(day, true));
  expect(m.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    title: "Tạo tài khoản Zalo 2", assignee_id: "a", building_id: null, room_id: null,
    job_type_id: null, deadline: day + "T16:59:59.999Z",
  }));
  expect(m.save).not.toHaveBeenCalled();
});
it("dùng giờ cuối dòng và tên người nhận để tạo đúng một lịch", async () => {
  draw();
  type("Gọi thợ sửa điện 19:15");
  fireEvent.change(screen.getByLabelText("Giao cho"), {
    target: { value: "a" },
  });
  fireEvent.keyDown(input(), { key: "Enter" });
  await waitFor(() => expect(m.saved).toHaveBeenCalledWith(day, true));
  expect(m.save).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      op: "create",
      title: "Gọi thợ sửa điện",
      first_min: 1155,
      date: day,
      targets: ["a"],
    }),
  );
  expect(m.create).not.toHaveBeenCalled();
});
it.each(["Camera công việc", "Chọn ảnh công việc"])(
  "lưu ảnh từ %s vào cùng phiếu của quản lý, không tạo thêm lịch",
  async (label) => {
    draw("a");
    expect(
      screen.getByLabelText("Camera công việc").getAttribute("capture"),
    ).toBe("environment");
    expect(screen.queryByText(/Vật tư đã sử dụng/)).toBeNull();
    fireEvent.change(screen.getByLabelText(label), {
      target: {
        files: [new File(["photo"], "door.jpg", { type: "image/jpeg" })],
      },
    });
    await screen.findByAltText("Đính kèm");
    type("Gọi thợ");
    expect(send().hasAttribute("disabled")).toBe(true);
    type("201 TA sửa cửa 0");
    fireEvent.click(send());
    fireEvent.click(send());
    await waitFor(() => expect(m.saved).toHaveBeenCalledWith(day, true));
    expect(m.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        title: "Sửa cửa",
        building_id: "b",
        room_id: "rm",
        assignee_id: "a",
        attachments: ["https://storage.test/door.jpg"],
      }),
    );
    expect(m.save).not.toHaveBeenCalled();
    expect(screen.queryByAltText("Đính kèm")).toBeNull();
  },
);
it("phòng sai hoặc lỗi tải tệp không tự chuyển thành lịch", async () => {
  draw();
  type("999 TA sửa cửa 0");
  fireEvent.click(send());
  expect(m.save).not.toHaveBeenCalled();
  type("201 TA sửa cửa 0");
  fireEvent.change(screen.getByLabelText("Chọn ảnh công việc"), {
    target: { files: [new File(["x"], "x.txt", { type: "text/plain" })] },
  });
  await screen.findByText("Bỏ khỏi danh sách chờ");
  expect(send().hasAttribute("disabled")).toBe(true);
  expect(m.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Bỏ khỏi danh sách chờ"));
  await waitFor(() => expect(send().hasAttribute("disabled")).toBe(false));
});
it("mất biên nhận giữ nguyên dòng nhập và chặn tạo trùng", async () => {
  m.create.mockRejectedValueOnce(new Error("timeout"));
  draw();
  type("201 TA sửa cửa 0");
  fireEvent.click(send());
  await screen.findByText(/Kiểm tra Tất cả phiếu/);
  fireEvent.click(send());
  expect(m.create).toHaveBeenCalledOnce();
  expect(m.save).not.toHaveBeenCalled();
  expect(m.saved).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue("201 TA sửa cửa 0")).toBeTruthy();
});
it("tòa cần ghé nằm cùng danh sách, xem lịch sử không bắt đầu phiên", () => {
  const start = vi.fn();
  render(
    <DayList
      me="u"
      rows={[]}
      groups={["mine", "received", "outside"]}
      busy={false}
      today={day}
      inspect={vi.fn()}
      minute={600}
      visits={[
        {
          id: "b",
          title: "Kiểm tra Tòa A",
          detail: "Đến nhịp FULL",
          action: "Bắt đầu",
          start,
          history: <p>Nhịp ghé 5 ngày</p>,
        },
      ]}
    />,
  );
  const line = screen.getByText("Kiểm tra Tòa A");
  expect(line.closest("section")?.textContent).toContain("Cần làm1");
  expect(screen.queryByText("Nhịp ghé 5 ngày")).toBeNull();
  fireEvent.click(line);
  expect(screen.getByText("Nhịp ghé 5 ngày")).toBeTruthy();
  expect(start).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Bắt đầu"));
  expect(start).toHaveBeenCalledOnce();
});
it("người nhận có thể chốt ngay việc trễ hoặc mở chi tiết để ghi kết quả", () => {
  const inspect = vi.fn();
  const row = {
    key: "a",
    title: "Bàn giao",
    day,
    time: 600,
    finished: false,
    urgent: false,
    group: "received" as const,
    detail: "Chủ giao",
    rule: {
      id: "a",
      author: "boss",
      assignee: "u",
      title: "Bàn giao",
      contact: null,
      starts: day,
      freq: "once" as const,
      urgent: false,
      step: 1,
      slot: 1,
      first_min: 600,
      times: 1,
      gap: 10,
      revision: 0,
      paused_from: null,
      stopped_from: null,
    },
    item: {
      id: "a",
      seq: null,
      day,
      state: "open" as const,
      note: null,
      happened: null,
    },
  };
  const renderList = (me: string) => (
    <DayList
      me={me}
      rows={[row]}
      groups={["received"]}
      busy={false}
      today={day}
      inspect={inspect}
      minute={900}
      visits={[]}
    />
  );
  const page = render(renderList("u"));
  fireEvent.click(screen.getByText("Bàn giao"));
  expect(inspect).toHaveBeenLastCalledWith(row);
  fireEvent.click(screen.getByRole("button", { name: "Đã hoàn thành" }));
  expect(inspect).toHaveBeenLastCalledWith(row, true);
  page.rerender(renderList("boss"));
  expect(screen.queryByText("Đã hoàn thành")).toBeNull();
});
it("lưu liên hệ chỉ chọn thợ và giữ nguyên việc cho đến khi người dùng lưu lịch", async () => {
  m.save.mockResolvedValueOnce({ id: "worker" });
  render(
    <WorkForm
      data={sample}
      date={day}
      repeat={false}
      initialTitle="Kiểm tra máy lạnh"
      save={m.save}
      busy={false}
      close={vi.fn()}
      onSaved={m.saved}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Giao ngoài" }));
  fireEvent.click(screen.getByRole("button", { name: "Thêm liên hệ" }));
  for (const [field, value] of [
    ["Họ tên", "Thợ mẫu"],
    ["Điện nước, máy lạnh, vệ sinh…", "Máy lạnh"],
    ["Số điện thoại", "0000 000 000"],
  ] as const) {
    fireEvent.change(screen.getByPlaceholderText(field), { target: { value } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Lưu và chọn" }));
  await screen.findByRole("button", { name: "Bỏ chọn" });
  expect(m.save).toHaveBeenCalledExactlyOnceWith({
    op: "contact",
    name: "Thợ mẫu",
    trade: "Máy lạnh",
    phone: "0000000000",
  });
  expect(m.saved).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue("Kiểm tra máy lạnh")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Lưu lịch" }));
  await waitFor(() => expect(m.saved).toHaveBeenCalledWith(day, false));
  expect(m.save).toHaveBeenLastCalledWith(
    expect.objectContaining({
      op: "create",
      contact: "worker",
      title: "Kiểm tra máy lạnh",
    }),
  );
});
