// @vitest-environment jsdom
import {renderHook,cleanup} from '@testing-library/react';
import {afterEach} from 'vitest';
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  invalidateQueries: vi.fn(),
  rpc: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  useMutation: vi.fn((options: unknown) => options),
}));

vi.mock("@tanstack/react-query", () => ({
  useMutation: mocks.useMutation,
  useQueryClient: vi.fn(() => ({ invalidateQueries: mocks.invalidateQueries })),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: mocks.from,
    rpc: mocks.rpc,
  },
}));

vi.mock("@/lib/authSession",()=>({getSessionUser:async()=>({id:"u1"})}));
vi.mock("sonner", () => ({
  toast: {
    error: mocks.toastError,
    success: mocks.toastSuccess,
  },
}));

import {
  useApproveVoucher,
  useCancelIncomeExpense,
  useRestoreIncomeExpense,
  useUnapproveVoucher,
} from "./statusMutations";

type StatusMutation = {
  mutationFn: (id: string) => Promise<boolean>;
  onSuccess: (isTerminationForfeit: boolean) => void;
  onError: (error: unknown) => void;
};

const FORFEIT_INVALIDATION_KEYS = [
  "income-expenses",
  "accounts-with-balance",
  "invoices",
  "invoices-legacy",
  "invoice",
  "invoice-history",
  "invoice-vouchers",
  "invoice-statistics",
  "invoice-totals-by-ids",
  "first-invoice-details",
  "profit-report-invoices",
  "invoice-collectors",
  "unpaid-invoices",
  "ie-related-invoice",
  "room-latest-invoice",
  "payments",
  "payments-summary",
  "invoice-payments-summary",
  "dashboard-summary",
  "dashboard-alerts",
  "recent-activities",
  "deposit-dashboard",
  "cash-book",
  "cash-book-summary",
  "cash-flow-by-day",
  "settlement-report",
  "financial-analysis",
  "reports",
  "monthly-building-profit",
  "profit-verification",
] as const;

const getInvalidatedRoots = () =>
  mocks.invalidateQueries.mock.calls.map(
    ([filters]) => (filters as { queryKey: readonly unknown[] }).queryKey[0],
  );

let readbackPostingStatus: string | null = 'UNPOSTED';
// Đợt 5: phép đọc trạng thái phiếu TRƯỚC khi ghi dấu (readVoucherState). Mặc định thấy phiếu; ca nào cần nó hỏng thì đặt.
const STATE_COLUMNS = 'id,code,type,payment_id,approval_status,posting_status,approval_version,posting_version,verified_at';
let stateReadError: Record<string, unknown> | null = null;
const mockVoucherRead = (result: {
  data: Record<string, unknown> | null;
  error: Record<string, unknown> | null;
}) => {
  const builder: Record<string, ReturnType<typeof vi.fn>> = {};
  let columns='',id='';
  builder.select=vi.fn((value:string)=>{columns=value;return builder;});
  builder.eq=vi.fn((_column:string,value:string)=>{id=value;return builder;});
  builder.maybeSingle=vi.fn(async()=>{
    if(columns===STATE_COLUMNS)return stateReadError?{data:null,error:stateReadError}:{data:{id,code:'PT01',type:'EXPENSE',payment_id:null,approval_status:'APPROVED',posting_status:'UNPOSTED',approval_version:2,posting_version:1,verified_at:null},error:null};
    if(columns==='id,code,approval_status,posting_status,verified_at'){
      const status=[...mocks.rpc.mock.calls].reverse().find(([name])=>name==='set_termination_forfeit_status_v1')?.[1]?.p_status??'UNAPPROVED';
      return {data:{id,code:'PT01',approval_status:status,posting_status:readbackPostingStatus,verified_at:null},error:null};
    }
    return result;
  });
  mocks.from.mockReturnValue(builder);
  return builder;
};

beforeEach(() => {
  vi.clearAllMocks();localStorage.clear();readbackPostingStatus='UNPOSTED';stateReadError=null;
  mocks.from.mockReset();
  mocks.rpc.mockReset();mockVoucherRead({data:{},error:null});
});

afterEach(cleanup);

// Thang ba bậc phía client của nút Duyệt đã gỡ (đợt 1 sửa phiếu, 25/09/2026) —
// máy chủ làm trong approve_pending_income_expense_checked_v1. Cửa dự phòng khi
// thiếu set_termination_forfeit_status_v1 vẫn dùng chung cho Huỷ duyệt / Huỷ
// phiếu, nên bộ test này chạy qua Huỷ duyệt.
describe("termination forfeit status rollout fallback", () => {
  it.each([
    {
      name: "PostgREST schema cache miss",
      error: {
        code: "PGRST202",
        message:
          "Could not find the function public.set_termination_forfeit_status_v1 in the schema cache",
      },
    },
    {
      name: "top-level PostgreSQL function-not-found",
      error: {
        code: "42883",
        message:
          "function public.set_termination_forfeit_status_v1(uuid, text) does not exist",
      },
    },
  ])("uses the existing unapprove flow for $name", async ({ error }) => {
    const voucherQuery = mockVoucherRead({
      data: { system_source: null, notes: "Phiếu nhập tay", approval_version: 2 },
      error: null,
    });
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === "set_termination_forfeit_status_v1") {
        return { data: null, error };
      }
      if (name === "unapprove_voucher") {
        return { data: null, error: null };
      }
      throw new Error(`Unexpected RPC ${name}`);
    });

    const mutation = renderHook(()=>useUnapproveVoucher()).result.current as unknown as StatusMutation;
    await expect(mutation.mutationFn("voucher-1")).resolves.toBe(false);

    expect(mocks.rpc).toHaveBeenNthCalledWith(
      1,
      "set_termination_forfeit_status_v1",
      { p_voucher_id: "voucher-1", p_status: "UNAPPROVED" },
    );
    expect(mocks.rpc).toHaveBeenNthCalledWith(2, "unapprove_voucher", {
      voucher_id: "voucher-1",
      p_expected_approval_version: 2,
    });
    expect(mocks.from).toHaveBeenCalledWith("income_expenses");
    expect(voucherQuery.select).toHaveBeenCalledWith("system_source, notes");
    expect(voucherQuery.eq).toHaveBeenCalledWith("id", "voucher-1");
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  // Phiếu cũ có posting_status NULL (CHECK cho phép; prod 01/10/2026 còn 13 phiếu): thao tác đã
  // thành công thì không được báo "chưa xác nhận được trạng thái phiếu".
  it("confirms a status change on a legacy voucher whose posting_status is NULL", async () => {
    readbackPostingStatus = null;
    mockVoucherRead({ data: { system_source: null, notes: "Phiếu nhập tay", approval_version: 2 }, error: null });
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === "set_termination_forfeit_status_v1") return { data: null, error: { code: "PGRST202", message: "Could not find the function public.set_termination_forfeit_status_v1 in the schema cache" } };
      if (name === "unapprove_voucher") return { data: null, error: null };
      throw new Error(`Unexpected RPC ${name}`);
    });
    const mutation = renderHook(()=>useUnapproveVoucher()).result.current as unknown as StatusMutation;
    await expect(mutation.mutationFn("voucher-1")).resolves.toBe(false);
  });

  it("confirms restoring a legacy voucher whose posting_status is NULL", async () => {
    readbackPostingStatus = null;
    mockVoucherRead({ data: null, error: null });
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === "restore_income_expense") return { data: null, error: null };
      throw new Error(`Unexpected RPC ${name}`);
    });
    const mutation = renderHook(()=>useRestoreIncomeExpense()).result.current as unknown as { mutationFn: (id: string) => Promise<unknown> };
    await expect(mutation.mutationFn("voucher-1")).resolves.toMatchObject({ id: "voucher-1", approval_status: "UNAPPROVED", posting_status: null });
  });

  it.each([
    {
      name: "canonical revenue source",
      data: { system_source: "termination.forfeit_revenue", notes: null },
    },
    {
      name: "canonical offset source",
      data: { system_source: "termination.forfeit_offset", notes: null },
    },
    {
      name: "reviewed legacy marker",
      data: {
        system_source: null,
        notes: "[CẤN CỌC BỎ CỌC contract-id] Bút toán nội bộ",
      },
    },
  ])("fails closed for a known forfeit with missing RPC: $name", async ({ data }) => {
    const rpcError = {
      code: "PGRST202",
      message:
        "Could not find the function public.set_termination_forfeit_status_v1 in the schema cache",
    };
    mockVoucherRead({ data, error: null });
    mocks.rpc.mockResolvedValueOnce({ data: null, error: rpcError });

    const mutation = renderHook(()=>useUnapproveVoucher()).result.current as unknown as StatusMutation;
    await expect(mutation.mutationFn("forfeit-voucher")).rejects.toEqual(rpcError);
    expect(mocks.toastError).not.toHaveBeenCalled();
    mutation.onError(rpcError);

    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).toHaveBeenCalledOnce();
    expect(String(mocks.toastError.mock.calls[0][0])).not.toContain(rpcError.message);
  });

  it("fails closed when the voucher classification read fails", async () => {
    const rpcError = {
      code: "PGRST202",
      message:
        "Could not find the function public.set_termination_forfeit_status_v1 in the schema cache",
    };
    const readError = { code: "42501", message: "Voucher is not visible" };
    mockVoucherRead({ data: null, error: readError });
    mocks.rpc.mockResolvedValueOnce({ data: null, error: rpcError });

    const mutation = renderHook(()=>useUnapproveVoucher()).result.current as unknown as StatusMutation;
    await expect(mutation.mutationFn("hidden-voucher")).rejects.toEqual(readError);
    expect(mocks.toastError).not.toHaveBeenCalled();
    mutation.onError(readError);

    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).toHaveBeenCalledOnce();
    expect(String(mocks.toastError.mock.calls[0][0])).not.toContain(readError.message);
  });

  // Đợt 5: phép đọc trạng thái phiếu TRƯỚC khi ghi dấu hỏng ⇒ dừng trước mọi lệnh ghi (kể cả cửa bỏ cọc), không để dấu.
  it("fails closed before any write when the pre-marker state read fails", async () => {
    const readError = { code: "", message: "Failed to fetch" };
    stateReadError = readError;
    mockVoucherRead({ data: { system_source: null, notes: null, approval_version: 2 }, error: null });
    const mutation = renderHook(()=>useUnapproveVoucher()).result.current as unknown as StatusMutation;
    await expect(mutation.mutationFn("voucher-1")).rejects.toEqual(readError);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(Object.keys(localStorage).filter(key => key.startsWith("ihome:financial-pending:"))).toEqual([]);
  });

  it("fails closed when the voucher is missing or hidden by RLS", async () => {
    const rpcError = {
      code: "PGRST202",
      message:
        "Could not find the function public.set_termination_forfeit_status_v1 in the schema cache",
    };
    mockVoucherRead({ data: null, error: null });
    mocks.rpc.mockResolvedValueOnce({ data: null, error: rpcError });

    const mutation = renderHook(()=>useUnapproveVoucher()).result.current as unknown as StatusMutation;
    await expect(mutation.mutationFn("unknown-voucher")).rejects.toEqual(rpcError);
    expect(mocks.toastError).not.toHaveBeenCalled();
    mutation.onError(rpcError);

    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).toHaveBeenCalledOnce();
    expect(String(mocks.toastError.mock.calls[0][0])).not.toContain(rpcError.message);
  });

  it("keeps ordinary vouchers on the existing unapprove flow", async () => {
    mockVoucherRead({ data: { approval_version: 4 }, error: null });
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === "set_termination_forfeit_status_v1") {
        return {
          data: null,
          error: {
            code: "55000",
            message: "Voucher is not a termination forfeit pair",
          },
        };
      }
      if (name === "unapprove_voucher") {
        return { data: null, error: null };
      }
      throw new Error(`Unexpected RPC ${name}`);
    });

    const mutation = renderHook(()=>useUnapproveVoucher()).result.current as unknown as StatusMutation;
    await expect(mutation.mutationFn("ordinary-voucher")).resolves.toBe(false);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      name: "permission denial",
      error: { code: "42501", message: "Forbidden" },
    },
    {
      name: "forfeit integrity failure",
      error: {
        code: "55000",
        message: "Termination forfeit payment integrity check failed",
      },
    },
    {
      name: "missing internal dependency",
      error: {
        code: "42883",
        message: "function app_private.require_termination_forfeit_payment_v1(uuid) does not exist",
      },
    },
  ])("fails closed for $name", async ({ error }) => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error });

    const mutation = renderHook(()=>useUnapproveVoucher()).result.current as unknown as StatusMutation;
    await expect(mutation.mutationFn("voucher-1")).rejects.toEqual(error);
    expect(mocks.toastError).not.toHaveBeenCalled();
    mutation.onError(error);

    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).toHaveBeenCalledOnce();
    expect(String(mocks.toastError.mock.calls[0][0])).not.toContain(error.message);
  });
});

describe("huỷ duyệt phiếu — CAS approval_version (H3.2)", () => {
  // unapprove_voucher giờ khoá dòng và so approval_version. Trang gọi hook chỉ
  // đưa được `id` (IncomeExpensePage.tsx:585), nên chính hook phải đọc phiên
  // bản hiện tại rồi gửi kèm — đọc-rồi-CAS, chứ không phải ghi mù.
  it("đọc approval_version rồi gửi kèm khi huỷ duyệt", async () => {
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === "set_termination_forfeit_status_v1") {
        return { data: null, error: { code: "PGRST202", message: "not found" } };
      }
      if (name === "unapprove_voucher") return { data: null, error: null };
      throw new Error(`Unexpected RPC ${name}`);
    });
    // Cùng một builder phục vụ HAI lần đọc: phân loại phiếu thường
    // (system_source/notes) rồi mới tới approval_version.
    const voucherQuery = mockVoucherRead({
      data: { system_source: null, notes: null, approval_version: 7 },
      error: null,
    });

    const mutation = renderHook(()=>useUnapproveVoucher()).result.current as unknown as StatusMutation;
    await expect(mutation.mutationFn("voucher-9")).resolves.toBe(false);

    expect(voucherQuery.select).toHaveBeenCalledWith("approval_version");
    expect(voucherQuery.eq).toHaveBeenCalledWith("id", "voucher-9");
    expect(mocks.rpc).toHaveBeenCalledWith("unapprove_voucher", {
      voucher_id: "voucher-9",
      p_expected_approval_version: 7,
    });
  });

  it("đọc không ra phiên bản thì gửi null — server bỏ qua CAS, KHÔNG tự bịa số", async () => {
    // Bịa `?? 1` ở client tệ hơn là không CAS: nó biến một phép SO thành một
    // lời KHẲNG ĐỊNH sai, và lần đầu tiên nó sai đúng là lúc phiếu đã bị người
    // khác động vào (approval_version > 1) — tức đúng lúc CAS phải bắt.
    //
    // Phép thử này chạy ĐƯỜNG THẬT thay vì đọc mã nguồn tìm chuỗi `?? 1`: bản
    // grep cũ vẫn xanh khi đổi nhánh dự phòng thành `: 1` (đo bằng
    // scripts/dot-bien.mjs), vì con số bịa không nhất thiết viết bằng `??`.
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === "set_termination_forfeit_status_v1") {
        return { data: null, error: { code: "PGRST202", message: "not found" } };
      }
      if (name === "unapprove_voucher") return { data: null, error: null };
      throw new Error(`Unexpected RPC ${name}`);
    });
    // Phiếu thường (system_source/notes rỗng) nhưng cột phiên bản không đọc ra
    // số — đúng thế của một phiếu cũ chưa có approval_version, hoặc của một
    // dòng bị RLS giấu bớt cột.
    mockVoucherRead({
      data: { system_source: null, notes: null, approval_version: null },
      error: null,
    });

    const mutation = renderHook(()=>useUnapproveVoucher()).result.current as unknown as StatusMutation;
    await expect(mutation.mutationFn("voucher-9")).resolves.toBe(false);

    expect(mocks.rpc).toHaveBeenCalledWith("unapprove_voucher", {
      voucher_id: "voucher-9",
      // Đọc không ra phiên bản ⇒ BỎ tham số (server dùng DEFAULT NULL), không
      // gửi null: tham số có DEFAULT nên types.ts khai optional. Cùng một nhánh
      // trong thân hàm, chỉ khác ở chỗ tsc kiểm được.
      p_expected_approval_version: undefined,
    });
  });

  it("lệch phiên bản thì báo bằng lời người đọc được", async () => {
    const error = {
      code: "55000",
      message: "unapprove_voucher: approval_version mismatch (expected 7, found 8)",
    };
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === "set_termination_forfeit_status_v1") {
        return { data: null, error: { code: "PGRST202", message: "not found" } };
      }
      if (name === "unapprove_voucher") return { data: null, error };
      throw new Error(`Unexpected RPC ${name}`);
    });
    mockVoucherRead({
      data: { system_source: null, notes: null, approval_version: 7 },
      error: null,
    });

    const mutation = renderHook(()=>useUnapproveVoucher()).result.current as unknown as StatusMutation;
    await expect(mutation.mutationFn("voucher-9")).rejects.toEqual(error);
    expect(mocks.toastError).not.toHaveBeenCalled();
    mutation.onError(error);

    expect(mocks.toastError).toHaveBeenCalledWith(
      "Phiếu vừa được người khác thay đổi — hãy tải lại phiếu để kiểm tra.",
    );
  });
});

describe("termination forfeit status invalidations", () => {
  it.each([
    ["unapprove", "UNAPPROVED", useUnapproveVoucher],
    ["cancel", "CANCELLED", useCancelIncomeExpense],
  ] as const)("refreshes invoice, payment, dashboard, and report data after %s", async (
    _name,
    status,
    useStatusMutation,
  ) => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: null });

    const mutation = renderHook(()=>useStatusMutation()).result.current as unknown as StatusMutation;
    const result = await mutation.mutationFn("forfeit-voucher");
    mutation.onSuccess(result);

    expect(result).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "set_termination_forfeit_status_v1",
      { p_voucher_id: "forfeit-voucher", p_status: status },
    );
    expect(getInvalidatedRoots()).toEqual(
      expect.arrayContaining([...FORFEIT_INVALIDATION_KEYS]),
    );
  });
});

describe("duyệt phiếu — luôn kèm phiên bản đang xem (đợt 1 sửa phiếu)", () => {
  type ApproveMutation = {
    mutationFn: (input: { id: string; expectedApprovalVersion: number }) => Promise<{id:string;approved:boolean;mode?:string;already?:boolean}>;
    onSuccess: (result: {id:string;approved:boolean;mode?:string;already?:boolean}) => void;
  onError: (error: unknown) => void;
  };

  it("gọi RPC duyệt có kiểm phiên bản, không tự đi thang ba bậc ở client", async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: { id: "voucher-1", approved: true, mode: "VOUCHER" },
      error: null,
    });
    const mutation = renderHook(()=>useApproveVoucher()).result.current as unknown as ApproveMutation;
    await expect(
      mutation.mutationFn({ id: "voucher-1", expectedApprovalVersion: 3 }),
    ).resolves.toMatchObject({approved:true,mode:"VOUCHER"});
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith("approve_pending_income_expense_checked_v1", {
      p_voucher: "voucher-1",
      p_expected_approval_version: 3,
    });
  });

  it("cặp bỏ cọc ⇒ làm mới cả hoá đơn / báo cáo như trước", async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: { id: "forfeit-voucher", approved: true, mode: "FORFEIT_PAIR" },
      error: null,
    });
    const mutation = renderHook(()=>useApproveVoucher()).result.current as unknown as ApproveMutation;
    const result = await mutation.mutationFn({ id: "forfeit-voucher", expectedApprovalVersion: 1 });
    mutation.onSuccess(result);
    expect(result).toMatchObject({approved:true,mode:"FORFEIT_PAIR"});
    expect(getInvalidatedRoots()).toEqual(
      expect.arrayContaining([...FORFEIT_INVALIDATION_KEYS, "income-expense-revisions"]),
    );
  });

  it("phiếu vừa bị sửa (PT409) ⇒ báo tải lại, không duyệt", async () => {
    const error = { code: "PT409", message: "Phiếu vừa được sửa" };
    mocks.rpc.mockResolvedValueOnce({ data: null, error });
    const mutation = renderHook(()=>useApproveVoucher()).result.current as unknown as ApproveMutation;
    await expect(
      mutation.mutationFn({ id: "voucher-1", expectedApprovalVersion: 1 }),
    ).rejects.toEqual(error);
    expect(mocks.toastError).not.toHaveBeenCalled();
    mutation.onError(error);
    expect(mocks.toastError).toHaveBeenCalledWith(
      "Phiếu vừa được sửa — tải lại để xem thay đổi trước khi duyệt.",
    );
  });
});

describe('Can thiệp vòng đời hoa hồng có lý do', () => {
  it.each([
    ['UNAPPROVE', useUnapproveVoucher],
    ['RESTORE', useRestoreIncomeExpense],
  ] as const)('gửi %s đúng phiếu và lý do tới dispatcher, không gọi writer cũ', async (stage, hook) => {
    mockVoucherRead({data:{approval_version:7},error:null});
    mocks.rpc.mockResolvedValue({data:{changed:true},error:null});
    const {result}=renderHook(() => hook());
    const mutation=result.current as unknown as {mutationFn:(input:{id:string;reason:string})=>Promise<unknown>};
    await mutation.mutationFn({id:'commission-v1',reason:'Sửa lại theo biên bản đối chiếu'});
    expect(mocks.rpc).toHaveBeenCalledWith('intervene_commission_v1', {
      p_voucher_id:'commission-v1',p_stage:stage,p_reason:'Sửa lại theo biên bản đối chiếu',
      p_payload:stage==='UNAPPROVE'?{expected_approval_version:7}:{},
    });
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
});
