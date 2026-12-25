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
  useRestoreIncomeExpense,
} from "./statusMutations";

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
    if(columns==='id,code,type,approval_status,posting_status,posting_mode,verified_at'){
      return {data:{id,code:'PT01',type:'EXPENSE',approval_status:'UNAPPROVED',posting_status:readbackPostingStatus,posting_mode:'CASHBOOK',verified_at:null},error:null};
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

describe("khôi phục phiếu đã huỷ", () => {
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

  // Đợt 5: phép đọc trạng thái phiếu TRƯỚC khi ghi dấu hỏng ⇒ dừng trước mọi lệnh ghi, không để dấu.
  it("fails closed before any write when the pre-marker state read fails", async () => {
    const readError = { code: "", message: "Failed to fetch" };
    stateReadError = readError;
    mockVoucherRead({ data: null, error: null });
    const mutation = renderHook(()=>useRestoreIncomeExpense()).result.current as unknown as { mutationFn: (id: string) => Promise<unknown> };
    await expect(mutation.mutationFn("voucher-1")).rejects.toEqual(readError);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(Object.keys(localStorage).filter(key => key.startsWith("ihome:financial-pending:"))).toEqual([]);
  });

  it("báo đúng trạng thái mới của phiếu, không dùng chữ «duyệt»", () => {
    const { onSuccess } = renderHook(()=>useRestoreIncomeExpense()).result.current as unknown as { onSuccess: (row: unknown, input: string) => void };
    const row = { id: "v1", code: "PC01", type: "EXPENSE", approval_status: "APPROVED", posting_status: "UNPOSTED", posting_mode: "CASHBOOK" };
    onSuccess(row, "v1");
    expect(mocks.toastSuccess).toHaveBeenLastCalledWith("Đã khôi phục phiếu PC01. Phiếu đang ở trạng thái Chưa chi.");
    onSuccess({ ...row, type: "INCOME", posting_status: "POSTED" }, "v1");
    expect(mocks.toastSuccess).toHaveBeenLastCalledWith("Đã khôi phục phiếu PC01. Phiếu đang ở trạng thái Đã thu.");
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

it('khôi phục phiếu hoa hồng gửi đúng phiếu và lý do tới cửa can thiệp hoa hồng, không gọi cửa khôi phục thường', async () => {
  mocks.rpc.mockResolvedValue({data:{changed:true},error:null});
  const {result}=renderHook(() => useRestoreIncomeExpense());
  const mutation=result.current as unknown as {mutationFn:(input:{id:string;reason:string})=>Promise<unknown>};
  await mutation.mutationFn({id:'commission-v1',reason:'Sửa lại theo biên bản đối chiếu'});
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('intervene_commission_v1', {
    p_voucher_id:'commission-v1',p_stage:'RESTORE',p_reason:'Sửa lại theo biên bản đối chiếu',p_payload:{},
  });
});
