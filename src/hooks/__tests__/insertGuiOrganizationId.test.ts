import { beforeEach, describe, expect, it, vi } from "vitest";

// These mutation-only tests call each hook once; preserve its per-instance ref.
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useRef: <T,>(initial: T) => ({ current: initial }),
}));

/**
 * Plan I3 (rà soát 15/09/2026): trigger BEFORE INSERT của 33 bảng chuyển sang
 * app_private.autofill_org_strict — fail-closed với người thuộc hai tổ chức.
 * Mỗi hook ghi thẳng bảng phải gửi `organization_id` = tổ chức ĐANG CHỌN.
 *
 * Cách đo: mock `supabase.from(...).insert` ghi lại tham số theo bảng; mock
 * `useOrganization` trả tổ chức đang chọn; gọi thẳng `mutationFn` của hook.
 * Mock supabase luôn trả `{ data, error }` (supabase.rpc/from không bao giờ
 * ném — mockRejectedValue ở đây là xanh giả).
 */
const io = vi.hoisted(() => ({
  ORG: "dddd0000-0000-4000-8000-000000000001" as string,
  org: "dddd0000-0000-4000-8000-000000000001" as string | null,
  inserts: [] as Array<{ table: string; payload: unknown }>,
  /** Dữ liệu trả về cho truy vấn DANH SÁCH theo bảng (await builder / maybeSingle). */
  rows: {} as Record<string, unknown[]>,
  /** Dữ liệu trả về cho `.single()` theo bảng. */
  single: {} as Record<string, unknown>,
  goiRpc: vi.fn(),
  goiBang: vi.fn(),
}));

function builder(table: string) {
  const b: Record<string, unknown> = {};
  let writtenPayload:unknown;
  for (const m of [
    "select", "eq", "neq", "is", "in", "not", "or", "ilike", "gte", "lte", "gt", "lt",
    "order", "limit", "range", "delete", "update", "filter", "match", "contains", "returns",
  ]) {
    b[m] = () => b;
  }
  b.insert = (payload: unknown) => {
    io.inserts.push({ table, payload });
    writtenPayload=payload;
    return b;
  };
  b.upsert = b.insert;
  b.single = async () => ({ data: io.single[table] ?? { id: `${table}-id`, ...((table === "jobs" || table === "document_templates") && writtenPayload && typeof writtenPayload === "object" ? writtenPayload : {}) }, error: null });
  b.maybeSingle = async () => ({ data: (io.rows[table] ?? [])[0] ?? null, error: null });
  b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
    // material_purchase_items (đợt 9): dòng mang mã do trình duyệt sinh, biên nhận trả đúng mã đã gửi.
    Promise.resolve({ data: ['building_services','contract_customers','contract_services','material_purchase_items'].includes(table) && writtenPayload ? (Array.isArray(writtenPayload)?writtenPayload:[writtenPayload]).map((row,index)=>({id:"link-"+index,...row as object})) : io.rows[table] ?? [], error: null, count: (io.rows[table] ?? []).length })
      .then(res, rej);
  return b;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => { io.goiBang(table); return builder(table); },
    // Tham số VIẾT RÕ thay vì `...args`: check-rpc-name-literal quét src/ tìm
    // lời gọi `rpc(` có tên đi qua biến, và `io.goiRpc(...args)` đọc ra đúng hình
    // dạng nó canh. Đây chỉ là mock chuyển tiếp nên viết rõ không mất gì.
    rpc: (ten: string, thamSo?: unknown) => io.goiRpc(ten, thamSo),
    storage: {
      from: () => ({
        upload: async () => ({ data: { path: "p" }, error: null }),
        getPublicUrl: () => ({ data: { publicUrl: "https://cdn.invalid/x" } }),
      }),
    },
  },
}));
vi.mock("@tanstack/react-query", () => ({
  useMutation: (o: { mutationFn: (...a: unknown[]) => unknown }) => ({
    ...o, mutateAsync: o.mutationFn, mutate: o.mutationFn, isPending: false,
  }),
  useQueryClient: () => ({
    invalidateQueries: vi.fn(), setQueryData: vi.fn(), getQueryData: vi.fn(),
    removeQueries: vi.fn(), cancelQueries: vi.fn(), getQueriesData: vi.fn(() => []),
  }),
  useQuery: () => ({ data: undefined, isLoading: false }),
  keepPreviousData: (x: unknown) => x,
}));
vi.mock("@/contexts/OrganizationContext", () => ({
  useOrganization: () => ({ selectedOrganizationId: io.org }),
}));
vi.mock("@/lib/authSession", () => ({
  getSessionUser: async () => ({ id: "user-1", email: "u@example.invalid", user_metadata: { full_name: "Tester" } }),
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), message: vi.fn() }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }), toast: vi.fn() }));
vi.mock("@/hooks/useRealtimeDataSync", () => ({ markLocalWrite: vi.fn() }));
vi.mock("@/lib/invoiceUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/invoiceUtils")>()),
  generateInvoiceNumber: async () => "HD-TEST",
}));
vi.mock("@/hooks/income-expenses/accountingClass", () => ({
  loadIncomeExpenseAccountingClassResolver: async () => () => "PNL",
}));

import { useBulkCreateContracts, useSyncContractCustomers, useSyncContractServices } from "../useContracts";
import { useCreateCustomer, useUpdateCustomer } from "../useCustomers";
import { useCreateDeposit } from "../useDeposits";
import { useCreateDocumentTemplate } from "../useDocumentTemplates";
import { useCreateFloor } from "../useFloors";
import {
  useBulkCreateMeterReadings as useBulkCreateMeterReadingsLegacy,
  useCreateInvoice,
  useRecordMeterReading,
  useUpdateInvoice,
} from "../useInvoices";
import { useCreateJob } from "../useJobs";
import { useBulkCreateMeterReadings } from "../useMeterReadings";
import { useCreateMeter } from "../useMeters";
import { useCreateMaterial } from "../useMaterials";
import { useCreateMaterialPurchase, useUpdateMaterialPurchase } from "../useMaterialPurchases";
import { useUpsertJobMaterialUsage } from "../useMaterialUsages";
import { useUpsertBuildingServices } from "../useBuildingServices";
import { useCreateHotline } from "../useHotlines";
import { useCreateJobGroup } from "../useJobGroups";
import { useCreatePayment } from "../usePayments";
import { useCreateRoom } from "../useRooms";
import { useCreateService, useUpdateService, useUpdateServiceQuota } from "../useServices";
import { useCreateVehicle } from "../useVehicles";
import { useCreateIncomeExpenseBatch } from "../income-expenses/batch";
import { useSubmitExcelInvoices } from "../invoices/useExcelInvoiceData";

type Mut = { mutationFn: (input: never) => Promise<unknown> };
const run = (hook: () => unknown, input: unknown) =>
  (hook() as Mut).mutationFn(input as never);

const ORG = io.ORG;
const insertsOf = (table: string) => io.inserts.filter((i) => i.table === table);
/** Mọi dòng của một lần insert (object đơn hay mảng) phải mang org đang chọn. */
const expectOrg = (table: string) => {
  const found = insertsOf(table);
  expect(found.length, `không có insert nào vào ${table}`).toBeGreaterThan(0);
  for (const { payload } of found) {
    const rows = Array.isArray(payload) ? payload : [payload];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row).toEqual(expect.objectContaining({ organization_id: ORG }));
  }
};

beforeEach(() => {
  const storageValues=new Map<string,string>();
  vi.stubGlobal("localStorage",{getItem:(key:string)=>storageValues.get(key)??null,setItem:(key:string,value:string)=>{storageValues.set(key,value)},removeItem:(key:string)=>{storageValues.delete(key)}});
  vi.clearAllMocks();
  io.org = ORG;
  localStorage.setItem('ihomecrm.selectedOrganizationId',ORG);
  io.inserts = [];
  io.rows = {};
  io.single = {};
  io.goiRpc.mockResolvedValue({ data: { id: "rpc-id" }, error: null });
});

describe("useContracts", () => {
  it("useSyncContractCustomers gửi tổ chức, bản đối chiếu và danh sách mới qua RPC nguyên tử", async () => {
    const expectedCustomers = [{ customer_id: "k1", is_representative: true, notes: null }];
    const customers = [...expectedCustomers, { customer_id: "k2", is_representative: false, notes: null }];
    io.goiRpc.mockResolvedValueOnce({ data: customers, error: null });
    await run(useSyncContractCustomers, { contractId: "c1", expectedCustomers, customers });
    expect(io.goiRpc).toHaveBeenCalledTimes(1);
    expect(io.goiRpc).toHaveBeenCalledWith("reconcile_contract_customers_v1", {
      p_organization_id: ORG,
      p_contract_id: "c1",
      p_expected: expectedCustomers,
      p_customers: customers,
    });
    expect(io.goiBang).not.toHaveBeenCalled();
    expect(io.inserts).toEqual([]);
  });

  // Đợt 10b: trước đợt 10b ca này tên «useSyncContractServices gửi organization_id cho từng dòng contract_services» (chèn
  // thẳng bảng, bọc withOrgAll). Nay dịch vụ của hợp đồng đi MỘT hàm máy chủ thay nguyên tử: hàm không nhận organization_id,
  // trigger autofill_org_strict suy công ty từ hợp đồng cha. Không còn lệnh ghi thẳng bảng nào để quên công ty.
  it("useSyncContractServices gọi replace_contract_services_v1: KHÔNG gửi organization_id, công ty do hợp đồng cha quyết định", async () => {
    // mockImplementation (không «Once»): lời gọi không dùng tới thì không rò sang ca sau (clearAllMocks không xoá hàng đợi «Once»).
    io.goiRpc.mockImplementation(async () => ({ data: [{ id: "cs-1", contract_id: "c1", service_id: "s1", unit_price: 3500, initial_reading: null }], error: null }));
    await run(useSyncContractServices, { contractId: "c1", organizationId: "khac-cong-ty", services: [{ service_id: "s1", unit_price: 3500 }] });
    expect(io.goiRpc).toHaveBeenCalledTimes(1);
    expect(io.goiRpc).toHaveBeenCalledWith("replace_contract_services_v1", {
      p_contract_id: "c1",
      p_services: [{ service_id: "s1", unit_price: 3500, initial_reading: null }],
    });
    expect(JSON.stringify(io.goiRpc.mock.calls)).not.toContain("organization_id");
    expect(JSON.stringify(io.goiRpc.mock.calls)).not.toContain("khac-cong-ty");
    expect(io.goiBang).not.toHaveBeenCalled();
    expect(io.inserts).toEqual([]);
  });

  it("useBulkCreateContracts gửi organization_id cho tenants, contracts, contract_tenants", async () => {
    io.rows.rooms = [{ id: "r1", name: "P101", code: "P101" }];
    io.rows.tenants = [];
    const result = (await run(useBulkCreateContracts, {
      building_id: "b1",
      contracts: [{
        room_name: "P101", tenant_name: "Khách A", tenant_phone: "0900000001",
        signed_date: "2026-09-01", start_date: "2026-09-01", end_date: "2027-08-31", rent_price: 3000000,
      }],
    })) as { success: number; failed: number; errors: unknown[] };
    expect(result.errors).toEqual([]);
    expect(result.success).toBe(1);
    expectOrg("tenants");
    expectOrg("contracts");
    expectOrg("contract_tenants");
  });
});

describe("useCustomers", () => {
  const form = {
    full_name: "Khách A", phone: "0900000001",
    vehicles: [{ vehicle_type: "MOTORBIKE", vehicle_name: "Wave", license_plate: "59A1-00001" }],
  };

  it("useCreateCustomer gửi organization_id cho customers và vehicles kèm theo", async () => {
    await run(useCreateCustomer, form);
    expectOrg("customers");
    expectOrg("vehicles");
    expect(insertsOf("vehicles")[0]?.payload).toEqual([
      expect.objectContaining({ customer_id: "customers-id", organization_id: ORG }),
    ]);
  });

  it("useUpdateCustomer gửi organization_id cho xe thêm mới qua syncCustomerVehicles", async () => {
    io.rows.vehicles = [];
    io.single.customers = {id:"k1"};
    await run(useUpdateCustomer, { id: "k1", data: form });
    expectOrg("vehicles");
  });

  it("chưa chọn công ty ⇒ ném 'Chưa chọn công ty' và KHÔNG insert gì", async () => {
    io.org = null;
    await expect(run(useCreateCustomer, form)).rejects.toThrow("Chưa chọn công ty");
    expect(io.inserts).toEqual([]);
  });

  it("chưa chọn công ty ⇒ không gọi RPC hay ghi bảng thành viên", async () => {
    io.org = null;
    await expect(
      run(useSyncContractCustomers, { contractId: "c1", expectedCustomers: [], customers: [{ customer_id: "k1", is_representative: true }] }),
    ).rejects.toBeInstanceOf(TypeError);
    expect(io.goiRpc).not.toHaveBeenCalled();
    expect(io.goiBang).not.toHaveBeenCalled();
    expect(io.inserts).toEqual([]);
  });
});

describe("hook tạo một dòng", () => {
  it("useCreateDeposit → deposits", async () => {
    await run(useCreateDeposit, { room_id: "r1", tenant_id: "t1", amount: 1000000, deposit_date: "2026-09-01" });
    expectOrg("deposits");
  });

  it("useCreateDocumentTemplate → document_templates", async () => {
    io.rows.document_templates = [];
    await run(useCreateDocumentTemplate, {
      name: "Mẫu HĐ", category: "CONTRACT", is_default: false,
      file: new File(["x"], "mau.docx", { type: "application/octet-stream" }),
    });
    expectOrg("document_templates");
  });

  it("useCreateFloor → floors", async () => {
    await run(useCreateFloor, { building_id: "b1", name: "Tầng 1", floor_number: 1 });
    expectOrg("floors");
  });

  it("useCreateJob → jobs (kể cả khi building_id null — không có cha để suy)", async () => {
    await run(useCreateJob, { title: "Sửa vòi nước", building_id: null });
    expectOrg("jobs");
  });

  it("useCreateMeter → meters", async () => {
    io.rows.services = [{ id: "svc-dien" }];
    await run(useCreateMeter, { room_id: "r1", meter_type: "ELECTRICITY", code: "CT-001" });
    expectOrg("meters");
    expect(insertsOf("meters")[0]?.payload).toEqual(expect.objectContaining({ service_id: "svc-dien" }));
  });

  it("useBulkCreateMeterReadings (useMeterReadings) → record_meter_readings_v2, không INSERT thẳng (tổ chức suy từ toà ở database)", async () => {
    const [b1, m1, m2, r1, r2] = ["b", "1", "2", "3", "4"].map(c => `${c.repeat(8)}-${c.repeat(4)}-4${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`);
    io.goiRpc.mockResolvedValueOnce({ data: { buildingId: b1, readingDate: "2026-09-01", settlementMonth: "2026-09", count: 2, replaced: [],
      created: [{ n: 1, id: r1, meterId: m1, previous: 100, value: 120, consumption: 20 }, { n: 2, id: r2, meterId: m2, previous: 50, value: 80, consumption: 30 }] }, error: null });
    await run(useBulkCreateMeterReadings, [
      { building_id: b1, meter_id: m1, reading_date: "2026-09-01", current_reading: 120 },
      { building_id: b1, meter_id: m2, reading_date: "2026-09-01", current_reading: 80 },
    ]);
    expect(insertsOf("meter_readings")).toHaveLength(0);
    expect(io.goiRpc).toHaveBeenCalledWith("record_meter_readings_v2", expect.objectContaining({ p_building_id: b1, p_reading_date: "2026-09-01",
      p_rows: [{ meterId: m1, value: 120 }, { meterId: m2, value: 80 }], p_replace: false }));
  });

  it.each([undefined, null, "", "  "])("useCreatePayment thiếu hoá đơn (%s) thì không ghi", async invoice_id => {
    await expect(run(useCreatePayment, { invoice_id, amount: 500000, payment_date: "2026-09-01", payment_method: "TM" }))
      .rejects.toThrow("Hãy chọn hoá đơn rồi bấm Thu tiền");
    expect(io.goiBang).not.toHaveBeenCalled();
    expect(io.goiRpc).not.toHaveBeenCalled();
    expect(io.inserts).toEqual([]);
  });

  it("useCreatePayment có hoá đơn chỉ gọi hàm thu một lần, kể cả khi bị từ chối", async () => {
    const error = { code: "42501", message: "Không thể thu" };
    io.goiRpc.mockResolvedValueOnce({ data: null, error });
    await expect(run(useCreatePayment, {
      invoice_id: "hd1", amount: 500000, payment_date: "2026-09-01", payment_method: "TM",
      account_id: "so1", account_is_virtual: false, invoice_total_amount: 500000,
      expected_paid_amount: 0, deposit_due: 0, has_contract: true, idempotency_key: "thu-hoa-don-01",
    })).rejects.toBe(error);
    expect(io.goiRpc).toHaveBeenCalledTimes(1);
    expect(io.goiRpc).toHaveBeenCalledWith("record_invoice_collection_v5", expect.objectContaining({
      p_invoice_id: "hd1", p_idempotency_key: "thu-hoa-don-01",
    }));
    expect(io.inserts).toEqual([]);
  });

  it("useCreateRoom → rooms", async () => {
    await run(useCreateRoom, { building_id: "b1", name: "P101", code: "P101" });
    expectOrg("rooms");
  });

  it("useCreateService → services và building_services", async () => {
    await run(useCreateService, { name: "Điện", code: "DIEN", building_ids: ["b1", "b2"] });
    expectOrg("services");
    expectOrg("building_services");
    expect((insertsOf("building_services")[0]?.payload as unknown[]).length).toBe(2);
  });

  it("useUpdateService → building_services cho toà mới gán", async () => {
    io.rows.building_services = [];
    io.single.services={id:"s1"};
    await run(useUpdateService, { id: "s1", updates: { name: "Điện" }, building_ids: ["b9"] });
    expectOrg("building_services");
  });

  it("useCreateVehicle → vehicles", async () => {
    await run(useCreateVehicle, { vehicle_type: "MOTORBIKE", license_plate: "59A1-00002" });
    expectOrg("vehicles");
  });
});

// Đợt 10b: bốn nơi «xoá rồi chèn lại» dòng con (dịch vụ mặc định của toà, bậc định mức, dòng phiếu nhập khi sửa, vật tư của
// công việc) không còn chèn thẳng bảng con nên không còn gì để bọc withOrg: mỗi nơi là MỘT lời gọi hàm máy chủ không nhận
// organization_id; trigger autofill_org_strict suy công ty từ dòng cha (toà, định mức, phiếu nhập, phiếu xuất).
describe("đợt 10b — thay nguyên tử dòng con: hàm không nhận organization_id, cha quyết định công ty", () => {
  it.each([
    ["useUpsertBuildingServices", useUpsertBuildingServices, { buildingId: "b1", services: [{ service_id: "s1", is_active: true, unit_price_override: null }] },
      "replace_building_services_v1", [{ id: "bs-1", building_id: "b1", service_id: "s1", is_active: true, unit_price_override: null }]],
    ["useUpdateServiceQuota", useUpdateServiceQuota, { id: "q1", name: "Điện", tiers: [{ tier_number: 1, from_value: 0, to_value: null, unit_price: 100 }] },
      "replace_service_quota_v1", { quota: { id: "q1", name: "Điện", description: null, organization_id: "org-cha" }, tiers: [{ id: "t1", quota_id: "q1", tier_number: 1, from_value: 0, to_value: null, unit_price: 100 }] }],
    ["useUpdateMaterialPurchase", useUpdateMaterialPurchase, { id: "p1", input: { purchase_date: "2026-10-11", supplier_id: null, notes: null, items: [{ material_id: "m1", quantity: 2, unit_price: 100 }] } },
      "replace_material_purchase_v1", { purchase: { id: "p1", organization_id: "org-cha", code: "PN-1", purchase_date: "2026-10-11", supplier_id: null, notes: null, total: 200 }, items: [{ id: "l1", purchase_id: "p1", material_id: "m1", quantity: 2, unit_price: 100 }] }],
    ["useUpsertJobMaterialUsage", useUpsertJobMaterialUsage, { job_id: "j1", usage_date: "2026-10-11", notes: null, items: [{ material_id: "m1", quantity: 2, unit_cost_at_usage: 100 }] },
      "save_job_material_usage_v1", { usage_id: "u1", usage: { id: "u1", job_id: "j1", code: "PX-1", usage_date: "2026-10-11", notes: null, organization_id: "org-cha" }, removed: false, items: [{ id: "l1", usage_id: "u1", material_id: "m1", quantity: 2, unit_cost_at_usage: 100 }] }],
  ])("%s: MỘT lời gọi hàm, không gửi organization_id, không chèn thẳng bảng con", async (_name, hook, input, rpcName, receipt) => {
    io.goiRpc.mockImplementation(async () => ({ data: receipt, error: null }));
    await run(hook, input);
    expect(io.goiRpc).toHaveBeenCalledTimes(1);
    expect(io.goiRpc.mock.calls[0][0]).toBe(rpcName);
    expect(JSON.stringify(io.goiRpc.mock.calls[0][1])).not.toContain("organization_id");
    expect(io.inserts).toEqual([]);
  });
});

describe("migration chặn NULL org 11/10/2026 — hook ghi thẳng", () => {
  it("useCreateMaterial → materials", async () => {
    await run(useCreateMaterial, { name: "Ống nước", unit: "cái", reorder_level: 2 });
    expectOrg("materials");
  });

  it("useCreateHotline → hotlines", async () => {
    await run(useCreateHotline, { name: "Hotline A", phone: "0900000009" });
    expectOrg("hotlines");
  });

  it("useCreateJobGroup → job_groups", async () => {
    io.single.job_groups = { id: "jg-1", name: "Điện nước", user_id: "user-1", organization_id: ORG };
    await run(useCreateJobGroup, "Điện nước");
    expectOrg("job_groups");
  });

  it("useCreateMaterialPurchase: dòng phiếu nhập mang org của HEADER vừa ghi, không phải công ty đang chọn", async () => {
    const HEADER_ORG = "dddd0000-0000-4000-8000-000000000002";
    io.single.material_purchases = { id: "mp-1", organization_id: HEADER_ORG };
    io.rows.material_purchase_items = [{ id: "line-1" }];
    await run(useCreateMaterialPurchase, {
      purchase_date: "2026-10-11", supplier_id: null, notes: null,
      items: [{ material_id: "m1", quantity: 2, unit_price: 100 }],
    });
    expect(insertsOf("material_purchases")[0]?.payload).toEqual(expect.objectContaining({ organization_id: ORG }));
    expect(insertsOf("material_purchase_items")[0]?.payload).toEqual([
      expect.objectContaining({ purchase_id: "mp-1", organization_id: HEADER_ORG }),
    ]);
  });

  it("chưa chọn công ty ⇒ ném 'Chưa chọn công ty' và KHÔNG insert gì", async () => {
    io.org = null;
    await expect(run(useCreateHotline, { name: "Hotline A", phone: "0900000009" })).rejects.toThrow("Chưa chọn công ty");
    await expect(run(useCreateMaterial, { name: "Ống nước", unit: "cái", reorder_level: 2 })).rejects.toThrow("Chưa chọn công ty");
    await expect(run(useCreateJobGroup, "Điện nước")).rejects.toThrow("Chưa chọn công ty");
    expect(io.inserts).toEqual([]);
  });
});

describe("useInvoices", () => {
  const form = {
    contract_id: "c1", building_id: "b1", room_id: "r1",
    billing_month: "2026-09", issue_date: "2026-09-01", due_date: "2026-09-05",
    discount_amount: 0, prepaid_amount: 0, previous_debt: 0,
    items: [
      { type: "RENT", accounting_class: "REVENUE", description: "Tiền phòng", unit_price: 3000000, quantity: 1, coefficient: 1, sort_order: 0 },
    ],
  };

  it("useCreateInvoice (đường legacy khi RPC chưa có) → invoices và invoice_items", async () => {
    io.goiRpc.mockResolvedValue({ data: null, error: { code: "PGRST202" } });
    io.single.invoices = { id: "inv-1", status: "DRAFT", paid_amount: 0 };
    await run(useCreateInvoice, form);
    expectOrg("invoices");
    expectOrg("invoice_items");
  });

  it("useUpdateInvoice (đường legacy) → invoice_items thay mới", async () => {
    io.goiRpc.mockResolvedValue({ data: null, error: { code: "PGRST202" } });
    io.single.invoices = { id: "inv-1", status: "DRAFT", paid_amount: 0 };
    await run(useUpdateInvoice, { id: "inv-1", formData: form });
    expectOrg("invoice_items");
  });

  it("useRecordMeterReading → meter_readings", async () => {
    await run(useRecordMeterReading, {
      contract_id: "c1", service_id: "s1", meter_type: "ELECTRIC", reading_date: "2026-09-01",
      current_reading: 120, previous_reading: 100,
    });
    expectOrg("meter_readings");
  });

  it("useBulkCreateMeterReadings (useInvoices) → meter_readings từng dòng", async () => {
    await run(useBulkCreateMeterReadingsLegacy, [{
      contract_id: "c1", service_id: "s1", meter_type: "ELECTRIC", reading_date: "2026-09-01",
      current_reading: 120, previous_reading: 100,
    }]);
    expectOrg("meter_readings");
  });
});

describe("income-expenses/batch", () => {
  it("useCreateIncomeExpenseBatch → income_expense_batches và income_expense_batch_items", async () => {
    io.goiRpc.mockResolvedValue({ data: { id: "phieu-con-1" }, error: null });
    await run(useCreateIncomeExpenseBatch, {
      type: "EXPENSE", shared_name: "Bảo trì tháng 9", account_id: "acc-1", voucher_date: "2026-09-01",
      attachments: [], business_result_accounting: null,
      items: [{ income_expense_type_id: "t1", building_id: "b1", quantity: 1, unit_price: 500000 }],
    });
    expectOrg("income_expense_batches");
    expectOrg("income_expense_batch_items");
    expect(insertsOf("income_expense_batch_items")[0]?.payload).toEqual([
      expect.objectContaining({ income_expense_id: "phieu-con-1", organization_id: ORG }),
    ]);
  });
});

describe("invoices/useExcelInvoiceData", () => {
  it("useSubmitExcelInvoices chốt chỉ số điện với organization_id", async () => {
    const { submit } = useSubmitExcelInvoices() as unknown as {
      submit: (rows: unknown[], ctx: unknown) => Promise<{ ok: number; fail: number; readingFails: string[] }>;
    };
    const row = {
      contract_id: "c1", room_id: "r1", room_name: "P101", rent_price: 3000000, occupants: 1,
      meter_id: "m1", prev_reading: 100, prev_reading_overridden: false, current_reading: 120,
      electric_amount: 70000, electric_overridden: false, water_amount: 0, water_overridden: false,
      pdv_amount: 0, pdv_overridden: false, elec_rate: 3500, elec_service_id: "svc-dien",
      water_rate: 0, water_service_id: null, water_applicable: false, pdv_rate: 0, pdv_service_id: null,
      pdv_applicable: false, services_raw: [], discount: 0, discount_notes: "", applied_credit: 0,
      credit_balance: 0, previous_debt: 0, previous_debt_sources: [], previous_debt_overridden: false,
      period_start_date: null, period_end_date: null, selected: true,
    };
    const ctx = {
      buildingId: "b1", billingMonth: "2026-09", issueDate: "2026-09-01", dueDate: "2026-09-05",
      periodStart: new Date("2026-09-01"), fromDate: "2026-09-01", toDate: "2026-09-30",
    };
    const result = await submit([row], ctx);
    expect(result.readingFails).toEqual([]);
    expect(result.ok).toBe(1);
    expectOrg("meter_readings");
  });
});
