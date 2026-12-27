// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { RecordedAudio } from "@/hooks/quick-entry/useVoiceRecorder";
import type { TranscribeResult } from "@/hooks/quick-entry/quickEntryAi";
import { classifyAiError } from "@/lib/quickEntry/errors";

// Bộ ghi âm được thay bằng bản điều khiển tay: test giữ callback để "nói xong" khi muốn.
const rec = vi.hoisted(() => ({
  supported: true,
  state: "idle" as "idle" | "requesting" | "recording" | "error",
  error: null as string | null,
  onDone: null as ((a: RecordedAudio) => void) | null,
  start: vi.fn(),
  stop: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("@/hooks/quick-entry/useVoiceRecorder", () => ({
  MAX_RECORD_SECONDS: 30,
  useVoiceRecorder: (onDone: (a: RecordedAudio) => void) => {
    rec.onDone = onDone;
    return { supported: rec.supported, state: rec.state, seconds: 0, error: rec.error, start: rec.start, stop: rec.stop, cancel: rec.cancel };
  },
}));

import { QuickEntryComposer, type QuickEntryComposerProps } from "../QuickEntryComposer";

const audio: RecordedAudio = { blob: new Blob(["x"]), mimeType: "audio/webm", format: "webm", seconds: 3 };

function setup(over: Partial<QuickEntryComposerProps> = {}) {
  const props: QuickEntryComposerProps = {
    mode: "company",
    modes: ["company", "personal"],
    onModeChange: vi.fn(),
    onSubmitText: vi.fn(),
    onPhoto: vi.fn(),
    transcribe: vi.fn(async (): Promise<TranscribeResult> => ({ ok: true, text: "sơn ba trăm nghìn", model: null })),
    ...over,
  };
  const view = render(<QuickEntryComposer {...props} />);
  return {
    ...view,
    props,
    // Lúc đang ghi âm ô chữ nhường chỗ cho thanh ghi âm ⇒ tìm khi cần, không tìm sẵn.
    get box() {
      return screen.getByLabelText("Nội dung khoản chi") as HTMLTextAreaElement;
    },
  };
}

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => "blob:pending-bill");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  Object.assign(rec, { supported: true, state: "idle", error: null, onDone: null });
  vi.clearAllMocks();
});

describe("QuickEntryComposer — gõ chữ", () => {
  it.each(["requesting", "recording"] as const)("cancels %s audio on company change and preserves the unsent draft", async (state) => {
    const h = setup({ contextKey: "org-a" });
    fireEvent.change(h.box, { target: { value: "Giữ nội dung" } });
    fireEvent.change(screen.getByLabelText("Chọn ảnh kèm nội dung"), { target: { files: [new File(["img"], "bill.png", { type: "image/png" })] } });
    fireEvent.click(screen.getByRole("button", { name: "Nói" }));
    rec.state = state;
    h.rerender(<QuickEntryComposer {...h.props} contextKey="org-b" />);
    expect(rec.cancel).toHaveBeenCalledOnce();
    await act(async () => rec.onDone?.(audio));
    expect(h.props.transcribe).not.toHaveBeenCalled();
    rec.state = "idle";
    h.rerender(<QuickEntryComposer {...h.props} contextKey="org-b" />);
    expect(h.box.value).toBe("Giữ nội dung");
    expect(screen.getByText("bill.png")).toBeTruthy();
  });
  it("keeps the photo and text until a company is chosen, then sends together", () => {
    const h = setup({ appearance: "personal", aiContextRequired: true, contextKey: "personal" });
    fireEvent.change(h.box, { target: { value: "Nội dung giữ lại" } });
    const file = new File(["img"], "bill.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Chọn ảnh bill"), { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: "Gửi" }));
    fireEvent.click(screen.getByRole("button", { name: "Nói" }));
    expect(rec.start).not.toHaveBeenCalled();
    expect(h.props.onPhoto).not.toHaveBeenCalled();
    expect(h.box.value).toBe("Nội dung giữ lại");
    h.rerender(<QuickEntryComposer {...h.props} aiContextRequired={false} contextKey="org-1" />);
    expect(screen.queryByText(/Chọn công ty/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Gửi" }));
    expect(h.props.onPhoto).toHaveBeenCalledExactlyOnceWith(file, "Nội dung giữ lại");
  });
  it("does not submit old voice results into the newly selected company", async () => {
    let finish!: (r: TranscribeResult) => void;
    const h = setup({ contextKey: "org-1", transcribe: vi.fn(() => new Promise<TranscribeResult>(r => { finish = r; })) });
    act(() => { rec.onDone?.(audio); });
    h.rerender(<QuickEntryComposer {...h.props} contextKey="org-2" />);
    await act(async () => finish({ ok: true, text: "chi 200k", model: null }));
    expect(h.props.onSubmitText).not.toHaveBeenCalled();
  });
  it("personal home voice launcher opens the real voice flow while retaining typed content", () => {
    const h = setup({ appearance: "personal", transcribe: null });
    fireEvent.change(h.box, { target: { value: "Nội dung giữ lại" } });
    h.rerender(
      <QuickEntryComposer
        {...h.props}
        launchAction={{ id: 1, action: "voice" }}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain(
      "micro trên bàn phím",
    );
    expect(h.box.value).toBe("Nội dung giữ lại");
  });

  it('đổi chế độ đang lỗi dữ liệu vẫn giữ ảnh và chữ; chỉ chốt nơi gửi khi gửi',()=>{
    const h=setup({mode:'personal'});
    fireEvent.change(h.box,{target:{value:'Nội dung giữ lại'}});
    const file=new File(['img'],'bill.png',{type:'image/png'});
    fireEvent.change(screen.getByLabelText('Chọn ảnh kèm nội dung'),{target:{files:[file]}});
    h.rerender(<QuickEntryComposer {...h.props} mode="company" disabled/>);
    expect(h.box.value).toBe('Nội dung giữ lại');expect(screen.getByText('bill.png')).toBeTruthy();
    expect(screen.getByRole('button',{name:'Cá nhân'})).toHaveProperty('disabled',false);
    fireEvent.keyDown(h.box,{key:'Enter'});expect(h.props.onPhoto).not.toHaveBeenCalled();
    h.rerender(<QuickEntryComposer {...h.props} mode="personal"/>);
    fireEvent.keyDown(h.box,{key:'Enter'});expect(h.props.onPhoto).toHaveBeenCalledWith(file,'Nội dung giữ lại');
  });
  it("Enter ⇒ gửi chữ đã cắt khoảng trắng và xoá ô", () => {
    const { props, box } = setup();
    fireEvent.change(box, { target: { value: "  102LVT sơn 300k  " } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(props.onSubmitText).toHaveBeenCalledWith("102LVT sơn 300k");
    expect(box.value).toBe("");
  });

  it("Shift+Enter xuống dòng, không gửi; đang gõ bộ gõ (IME) cũng không gửi", () => {
    const { props, box } = setup();
    fireEvent.change(box, { target: { value: "bún bò 50k" } });
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(box, { key: "Enter", isComposing: true });
    expect(props.onSubmitText).not.toHaveBeenCalled();
  });

  it("ô trống ⇒ nút gửi không có, chỉ có mic", () => {
    setup();
    expect(screen.queryByRole("button", { name: "Gửi" })).toBeNull();
    expect(screen.getByRole("button", { name: "Nói" })).toBeTruthy();
  });
});

describe("QuickEntryComposer — giọng nói (chỉ OpenRouter, chủ chốt 01/10)", () => {
  it("chạm mic ⇒ ghi âm; nói xong ⇒ tự gửi chữ đã chép và xoá ô", async () => {
    const { props, box } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Nói" }));
    expect(rec.start).toHaveBeenCalledTimes(1);
    await act(async () => rec.onDone?.(audio));
    expect(props.transcribe).toHaveBeenCalledWith(audio);
    expect(box.value).toBe("");
    expect(props.onSubmitText).toHaveBeenCalledExactlyOnceWith("sơn ba trăm nghìn");
  });

  it("trình duyệt CÓ nhận giọng cũng không dùng — luôn ghi âm gửi OpenRouter", () => {
    const Fake = vi.fn();
    vi.stubGlobal("webkitSpeechRecognition", Fake);
    vi.stubGlobal("SpeechRecognition", Fake);
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Nói" }));
    expect(rec.start).toHaveBeenCalledTimes(1);
    expect(Fake).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("OpenRouter lỗi ⇒ báo lỗi kèm gợi ý mic trên bàn phím", async () => {
    const transcribe = vi.fn(async (): Promise<TranscribeResult> => ({ ok: false, error: classifyAiError({ status: 503, code: "quick_entry_all_failed" }) }));
    setup({ transcribe });
    fireEvent.click(screen.getByRole("button", { name: "Nói" }));
    await act(async () => rec.onDone?.(audio));
    expect(screen.getByRole("status").textContent).toMatch(/Các mô hình AI đều đang lỗi.*micro trên bàn phím/);
  });

  it("giọng nói tắt cho phiên (transcribe = null) ⇒ không ghi âm, gợi ý mic trên bàn phím", () => {
    setup({ transcribe: null });
    fireEvent.click(screen.getByRole("button", { name: "Nói" }));
    expect(rec.start).not.toHaveBeenCalled();
    expect(screen.getByText(/micro trên bàn phím/)).toBeTruthy();
  });

  it("máy không ghi âm được ⇒ gợi ý mic trên bàn phím", () => {
    rec.supported = false;
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Nói" }));
    expect(rec.start).not.toHaveBeenCalled();
    expect(screen.getByText(/micro trên bàn phím/)).toBeTruthy();
  });

  it("bị từ chối quyền micro ⇒ hiện lời báo của bộ ghi âm", () => {
    rec.error = "Bạn chưa cho phép dùng micro cho trang này.";
    setup();
    expect(screen.getByRole("status").textContent).toContain("Bạn chưa cho phép dùng micro");
  });

  it("đang ghi âm ⇒ có nút Huỷ và Xong; Xong dừng ghi để gửi OpenRouter", () => {
    rec.state = "recording";
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Xong" }));
    expect(rec.stop).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Huỷ ghi âm" }));
    expect(rec.cancel).toHaveBeenCalledTimes(1);
  });
});

describe("QuickEntryComposer — ảnh và chế độ", () => {
  const pickAttachment = () => {
    const file = new File(["img"], "bill.jpg", { type: "image/jpeg" });
    fireEvent.change(screen.getByLabelText("Chọn ảnh kèm nội dung"), { target: { files: [file] } });
    return file;
  };

  it.each([undefined, "personal"] as const)("kẹp ảnh (%s) tự thu âm rồi gửi ảnh cùng chữ và lời nói", async (appearance) => {
    const h = setup({ appearance });
    fireEvent.change(h.box, { target: { value: "102LVT" } });
    const file = pickAttachment();
    expect(rec.start).toHaveBeenCalledOnce();
    expect(h.props.onPhoto).not.toHaveBeenCalled();
    expect(h.box).not.toBe(document.activeElement);
    await act(async () => rec.onDone?.(audio));
    expect(h.props.onPhoto).toHaveBeenCalledExactlyOnceWith(file, "102LVT sơn ba trăm nghìn");
    expect(h.props.onSubmitText).not.toHaveBeenCalled();
  });

  it("hủy chọn ảnh không bật micro", () => {
    setup();
    fireEvent.change(screen.getByLabelText("Chọn ảnh kèm nội dung"), { target: { files: [] } });
    expect(rec.start).not.toHaveBeenCalled();
  });

  it.each(["unavailable", "missing-company"])("kẹp ảnh khi %s giữ ảnh để bổ sung thủ công", (reason) => {
    const h = setup({ transcribe: reason === "unavailable" ? null : vi.fn(), aiContextRequired: reason === "missing-company" });
    pickAttachment();
    expect(rec.start).not.toHaveBeenCalled();
    expect(h.props.onPhoto).not.toHaveBeenCalled();
    expect(screen.getByAltText("Ảnh chờ gửi")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(reason === "unavailable" ? /micro trên bàn phím/ : /Chọn công ty/);
  });

  it("camera và thư viện ảnh không tự bật micro", () => {
    const h = setup({ appearance: "personal" });
    const file = new File(["img"], "bill.jpg", { type: "image/jpeg" });
    for (const name of ["Chụp ảnh bill", "Chọn ảnh bill"]) fireEvent.change(screen.getByLabelText(name), { target: { files: [file] } });
    expect(rec.start).not.toHaveBeenCalled();
    expect(h.props.onPhoto).not.toHaveBeenCalled();
  });

  it("nút mới đứng trước camera; ảnh chờ tới khi gửi cả caption", () => {
    const { props, box } = setup();
    const buttons = screen.getAllByRole("button");
    expect(buttons.indexOf(screen.getByRole("button", { name: "Ảnh kèm nội dung" }))).toBeLessThan(
      buttons.indexOf(screen.getByRole("button", { name: "Chụp bill" })),
    );
    const file = pickAttachment();
    expect(props.onPhoto).not.toHaveBeenCalled();
    expect(screen.getByAltText("Ảnh chờ gửi")).toBeTruthy();
    fireEvent.change(box, { target: { value: "  102LVT sửa điện  " } });
    fireEvent.click(screen.getByRole("button", { name: "Gửi" }));
    expect(props.onPhoto).toHaveBeenCalledExactlyOnceWith(file, "102LVT sửa điện");
    expect(props.onSubmitText).not.toHaveBeenCalled();
    expect(screen.queryByAltText("Ảnh chờ gửi")).toBeNull();
    expect(box.value).toBe("");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:pending-bill");
  });

  it("ảnh + chữ + giọng nói ⇒ gửi chung đúng một lần, không cần bấm Gửi", async () => {
    const { props, box } = setup();
    const file = pickAttachment();
    fireEvent.change(box, { target: { value: "102LVT" } });
    fireEvent.click(screen.getByRole("button", { name: "Nói" }));
    await act(async () => rec.onDone?.(audio));
    expect(props.onPhoto).toHaveBeenCalledExactlyOnceWith(file, "102LVT sơn ba trăm nghìn");
    expect(props.onSubmitText).not.toHaveBeenCalled();
    expect(box.value).toBe("");
  });

  it("ảnh không có caption vẫn gửi được; bỏ ảnh giữ lại chữ để gửi riêng", () => {
    const { props, box } = setup();
    const file = pickAttachment();
    fireEvent.click(screen.getByRole("button", { name: "Gửi" }));
    expect(props.onPhoto).toHaveBeenCalledExactlyOnceWith(file, "");
    pickAttachment();
    fireEvent.change(box, { target: { value: "sơn 300k" } });
    fireEvent.click(screen.getByRole("button", { name: "Bỏ ảnh đính kèm" }));
    fireEvent.keyDown(box, { key: "Enter" });
    expect(props.onSubmitText).toHaveBeenCalledExactlyOnceWith("sơn 300k");
    expect(props.onPhoto).toHaveBeenCalledTimes(1);
  });

  it.each(["error", "empty"])("nhận dạng %s ⇒ giữ ảnh/chữ, không tự gửi", async (outcome) => {
    const transcribe = vi.fn(async (): Promise<TranscribeResult> => outcome === "empty"
      ? { ok: true, text: "  ", model: null }
      : { ok: false, error: classifyAiError({ status: 503, code: "quick_entry_all_failed" }) });
    const { props, box } = setup({ transcribe });
    pickAttachment();
    fireEvent.change(box, { target: { value: "102LVT" } });
    await act(async () => rec.onDone?.(audio));
    expect(props.onPhoto).not.toHaveBeenCalled();
    expect(props.onSubmitText).not.toHaveBeenCalled();
    expect(box.value).toBe("102LVT");
    expect(screen.getByAltText("Ảnh chờ gửi")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBeTruthy();
  });

  it("đang chép lời khoá gửi/đổi chế độ; callback dừng lặp không gửi đôi", async () => {
    let resolve!: (r: TranscribeResult) => void;
    const transcribe = vi.fn(() => new Promise<TranscribeResult>((r) => { resolve = r; }));
    const { props, box } = setup({ transcribe });
    const file = pickAttachment();
    fireEvent.change(box, { target: { value: "102LVT" } });
    act(() => { rec.onDone?.(audio); rec.onDone?.(audio); });
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(box.disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Cá nhân" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Gửi" }));
    expect(props.onPhoto).not.toHaveBeenCalled();
    await act(async () => resolve({ ok: true, text: "sơn 300k", model: null }));
    expect(props.onPhoto).toHaveBeenCalledExactlyOnceWith(file, "102LVT sơn 300k");
  });

  it("rời trang trong lúc chép lời ⇒ bỏ kết quả muộn, giải phóng ảnh", async () => {
    let resolve!: (r: TranscribeResult) => void;
    const transcribe = vi.fn(() => new Promise<TranscribeResult>((r) => { resolve = r; }));
    const { props, unmount } = setup({ transcribe });
    pickAttachment();
    act(() => rec.onDone?.(audio));
    unmount();
    await act(async () => resolve({ ok: true, text: "sơn 300k", model: null }));
    expect(props.onPhoto).not.toHaveBeenCalled();
    expect(props.onSubmitText).not.toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:pending-bill");
  });

  it("chọn ảnh ⇒ gửi file cho trang cha", () => {
    const { props } = setup();
    const file = new File(["img"], "bill.jpg", { type: "image/jpeg" });
    fireEvent.change(screen.getByLabelText("Chọn ảnh bill"), { target: { files: [file] } });
    expect(props.onPhoto).toHaveBeenCalledWith(file);
  });

  it("dán ảnh vào ô chữ ⇒ đọc như ảnh bill", () => {
    const { props, box } = setup();
    const file = new File(["img"], "shot.png", { type: "image/png" });
    fireEvent.paste(box, { clipboardData: { files: [file], items: [] } });
    expect(props.onPhoto).toHaveBeenCalledWith(file);
  });

  it("có hai quyền ⇒ công tắc Công ty/Cá nhân; chỉ một quyền ⇒ không có công tắc", () => {
    const { props } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Cá nhân" }));
    expect(props.onModeChange).toHaveBeenCalledWith("personal");
    cleanup();
    setup({ modes: ["personal"], mode: "personal" });
    expect(screen.queryByRole("group", { name: "Ghi vào" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cá nhân" })).toBeNull();
  });
});

describe("QuickEntryComposer — mô hình đã chép lời", () => {
  it("chép giọng xong ⇒ hiện tên mô hình ĐÃ chép; không có ô chọn mô hình", async () => {
    const transcribe = vi.fn(async (): Promise<TranscribeResult> => ({ ok: true, text: "bún bò 50k", model: "deepgram/nova-3" }));
    setup({ transcribe });
    expect(screen.queryByRole("button", { name: /Mô hình AI/ })).toBeNull();
    await act(async () => {
      rec.onDone?.(audio);
    });
    expect(screen.getByText(/Chép bằng Deepgram Nova 3/)).toBeTruthy();
  });
});

describe("QuickEntryComposer — dữ liệu nền còn đang tải", () => {
  it("gõ được ngay; bấm gửi thì giữ lại, tải xong tự gửi cả chữ gõ thêm", () => {
    const h = setup({ waiting: true });
    expect(h.box.disabled).toBe(false);
    fireEvent.change(h.box, { target: { value: "bún bò 50k" } });
    fireEvent.keyDown(h.box, { key: "Enter" });
    expect(h.props.onSubmitText).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toMatch(/sẽ tự gửi/);
    fireEvent.change(h.box, { target: { value: "bún bò 50k, trà đá 5k" } });
    h.rerender(<QuickEntryComposer {...h.props} waiting={false} />);
    expect(h.props.onSubmitText).toHaveBeenCalledExactlyOnceWith("bún bò 50k, trà đá 5k");
    expect(h.box.value).toBe("");
  });

  it("chưa bấm gửi thì tải xong không tự gửi", () => {
    const h = setup({ waiting: true });
    fireEvent.change(h.box, { target: { value: "xăng 100k" } });
    h.rerender(<QuickEntryComposer {...h.props} waiting={false} />);
    expect(h.props.onSubmitText).not.toHaveBeenCalled();
    expect(h.box.value).toBe("xăng 100k");
  });

  it("tải hỏng (bị khoá) thì không gửi, giữ nguyên nội dung", () => {
    const h = setup({ waiting: true });
    fireEvent.change(h.box, { target: { value: "xăng 100k" } });
    fireEvent.keyDown(h.box, { key: "Enter" });
    h.rerender(<QuickEntryComposer {...h.props} waiting={false} disabled />);
    expect(h.props.onSubmitText).not.toHaveBeenCalled();
    expect(h.box.value).toBe("xăng 100k");
  });

  it.each([
    ["đổi công ty", { contextKey: "org-b" }],
    ["đổi đích ghi", { mode: "personal" as const }],
  ])("%s trước khi tải xong ⇒ huỷ lượt gửi đang giữ, chữ vẫn còn", (_case, change) => {
    const h = setup({ waiting: true, contextKey: "org-a" });
    fireEvent.change(h.box, { target: { value: "102LVT sơn 300k" } });
    fireEvent.keyDown(h.box, { key: "Enter" });
    h.rerender(<QuickEntryComposer {...h.props} {...change} waiting />);
    h.rerender(<QuickEntryComposer {...h.props} {...change} waiting={false} />);
    expect(h.props.onSubmitText).not.toHaveBeenCalled();
    expect(h.box.value).toBe("102LVT sơn 300k");
  });

  it("đổi đích đúng lượt dữ liệu vừa về ⇒ không tự gửi sang đích mới", () => {
    const h = setup({ waiting: true, mode: "personal", contextKey: "org-a" });
    fireEvent.change(h.box, { target: { value: "bún bò 50k" } });
    fireEvent.keyDown(h.box, { key: "Enter" });
    h.rerender(<QuickEntryComposer {...h.props} mode="company" contextKey="org-a" waiting={false} />);
    expect(h.props.onSubmitText).not.toHaveBeenCalled();
    expect(h.box.value).toBe("bún bò 50k");
  });

  it("đang ghi âm lúc dữ liệu về ⇒ đợi nói xong rồi gửi chung một lần", async () => {
    const h = setup({ waiting: true });
    fireEvent.change(h.box, { target: { value: "bún bò 50k" } });
    fireEvent.keyDown(h.box, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Nói" }));
    rec.state = "recording";
    h.rerender(<QuickEntryComposer {...h.props} waiting={false} />);
    expect(h.props.onSubmitText).not.toHaveBeenCalled();
    rec.state = "idle";
    await act(async () => rec.onDone?.(audio));
    expect(h.props.onSubmitText).toHaveBeenCalledExactlyOnceWith("bún bò 50k sơn ba trăm nghìn");
  });

  it("ảnh bill chọn lúc đang tải được giữ, tải xong mới gửi", () => {
    const h = setup({ waiting: true });
    const bill = new File(["img"], "bill.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Chọn ảnh bill"), { target: { files: [bill] } });
    expect(h.props.onPhoto).not.toHaveBeenCalled();
    h.rerender(<QuickEntryComposer {...h.props} waiting={false} />);
    expect(h.props.onPhoto).toHaveBeenCalledExactlyOnceWith(bill, "");
  });
});
