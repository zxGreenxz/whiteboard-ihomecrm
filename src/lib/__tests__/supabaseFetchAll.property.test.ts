import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { createClient } from "@supabase/supabase-js";
import { demTrangDau, fetchAllRows, SUPABASE_PAGE } from "../supabaseFetchAll";

// Giả lập một bảng N dòng và một builder trả đúng lát [from, to] (đóng 2 đầu),
// hệt PostgREST .range(). Khẳng định fetchAllRows luôn gộp đủ N dòng, đúng thứ
// tự, không sót/trùng — với mọi N kể cả bội số của trang.
//
// `serverMaxRows` mô phỏng cấu hình PostgREST/DB giới hạn max-rows THẤP HƠN
// pageSize: dù xin (to-from+1) dòng, server chỉ trả tối đa serverMaxRows.
function makeFakeTable(rows: number[], serverMaxRows = Infinity) {
  let calls = 0;
  const build = (from: number, to: number) => {
    calls++;
    // PostgREST range đóng 2 đầu: [from, to], tối đa (to-from+1) dòng, nhưng
    // server có thể cap thấp hơn (serverMaxRows).
    const width = to - from + 1;
    const take = Math.min(width, serverMaxRows);
    const slice = rows.slice(from, from + take);
    return Promise.resolve({ data: slice, error: null as unknown });
  };
  return { build, getCalls: () => calls };
}

describe("fetchAllRows", () => {
  it("gộp đủ mọi dòng với N tuỳ ý (0..3500), đúng thứ tự", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 3500 }), async (n) => {
        const rows = Array.from({ length: n }, (_, i) => i);
        const { build } = makeFakeTable(rows);
        const got = await fetchAllRows<number>(build);
        expect(got).not.toBeNull();
        expect(got!.length).toBe(n);
        expect(got).toEqual(rows);
      }),
      { numRuns: 60 },
    );
  });

  it("N là bội số đúng của trang vẫn dừng đúng (cần 1 trang rỗng cuối)", async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => i);
    const { build, getCalls } = makeFakeTable(rows);
    const got = await fetchAllRows<number>(build);
    expect(got!.length).toBe(2000);
    // 2000 = 2 trang đầy → cần trang thứ 3 (rỗng) để biết đã hết.
    expect(getCalls()).toBe(3);
  });

  // REGRESSION: server max-rows < pageSize. Bản cũ dừng ở "trang ngắn = hết" nên
  // chỉ lấy 400/2500 dòng → hụt tiền. Bản mới tiến theo số dòng thực → đủ.
  it("không suy 'trang ngắn = hết' khi server max-rows < pageSize", async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => i);
    const { build } = makeFakeTable(rows, 400); // server chỉ trả tối đa 400 dù xin 1000
    const got = await fetchAllRows<number>(build);
    expect(got).not.toBeNull();
    expect(got!.length).toBe(2500);
    expect(got).toEqual(rows);
  });

  it("giữ lỗi query; caller legacy chỉ nhận null khi yêu cầu rõ", async () => {
    const build = () => Promise.resolve({ data: null, error: new Error("boom") });
    await expect(fetchAllRows(build)).rejects.toThrow("boom");
    const got = await fetchAllRows(build, {throwOnError:false});
    expect(got).toBeNull();
  });

  it("tôn trọng pageSize nhỏ", async () => {
    const rows = Array.from({ length: 25 }, (_, i) => i);
    const { build } = makeFakeTable(rows);
    const got = await fetchAllRows<number>(build, { pageSize: 10 });
    expect(got!.length).toBe(25);
    expect(got).toEqual(rows);
  });

  // FAIL-CLOSED: chạm hardCap phải THROW, tuyệt đối không trả mảng bị cắt.
  it("throw khi vượt hardCap (không cắt mảng)", async () => {
    const rows = Array.from({ length: 5000 }, (_, i) => i);
    const { build } = makeFakeTable(rows);
    await expect(
      fetchAllRows<number>(build, { pageSize: 1000, hardCap: 2000 }),
    ).rejects.toThrow(/hardCap/);
  });

  // Order không ổn định (build trả trùng dòng mãi) → phải throw nhờ hardCap,
  // KHÔNG lặp vô tận và KHÔNG trả số sai.
  it("throw khi order không ổn định gây lặp (bắt qua hardCap)", async () => {
    const build = () =>
      Promise.resolve({ data: Array.from({ length: 1000 }, (_, i) => i), error: null as unknown });
    await expect(
      fetchAllRows<number>(build, { pageSize: 1000, hardCap: 3000 }),
    ).rejects.toThrow(/hardCap/);
  });

  it("throw RangeError khi pageSize/hardCap không hợp lệ", async () => {
    const build = () => Promise.resolve({ data: [], error: null as unknown });
    await expect(fetchAllRows(build, { pageSize: 0 })).rejects.toThrow(RangeError);
    await expect(fetchAllRows(build, { pageSize: 1.5 })).rejects.toThrow(RangeError);
    await expect(fetchAllRows(build, { pageSize: -10 })).rejects.toThrow(RangeError);
    await expect(fetchAllRows(build, { hardCap: 0 })).rejects.toThrow(RangeError);
    await expect(fetchAllRows(build, { pageSize: 1000, hardCap: 500 })).rejects.toThrow(RangeError);
  });

  it("SUPABASE_PAGE là 1000", () => {
    expect(SUPABASE_PAGE).toBe(1000);
  });
});

describe("fetchAllRows khi trang đầu xin tổng số dòng (demTrangDau)", () => {
  const counted = (rows: number[], serverMaxRows: number, reported = rows.length) => {
    const table = makeFakeTable(rows, serverMaxRows);
    const build = async (from: number, to: number) => ({
      ...await table.build(from, to), count: demTrangDau(from)?.count === "exact" ? reported : null,
    });
    return { build, getCalls: table.getCalls };
  };

  it("đủ dòng thì dừng ngay, không đọc thêm trang rỗng; vẫn gộp đủ khi server cắt trang", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 3500 }), fc.integer({ min: 200, max: 1500 }), async (n, cap) => {
        const rows = Array.from({ length: n }, (_, i) => i);
        const { build, getCalls } = counted(rows, cap);
        expect(await fetchAllRows<number>(build)).toEqual(rows);
        // Chỉ khi trang CUỐI (không phải trang đầu) đầy ắp mới hỏi thêm một trang, xem ca «dòng thêm giữa chừng».
        const width = Math.min(cap, SUPABASE_PAGE);
        const lastPageFull = width === SUPABASE_PAGE && n > SUPABASE_PAGE && n % SUPABASE_PAGE === 0;
        expect(getCalls()).toBe(Math.max(1, Math.ceil(n / width)) + (lastPageFull ? 1 : 0));
      }),
      { numRuns: 60 },
    );
  });

  it("dòng thêm giữa chừng: trang cuối đầy ắp thì hỏi thêm, không bỏ sót dòng vừa vào", async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => i);
    const build = async (from: number, to: number) => {
      if (from === SUPABASE_PAGE) rows.push(2000); // có người lập thêm ngay sau khi trang đầu báo tổng 2000
      return { data: rows.slice(from, to + 1), error: null as unknown, count: from === 0 ? 2000 : null };
    };
    expect(await fetchAllRows<number>(build)).toHaveLength(2001);
  });

  it("tổng vô lý (nhỏ hơn số đã nhận) thì không tin, đọc tới trang rỗng", async () => {
    const rows = Array.from({ length: 1001 }, (_, i) => i);
    const { build } = counted(rows, SUPABASE_PAGE, 0);
    expect(await fetchAllRows<number>(build)).toEqual(rows);
  });
});

describe("fetchAllRows tự xin tổng số dòng với builder thật của supabase-js", () => {
  const server = (total: number, tellsTotal = true) => {
    const asked: Array<{ offset: number; prefer: string | null }> = [];
    const client = createClient("https://may-chu-gia.test", "khoa-gia", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async (input, init) => {
        const url = new URL(String(input));
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const prefer = new Headers(init?.headers).get("prefer");
        asked.push({ offset, prefer });
        const rows = Array.from({ length: Math.max(0, Math.min(Number(url.searchParams.get("limit")), total - offset)) }, (_, i) => ({ id: offset + i }));
        const range = rows.length ? `${offset}-${offset + rows.length - 1}` : "*";
        return new Response(JSON.stringify(rows), { status: 200, headers: {
          "content-type": "application/json", "content-range": `${range}/${tellsTotal && prefer === "count=exact" ? total : "*"}`,
        } });
      } },
    });
    const table = () => fetchAllRows<{ id: number }>((from, to) => client.from("bang").select("id").order("id").range(from, to));
    const fakeName = "ham"; // để ngoài lời gọi: bộ kiểm bề mặt RPC đọc chuỗi trong rpc(...) như một hàm có thật trên máy chủ
    const rpc = () => fetchAllRows<{ id: number }>((from, to) => client.rpc(fakeName).order("id").range(from, to));
    return { asked, table, rpc };
  };

  it("một trang là đủ thì chỉ một lệnh, cả bảng lẫn hàm; bảng rỗng cũng vậy", async () => {
    for (const total of [0, 3, 1000]) for (const kind of ["table", "rpc"] as const) {
      const s = server(total);
      expect(await s[kind]()).toHaveLength(total);
      expect(s.asked, `${kind} ${total}`).toEqual([{ offset: 0, prefer: "count=exact" }]);
    }
  });

  it("nhiều trang: chỉ trang đầu xin tổng, không có lệnh đọc trang rỗng", async () => {
    const s = server(2500);
    const rows = await s.table();
    expect(rows!.map(row => row.id)).toEqual(Array.from({ length: 2500 }, (_, i) => i));
    expect(s.asked).toEqual([{ offset: 0, prefer: "count=exact" }, { offset: 1000, prefer: null }, { offset: 2000, prefer: null }]);
  });

  it("máy chủ không trả tổng thì vẫn đọc tới trang rỗng như cũ", async () => {
    const s = server(3, false);
    expect(await s.table()).toHaveLength(3);
    expect(s.asked.map(call => call.offset)).toEqual([0, 3]);
  });
});
