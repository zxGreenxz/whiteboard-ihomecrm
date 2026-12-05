// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Ba nguồn dữ liệu và bảng quyền đều là giả: test này kiểm LUẬT của useHomeSearch (nhóm nào được
// hỏi, hỏi bằng gì, trạng thái nào hiện ra), không chạm mạng.
const io = vi.hoisted(() => ({
  perms: undefined as Record<string, unknown> | undefined,
  permsState: { isLoading: false, isError: false, refetch: () => undefined as unknown },
  rooms: { data: undefined as unknown[] | undefined, isError: false, refetch: () => undefined as unknown },
  roomsOptions: [] as Array<{ enabled?: boolean } | undefined>,
  contracts: { data: undefined as unknown[] | undefined, isError: false },
  contractsOptions: [] as Array<{ enabled?: boolean } | undefined>,
  customers: {
    data: undefined as { data: unknown[]; count: number } | undefined,
    isError: false,
    isPlaceholderData: false,
    refetch: () => undefined as unknown,
  },
  customerCalls: [] as Array<{ filters: unknown; pagination: unknown; options: unknown }>,
  invoiceFetch: (_filters: unknown, _pagination: unknown): Promise<{ data: unknown[]; count: number }> =>
    Promise.resolve({ data: [], count: 0 }),
  invoiceCalls: [] as Array<{ filters: unknown; pagination: unknown }>,
}));

vi.mock("@/hooks/useMyPermissions", () => ({
  useMyPermissions: () => ({ data: io.perms, ...io.permsState }),
}));
vi.mock("@/hooks/useRooms", () => ({
  useRooms: (_buildingId: unknown, options?: { enabled?: boolean }) => {
    io.roomsOptions.push(options);
    return io.rooms;
  },
}));
vi.mock("@/hooks/useRoomsWithContracts", () => ({
  useRoomsWithActiveContracts: (_buildingId: unknown, options?: { enabled?: boolean }) => {
    io.contractsOptions.push(options);
    return io.contracts;
  },
}));
vi.mock("@/hooks/useCustomers", () => ({
  useCustomers: (filters: unknown, pagination: unknown, options: unknown) => {
    io.customerCalls.push({ filters, pagination, options });
    return io.customers;
  },
}));
vi.mock("@/hooks/useInvoices", () => ({
  invoicesListQuery: (filters: unknown, pagination: unknown) => ({
    queryKey: ["invoices", filters, pagination],
    queryFn: () => {
      io.invoiceCalls.push({ filters, pagination });
      return io.invoiceFetch(filters, pagination);
    },
  }),
}));

import { useHomeSearch } from "@/hooks/useHomeSearch";

const ALL = { rooms: { view: true }, customers: { view: true }, invoices: { view: true } };

const ROOMS = [
  { id: "tl-101", name: "101", status: "AVAILABLE", rent_price: 4_000_000, building: { id: "b1", name: "44TL", code: "44" } },
  { id: "tl-102", name: "102", status: "AVAILABLE", rent_price: 4_200_000, building: { id: "b1", name: "44TL", code: "44" } },
  { id: "pvc-101", name: "101", status: "AVAILABLE", rent_price: 5_000_000, building: { id: "b2", name: "111PVC", code: "111" } },
];

const farFuture = "2099-12-31";

function setup(text: string, query: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(({ t, q }: { t: string; q: string }) => useHomeSearch(t, q), {
    wrapper,
    initialProps: { t: text, q: query },
  });
}

const lastCustomerCall = () => io.customerCalls[io.customerCalls.length - 1];

describe("useHomeSearch", () => {
  afterEach(cleanup);
  beforeEach(() => {
    io.perms = ALL;
    io.permsState = { isLoading: false, isError: false, refetch: () => undefined };
    io.rooms = { data: ROOMS, isError: false, refetch: () => undefined };
    io.roomsOptions = [];
    io.contracts = { data: [], isError: false };
    io.contractsOptions = [];
    io.customers = { data: undefined, isError: false, isPlaceholderData: false, refetch: () => undefined };
    io.customerCalls = [];
    io.invoiceFetch = () => Promise.resolve({ data: [], count: 0 });
    io.invoiceCalls = [];
  });

  it("chưa gõ gì: cả ba nhóm đứng yên, không hỏi khách và hoá đơn", () => {
    const { result } = setup("", "");
    expect(result.current.rooms.status).toBe("idle");
    expect(result.current.customers.status).toBe("idle");
    expect(result.current.invoices.status).toBe("idle");
    expect(lastCustomerCall()?.options).toEqual({ enabled: false });
    expect(io.invoiceCalls).toEqual([]);
    // Ví dụ trong lời gợi ý lấy từ phòng thật của công ty.
    expect(result.current.sampleRoom).toEqual({ roomName: "101", buildingName: "44TL" });
  });

  it("phòng khớp ngay theo chuỗi đang gõ; khách và hoá đơn đợi chuỗi đã ngừng gõ", async () => {
    io.customers = { ...io.customers, data: { data: [{ id: "c1" }], count: 1 } };
    io.invoiceFetch = () => Promise.resolve({ data: [{ id: "i1" }], count: 7 });
    const { result, rerender } = setup("44TL 101", "");

    expect(result.current.rooms.status).toBe("ready");
    expect(result.current.rooms.rows.map((row) => row.room.id)).toEqual(["tl-101"]);
    // Đang gõ: hai nhóm máy chủ báo «đang tải», chưa có lệnh hỏi nào đi.
    expect(result.current.customers.status).toBe("loading");
    expect(result.current.customers.rows).toEqual([]);
    expect(lastCustomerCall()?.options).toEqual({ enabled: false });
    expect(result.current.invoices.status).toBe("loading");
    expect(io.invoiceCalls).toEqual([]);

    rerender({ t: "44TL 101", q: "44TL 101" });
    expect(lastCustomerCall()).toEqual({
      filters: { search: "44TL 101" },
      pagination: { page: 1, pageSize: 5 },
      options: { enabled: true },
    });
    expect(result.current.customers.status).toBe("ready");
    expect(result.current.customers.total).toBe(1);
    await waitFor(() => expect(result.current.invoices.status).toBe("ready"));
    // Có phòng khớp ⇒ hoá đơn tìm theo đúng phòng đó, không theo chữ.
    expect(io.invoiceCalls).toEqual([{ filters: { room_ids: ["tl-101"] }, pagination: { page: 1, pageSize: 5 } }]);
    expect(result.current.invoices.total).toBe(7);
    expect(result.current.invoices.rows).toEqual([{ id: "i1" }]);
  });

  it("gõ 1–3 chữ số là số phòng: không hỏi danh sách khách", () => {
    const { result } = setup("101", "101");
    expect(result.current.rooms.rows.map((row) => row.room.id)).toEqual(["tl-101", "pvc-101"]);
    expect(result.current.customers.status).toBe("idle");
    expect(lastCustomerCall()?.options).toEqual({ enabled: false });
  });

  it("kết quả khách của chuỗi trước không được hiện cho chuỗi chưa tới lượt hỏi", () => {
    io.customers = { ...io.customers, data: { data: [{ id: "c-cu" }], count: 1 }, isPlaceholderData: true };
    const { result } = setup("10", "10");
    expect(result.current.customers.status).toBe("idle");
    expect(result.current.customers.rows).toEqual([]);
    expect(result.current.customers.total).toBe(0);
  });

  it("số điện thoại gõ có dấu ngăn: khách được hỏi bằng dạng liền số; hoá đơn tìm theo chữ, không theo số tiền", async () => {
    setup("0901 234 567", "0901 234 567");
    expect(lastCustomerCall()?.filters).toEqual({ search: "0901234567" });
    await waitFor(() => expect(io.invoiceCalls).toHaveLength(1));
    expect(io.invoiceCalls[0]?.filters).toEqual({ search: "0901 234 567" });
  });

  it("đang gõ tiếp: kết quả của chuỗi đã chốt vẫn hiện nhưng được đánh dấu là đang làm mới", async () => {
    io.customers = { ...io.customers, data: { data: [{ id: "c1" }], count: 1 } };
    io.invoiceFetch = () => Promise.resolve({ data: [{ id: "i1" }], count: 1 });
    const { result, rerender } = setup("lan", "lan");
    await waitFor(() => expect(result.current.invoices.status).toBe("ready"));
    expect(result.current.customers.refreshing).toBe(false);
    expect(result.current.invoices.refreshing).toBe(false);

    // Người dùng gõ thêm một chữ; chuỗi đã ngừng gõ vẫn là «lan».
    rerender({ t: "lan a", q: "lan" });
    expect(result.current.customers).toMatchObject({ status: "ready", refreshing: true, total: 1 });
    expect(result.current.invoices).toMatchObject({ status: "ready", refreshing: true, total: 1 });
    // Chưa có lệnh hỏi nào cho chuỗi mới.
    expect(lastCustomerCall()?.filters).toEqual({ search: "lan" });
    expect(io.invoiceCalls).toHaveLength(1);
  });

  it("quá nhiều phòng cùng khớp: chưa tìm hoá đơn theo phòng, không cắt bớt danh sách phòng", () => {
    io.rooms = {
      data: Array.from({ length: 60 }, (_, i) => ({
        id: `r${i}`, name: `9${String(i).padStart(2, "0")}`, status: "AVAILABLE", rent_price: 1, building: { id: "b", name: "44TL", code: "44" },
      })),
      isError: false,
      refetch: () => undefined,
    };
    const { result } = setup("9", "9");
    expect(result.current.rooms.total).toBe(60);
    expect(result.current.rooms.rows).toHaveLength(6);
    expect(result.current.invoices.status).toBe("idle");
    expect(io.invoiceCalls).toEqual([]);
  });

  it("hoá đơn chờ danh sách phòng xong mới chốt cách tìm", async () => {
    io.rooms = { data: undefined, isError: false, refetch: () => undefined };
    const { result, rerender } = setup("44TL 101", "44TL 101");
    expect(result.current.rooms.status).toBe("loading");
    expect(result.current.invoices.status).toBe("loading");
    expect(io.invoiceCalls).toEqual([]);

    io.rooms = { data: ROOMS, isError: false, refetch: () => undefined };
    rerender({ t: "44TL 101", q: "44TL 101" });
    await waitFor(() => expect(io.invoiceCalls).toHaveLength(1));
    expect(io.invoiceCalls[0]?.filters).toEqual({ room_ids: ["tl-101"] });
  });

  it("danh sách phòng hỏng: nhóm Phòng báo lỗi, hoá đơn vẫn tìm được theo chữ", async () => {
    io.rooms = { data: undefined, isError: true, refetch: () => undefined };
    const { result } = setup("INV-2611", "INV-2611");
    expect(result.current.rooms.status).toBe("error");
    expect(result.current.rooms.rows).toEqual([]);
    await waitFor(() => expect(io.invoiceCalls).toHaveLength(1));
    expect(io.invoiceCalls[0]?.filters).toEqual({ search: "INV-2611" });
  });

  it("lỗi của nhóm khách và hoá đơn hiện thành lỗi, không thành danh sách rỗng", async () => {
    io.customers = { ...io.customers, isError: true };
    io.invoiceFetch = () => Promise.reject(new Error("mạng rớt"));
    const { result } = setup("lan anh", "lan anh");
    expect(result.current.customers.status).toBe("error");
    await waitFor(() => expect(result.current.invoices.status).toBe("error"));
    expect(result.current.invoices.rows).toEqual([]);
  });

  it("trạng thái, khách đang thuê và giá chỉ có khi đã biết hợp đồng; giá lấy theo hợp đồng", () => {
    io.contracts = { data: undefined, isError: false };
    const waiting = setup("44TL 101", "44TL 101");
    expect(waiting.result.current.rooms.rows[0]).toMatchObject({ status: null, tenantName: null, rentPrice: null });
    waiting.unmount();

    io.contracts = {
      data: [{ id: "tl-101", activeContract: { end_date: farFuture, rent_price: 3_800_000, tenant: { full_name: "Trần Thị B" } } }],
      isError: false,
    };
    const known = setup("44TL 10", "44TL 10");
    expect(known.result.current.rooms.rows).toMatchObject([
      // Giá niêm yết của phòng là 4.000.000; số hiện ra phải là giá trong hợp đồng.
      { room: { id: "tl-101" }, status: "OCCUPIED", tenantName: "Trần Thị B", rentPrice: 3_800_000 },
      { room: { id: "tl-102" }, status: "AVAILABLE", tenantName: null, rentPrice: 4_200_000 },
    ]);
  });

  it("chỉ hỏi dữ liệu của nhóm mà người dùng vào được trang đích", () => {
    io.perms = { customers: { view: true } };
    const { result } = setup("lan anh", "lan anh");
    expect(result.current.rooms.allowed).toBe(false);
    expect(result.current.invoices.allowed).toBe(false);
    expect(result.current.customers.allowed).toBe(true);
    expect(io.roomsOptions.every((options) => options?.enabled === false)).toBe(true);
    expect(io.contractsOptions.every((options) => options?.enabled === false)).toBe(true);
    expect(io.invoiceCalls).toEqual([]);
    expect(result.current.rooms.status).toBe("idle");
    expect(result.current.invoices.status).toBe("idle");
    expect(lastCustomerCall()?.options).toEqual({ enabled: true });
  });

  it("chỉ có quyền hoá đơn: vẫn tải danh sách phòng để tìm hoá đơn theo phòng, không hiện nhóm Phòng", async () => {
    io.perms = { invoices: { view: true } };
    const { result } = setup("44TL 101", "44TL 101");
    expect(io.roomsOptions.every((options) => options?.enabled === true)).toBe(true);
    expect(io.contractsOptions.every((options) => options?.enabled === false)).toBe(true);
    expect(result.current.rooms.allowed).toBe(false);
    expect(result.current.rooms.rows).toEqual([]);
    await waitFor(() => expect(io.invoiceCalls).toHaveLength(1));
    expect(io.invoiceCalls[0]?.filters).toEqual({ room_ids: ["tl-101"] });
  });

  it("bảng quyền hỏng khác với «không có quyền»", () => {
    io.perms = undefined;
    io.permsState = { isLoading: false, isError: true, refetch: () => undefined };
    const { result } = setup("101", "101");
    expect(result.current.permissionsError).toBe(true);
    expect(result.current.rooms.allowed).toBe(false);

    io.permsState = { isLoading: true, isError: false, refetch: () => undefined };
    const loading = setup("101", "101");
    expect(loading.result.current.permissionsLoading).toBe(true);
    expect(loading.result.current.permissionsError).toBe(false);
  });
});
