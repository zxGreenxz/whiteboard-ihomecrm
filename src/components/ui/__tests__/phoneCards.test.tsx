// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../table";

function viewport(initial: boolean) {
  const media = new EventTarget() as MediaQueryList;
  const resize = (phone: boolean) => {
    Object.defineProperty(media, "matches", { configurable: true, value: phone });
    media.dispatchEvent(new Event("change"));
  };
  resize(initial);
  vi.stubGlobal("matchMedia", () => media);
  return resize;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function List({ enabled = true, column = "Tên", count = 1 }) {
  return (
    <Table phoneCards={enabled}>
      <TableHeader>
        <TableRow>
          <TableHead>{column}</TableHead>
          <TableHead>Giá</TableHead>
          <TableHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {Array.from({ length: count }, (_, i) => (
          <TableRow key={i}>
            <TableCell>A</TableCell>
            <TableCell>100</TableCell>
            <TableCell><button type="button">Sửa</button></TableCell>
          </TableRow>
        ))}
        <TableRow>
          <TableCell colSpan={2}>Tổng</TableCell>
          <TableCell>Xem</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  );
}

const labels = (el: HTMLElement) =>
  Array.from(el.querySelectorAll("td"), (td) => td.dataset.label);

describe("Bảng dạng thẻ trên điện thoại", () => {
  it("không gắn nhãn cho ma trận hoặc ở kích thước desktop", () => {
    const resize = viewport(false);
    const { container, rerender } = render(<List />);
    expect(container.querySelector("[data-label]")).toBeNull();
    act(() => resize(true));
    expect(labels(container)).toEqual(["Tên", "Giá", "Thao tác", undefined, "Thao tác"]);
    rerender(<List enabled={false} />);
    expect(container.querySelector("[data-phone-cards]")).toBeNull();
  });

  it("đồng bộ khi nạp thêm dòng và thay đổi tiêu đề, giữ ô gộp cùng nút gốc", async () => {
    viewport(true);
    const { container, rerender, getByRole } = render(<List />);
    const edit = getByRole("button", { name: "Sửa" });
    rerender(<List column="Dịch vụ" count={2} />);
    await waitFor(() => expect(labels(container)).toEqual([
      "Dịch vụ", "Giá", "Thao tác", "Dịch vụ", "Giá", "Thao tác", undefined, "Thao tác",
    ]));
    expect(container.querySelector("button")).toBe(edit);
  });

  it("không áp nhãn của bảng cha vào bảng chi tiết", () => {
    viewport(true);
    const { container } = render(
      <Table phoneCards>
        <TableHeader><TableRow><TableHead>Phiếu</TableHead></TableRow></TableHeader>
        <TableBody><TableRow><TableCell><List /></TableCell></TableRow></TableBody>
      </Table>,
    );
    expect(labels(container).slice(0, 3)).toEqual(["Phiếu", "Tên", "Giá"]);
  });
});
