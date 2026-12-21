// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { deferDialog } from "@/lib/deferDialog";

it("chỉ tải lần mở đầu, đóng mở lại giữ bản nháp và dùng callback mới", async () => {
  function Sample({ open, onSave }: { open: boolean; onSave: (draft: string) => void }) {
    const [draft, setDraft] = useState("");
    if (!open) return null;
    return <><input value={draft} onChange={e => setDraft(e.target.value)} /><button onClick={() => onSave(draft)}>Lưu</button></>;
  }
  const load = vi.fn(async () => ({ default: Sample }));
  const Deferred = deferDialog(load);
  const first = vi.fn();
  const next = vi.fn();
  const view = render(<Deferred open={false} onSave={first} />);
  expect(load).not.toHaveBeenCalled();
  view.rerender(<Deferred open onSave={first} />);
  fireEvent.change(await screen.findByRole("textbox"), { target: { value: "nháp" } });
  view.rerender(<Deferred open={false} onSave={first} />);
  expect(screen.queryByRole("textbox")).toBeNull();
  view.rerender(<Deferred open onSave={next} />);
  fireEvent.click(screen.getByRole("button"));
  expect(next).toHaveBeenCalledWith("nháp");
  expect(first).not.toHaveBeenCalled();
  expect(load).toHaveBeenCalledTimes(1);
  view.unmount();
});

it("khóa nền trong lúc tải và không mở lại phiếu đã huỷ khi chunk tới muộn", async () => {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const mounted = vi.fn();
  const Slow = deferDialog(async () => {
    await wait;
    return { default: (props: { open: boolean; onOpenChange: (next: boolean) => void }) => {
      mounted();
      return props.open ? <div>Phiếu A</div> : null;
    } };
  });
  function List() {
    const [open, setOpen] = useState(false);
    return <>
      <button onClick={() => setOpen(true)}>Thu A</button>
      <button>Sửa B</button>
      <Slow open={open} onOpenChange={setOpen} />
    </>;
  }
  const view = render(<List />);
  fireEvent.click(screen.getByText("Thu A"));
  expect(await screen.findByRole("dialog", { name: /Đang tải/ })).toBeTruthy();
  expect(document.body.style.pointerEvents).toBe("none");
  expect(screen.queryByRole("button", { name: "Sửa B" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await act(async () => { release(); await wait; });
  expect(mounted).not.toHaveBeenCalled();
  expect(screen.queryByText("Phiếu A")).toBeNull();
  expect(screen.getByRole("button", { name: "Sửa B" })).toBeTruthy();
  view.unmount();
});
