// Characterization test cho excelInvoiceRows (Phase 9C) — CHỐT hành vi logic
// inline cũ của ExcelInvoiceDialog TRƯỚC khi UI chuyển sang dùng lib. Mọi giá
// trị kỳ vọng ở đây trace tay từ code cũ (commit trước 9C) — nếu test này đỏ
// sau refactor nghĩa là behavior ĐÃ ĐỔI, phải soi lại.
import { describe, expect, it } from "vitest";
import {
  resolveBuildingDefaults,
  dedupeContractsByRoom,
  buildLastReadingByMeter,
  buildCreditByContract,
  buildPreviousDebtByContract,
  buildInvoiceCountByContract,
  buildExcelRows,
  reresolveRowPricing,
  computeExcelRowTotal,
  buildInvoiceItems,
  buildInvoiceFormData,
  excelExtraChargeError,
  requoteExcelRowSupport,
  type ExcelRowData,
  type RawContract,
  type SubmitContext,
} from "@/lib/excelInvoiceRows";
import { PREVIOUS_DEBT_ROUND_THRESHOLD } from "@/lib/invoiceHelpers";
import { FinancialWorkflowError } from "@/lib/financialWorkflowError";
import { invoiceFailureMessage } from "@/lib/invoiceFeedback";

const DEFAULTS = {
  elec: 3500, water: 100000, pdv: 150000,
  elecServiceId: "svc-e", waterServiceId: "svc-w", pdvServiceId: "svc-p",
};

const baseRow = (over: Partial<ExcelRowData> = {}): ExcelRowData => ({
  contract_id: "c1", room_id: "r1", room_name: "101",
  rent_price: 3000000, occupants: 2,
  meter_id: "m1", prev_reading: 100, prev_reading_overridden: false,
  current_reading: 150,
  electric_amount: 175000, electric_overridden: false,
  water_amount: 200000, water_overridden: false,
  pdv_amount: 150000, pdv_overridden: false,
  elec_rate: 3500, elec_service_id: "svc-e",
  water_rate: 100000, water_service_id: "svc-w", water_applicable: true,
  pdv_rate: 150000, pdv_service_id: "svc-p", pdv_applicable: true,
  services_raw: [],
  discount: 0, discount_notes: "", applied_credit: 0, credit_balance: 0,
  previous_debt: 0, previous_debt_sources: [], previous_debt_overridden: false,
  extra_amount: 0, extra_note: "",
  period_start_date: null, period_end_date: null, selected: true,
  ...over,
});

const CTX: SubmitContext = {
  buildingId: "b1", billingMonth: "2026-07",
  issueDate: "2026-07-10", dueDate: "2026-08-10",
  periodStart: new Date(2026, 6, 1),
  fromDate: "2026-07-01", toDate: "2026-07-31",
};

describe("resolveBuildingDefaults", () => {
  it("giữ giá 0, chỉ dùng giá chung khi bỏ trống và bỏ qua dịch vụ tắt", () => {
    const defaults = resolveBuildingDefaults([
      { is_active: true, service_id:"e", unit_price_override:0, service:{name:"Điện",unit_price:3500} },
      { is_active: true, service_id:"w", unit_price_override:null, service:{name:"Nước",unit_price:0} },
      { is_active: true, service_id:"p", unit_price_override:null, service:{name:"Phí dịch vụ",unit_price:80000} },
      { is_active: false, service_id:"inactive", unit_price_override:5000, service:{name:"Điện"} },
    ]);
    expect(defaults).toMatchObject({elec:0,water:0,pdv:80000,elecServiceId:"e"});
  });
  it("chỉ lấy dịch vụ is_active; ưu tiên unit_price_override; nhận diện điện/nước/PDV theo tên", () => {
    const d = resolveBuildingDefaults([
      { is_active: true, service_id: "e1", unit_price_override: 3800, service: { name: "Điện 3k8", unit_price: 3500 } },
      { is_active: false, service_id: "e2", unit_price_override: null, service: { name: "Điện cũ", unit_price: 9999 } },
      { is_active: true, service_id: "w1", unit_price_override: null, service: { name: "Nước", unit_price: 120000 } },
      { is_active: true, service_id: "p1", unit_price_override: null, service: { name: "Phí dịch vụ", unit_price: 180000 } },
    ]);
    expect(d).toEqual({
      elec: 3800, elecServiceId: "e1",
      water: 120000, waterServiceId: "w1",
      pdv: 180000, pdvServiceId: "p1",
      multipleServiceFees: false,
    });
  });
  it("không có dịch vụ nào → điện và nước giữ mặc định, phí dịch vụ là 0", () => {
    expect(resolveBuildingDefaults([])).toEqual({
      elec: 3500, water: 100000, pdv: 0,
      elecServiceId: null, waterServiceId: null, pdvServiceId: null,
      multipleServiceFees: false,
    });
  });
  it('lấy giá PDV đang bật, tôn trọng giá riêng 0 và bỏ qua phí gửi xe', () => {
    const pdv = { is_active: true, service_id: 'pdv', service: { name: 'PDV', fee_type: 'TIEN_PHI_DICH_VU', unit_price: 200_000 } };
    const parking = { is_active: true, service_id: 'parking', service: { name: 'Phí gửi xe', fee_type: 'TIEN_PHI_KHAC', unit_price: 100_000 } };
    const electric = { is_active: true, service_id: 'electric', service: { name: 'Điện 3k9', unit_price: 3900 } };
    expect(resolveBuildingDefaults([pdv, parking, electric])).toMatchObject({ pdv: 200_000, pdvServiceId: 'pdv', elec: 3900, multipleServiceFees: false });
    expect(resolveBuildingDefaults([{ ...pdv, unit_price_override: 180_000 }]).pdv).toBe(180_000);
    expect(resolveBuildingDefaults([{ ...pdv, unit_price_override: 0 }])).toMatchObject({ pdv: 0, pdvServiceId: 'pdv' });
    expect(resolveBuildingDefaults([{ ...pdv, is_active: false }, parking])).toMatchObject({ pdv: 0, pdvServiceId: null });
  });
  it('khi có nhiều phí dịch vụ, chọn theo tên rồi theo id và giữ cờ cảnh báo', () => {
    const fee = (id: string, name: string, price: number) => ({
      id, service_id: id, is_active: true,
      service: { name, fee_type: 'TIEN_PHI_DICH_VU', unit_price: price },
    });
    const rows = [fee('z', 'PDV Z', 210_000), fee('b', 'PDV A', 220_000), fee('a', 'PDV A', 230_000)];
    expect(resolveBuildingDefaults(rows)).toMatchObject({ pdv: 230_000, pdvServiceId: 'a', multipleServiceFees: true });
    expect(resolveBuildingDefaults([...rows].reverse())).toEqual(resolveBuildingDefaults(rows));
  });
});

describe("dedupeContractsByRoom — phòng 2 HĐ ACTIVE giữ HĐ mới nhất", () => {
  const mk = (id: string, room: string, start: string, created: string) => ({
    id, rent_price: 1, room_id: room, start_date: start, created_at: created,
    room: { id: room, name: `P${room}`, building_id: "b1" },
  });
  it("start_date khác → lấy start mới hơn; báo tên phòng trùng", () => {
    const { contracts, dupRoomNames } = dedupeContractsByRoom([
      mk("old", "r1", "2025-01-01", "2025-01-01"),
      mk("new", "r1", "2026-01-01", "2025-06-01"),
      mk("only", "r2", "2025-01-01", "2025-01-01"),
    ]);
    expect(contracts.map((c) => c.id).sort()).toEqual(["new", "only"]);
    expect(dupRoomNames).toEqual(["Pr1"]);
  });
  it("start_date bằng nhau → tie-break created_at mới hơn", () => {
    const { contracts } = dedupeContractsByRoom([
      mk("a", "r1", "2026-01-01", "2026-01-01"),
      mk("b", "r1", "2026-01-01", "2026-03-01"),
    ]);
    expect(contracts[0].id).toBe("b");
  });
});

describe("buildLastReadingByMeter — lấy số mới nhất theo ngày ghi thật", () => {
  it("chốt trả phòng mới hơn số lập trước kỳ, giữ đồng hồ tách biệt", () => {
    const m = buildLastReadingByMeter([
      { id: 'a', meter_id: "m1", current_reading: 500, reading_date: '2026-11-30', created_at: '2026-11-01T02:00:00Z' },
      { id: 'b', meter_id: "m1", current_reading: 580, reading_date: '2026-11-25', created_at: '2026-11-25T02:00:00Z' },
      { id: 'c', meter_id: "m2", current_reading: null, reading_date: '2026-11-25', created_at: '2026-11-25T02:00:00Z' },
    ]);
    expect(m.get("m1")).toBe(580);
    expect(m.get("m2")).toBe(0);
    expect(m.has('m3')).toBe(false);
  });
});

describe("buildCreditByContract", () => {
  it("bỏ credit có source invoice đã xoá; cộng dồn phần còn lại", () => {
    const m = buildCreditByContract([
      { contract_id: "c1", amount: 50000, source_invoice: { deleted_at: null } },
      { contract_id: "c1", amount: 20000, source_invoice: { deleted_at: "2026-01-01" } },
      { contract_id: "c1", amount: 30000 },
    ]);
    expect(m.get("c1")).toBe(80000);
  });
});

describe("buildPreviousDebtByContract — nợ cũ + carry-over", () => {
  const inv = (id: string, contract: string, total: number, paid: number, srcs: unknown[] = []) => ({
    id, contract_id: contract, total_amount: total, paid_amount: paid,
    billing_month: "2026-06",
    previous_debt_sources: srcs as never,
    room: { id: "r", name: "101" }, building: { id: "b", name: "B" },
  });
  it("chỉ bỏ nguyên tờ còn cọc, vẫn cho chép tờ thường", () => {
    const m = buildPreviousDebtByContract([
      { ...inv("coc", "c1", 3_000_000, 1_250_000),
        invoice_items: [{ id: "a", type: "OTHER", description: "Cọc", accounting_class: "DEPOSIT", amount: 2_400_000 }] },
      inv("thuong", "c1", 350_000, 0),
    ]);
    expect(m.get("c1")).toMatchObject({ total: 350_000, sources: [{ type: "invoice", id: "thuong", amount: 350_000 }] });
  });

  it("HĐ đã bị HĐ khác carry-over thì KHÔNG tính nữa", () => {
    const m = buildPreviousDebtByContract([
      inv("i1", "c1", 500000, 0),
      // i2 carry i1 → i1 bị loại, chỉ còn i2
      inv("i2", "c1", 800000, 100000, [{ type: "invoice", id: "i1", amount: 500000 }]),
    ]);
    expect(m.get("c1")!.total).toBe(700000);
    expect(m.get("c1")!.sources.map((s) => s.id)).toEqual(["i2"]);
  });
  it("phần còn lại dưới ngưỡng làm tròn thì bỏ", () => {
    const m = buildPreviousDebtByContract([
      inv("i1", "c1", 100000, 100000 - (PREVIOUS_DEBT_ROUND_THRESHOLD - 1)),
    ]);
    expect(m.get("c1")).toBeUndefined();
  });

  // Án lệ 203/65NTG (31/07/2026): HĐ tháng 7 có nợ cũ NHẬP TAY (sources rỗng)
  // → mất link carry-over → prefill tháng 8 cộng đúp cả nợ tháng 6 lẫn tháng 7
  // (1.234.000 thay vì 733.500). Fallback dedup: HĐ có previous_debt > 0 mà
  // sources rỗng thì coi mọi HĐ cũ hơn cùng contract đã được nó gánh.
  it("nợ cũ NHẬP TAY (sources rỗng) vẫn dedup được HĐ cũ hơn — không cộng đúp", () => {
    const withMonth = (
      id: string, month: string, total: number, paid: number,
      prevDebt: number, srcs: unknown[] = [],
    ) => ({
      ...inv(id, "c1", total, paid, srcs),
      billing_month: month,
      previous_debt: prevDebt,
    });
    const m = buildPreviousDebtByContract([
      // Tháng 6: còn nợ 500.500
      withMonth("i6", "2026-06", 4534500, 4034000, 0),
      // Tháng 7: nợ cũ 500.000 nhập tay (sources rỗng) → đã gánh tháng 6
      withMonth("i7", "2026-07", 4733500, 4000000, 500000),
    ]);
    expect(m.get("c1")!.total).toBe(733500);
    expect(m.get("c1")!.sources.map((s) => s.id)).toEqual(["i7"]);
  });

  it("HĐ cũ hơn KHÔNG bị dedup oan khi HĐ sau không có nợ cũ", () => {
    const withMonth = (id: string, month: string, total: number, paid: number) => ({
      ...inv(id, "c1", total, paid, []),
      billing_month: month,
      previous_debt: 0,
    });
    const m = buildPreviousDebtByContract([
      withMonth("i6", "2026-06", 500000, 0),
      withMonth("i7", "2026-07", 300000, 0),
    ]);
    expect(m.get("c1")!.total).toBe(800000);
    expect(m.get("c1")!.sources.map((s) => s.id).sort()).toEqual(["i6", "i7"]);
  });

  it("fallback dedup KHÔNG rò sang contract khác", () => {
    const row = (
      id: string, contract: string, month: string, total: number, prevDebt: number,
    ) => ({
      ...inv(id, contract, total, 0, []),
      billing_month: month,
      previous_debt: prevDebt,
    });
    const m = buildPreviousDebtByContract([
      row("a6", "c1", "2026-06", 500000, 0),
      row("a7", "c1", "2026-07", 700000, 500000), // gánh a6
      row("b6", "c2", "2026-06", 400000, 0), // contract khác — phải giữ nguyên
    ]);
    expect(m.get("c1")!.sources.map((s) => s.id)).toEqual(["a7"]);
    expect(m.get("c2")!.total).toBe(400000);
  });
});

describe("buildExcelRows — ghép contract-room-meter + promo/credit/nợ", () => {
  const contract: RawContract = {
    id: "c1", rent_price: 3000000, room_id: "r1",
    discounts: { months: 2, amount_per_month: 200000 },
    room: { id: "r1", name: "101", building_id: "b1" },
    contract_customers: [{ id: "cc1" }, { id: "cc2" }],
    contract_services: [],
  };
  const build = (used: number, credit = 0, billingMonth?: string, expectedMoveOutDate?: string | null) =>
    buildExcelRows({
      contracts: [{ ...contract, expected_move_out_date: expectedMoveOutDate }],
      billingMonth,
      meterByRoom: new Map([["r1", "m1"]]),
      lastReading: new Map([["m1", 500]]),
      creditByContract: new Map(credit ? [["c1", credit]] : []),
      invoiceCountByContract: new Map(used ? [["c1", used]] : []),
      previousDebtByContract: new Map(),
      defaults: DEFAULTS,
    })[0];

  it("slot khuyến mãi trong hạn (used=1, months=2 → slot 2/2): áp 200k + ghi chú", () => {
    const r = build(1);
    expect(r.discount).toBe(200000);
    expect(r.discount_notes).toContain("tháng 2/2");
    // legacy không có contract_services → fallback giá toà, prefill nước theo người
    expect(r.water_amount).toBe(2 * 100000);
    expect(r.pdv_amount).toBe(150000);
    expect(r.prev_reading).toBe(500);
  });
  it("hạ giảm trừ từ 3,7 xuống 3 triệu giữ 200.000 khuyến mãi, chỉ dùng 2,8 triệu dư", () => {
    const row = build(1, 3_500_000);
    expect(row.discount).toBe(3_700_000);
    const data = buildInvoiceFormData({ ...row, discount: 3_000_000, current_reading: 500 }, CTX);
    expect(data).toMatchObject({ discount_amount: 3_000_000, applied_credit: 2_800_000 });
    expect(data.discount_notes).toContain('tháng 2/2');
    expect(data.discount_notes).toContain('Nợ 2.800.000 Tiền Thối');
  });
  it("hết slot khuyến mãi (used=2, months=2 → slot 3): không áp", () => {
    const r = build(2);
    expect(r.discount).toBe(0);
    expect(r.discount_notes).toBe("");
  });
  it("credit cộng vào giảm trừ + note Tiền Thối; credit âm bị kẹp 0", () => {
    const r = build(2, 70000);
    expect(r.discount).toBe(70000);
    expect(r.applied_credit).toBe(70000);
    expect(r.discount_notes).toContain("Tiền Thối");
    const rNeg = build(2, -50000);
    expect(rNeg.discount).toBe(0);
    expect(rNeg.applied_credit).toBe(0);
  });

  it.each([
    [null, '2027-01', true],
    ['2026-10-31', '2027-01', false],
    ['2026-12-31', '2027-01', false],
    ['2027-01-01', '2027-01', false],
    ['2027-01-15', '2027-01', false],
    ['2027-01-31', '2027-01', true],
    ['2027-08-30', '2027-01', true],
    ['2027-01-01', '2026-12', true],
    ['2028-02-28', '2028-02', false],
    ['2028-02-29', '2028-02', true],
  ])('ngày báo trả %s khi lập kỳ %s có chọn sẵn = %s', (date, month, selected) => {
    expect(build(2, 0, month, date)).toMatchObject({ expected_move_out_date: date, selected, rent_price: contract.rent_price });
  });
});

describe("reresolveRowPricing — tôn trọng override tay", () => {
  it('giữ đơn giá PDV riêng và chia phí theo số ngày khi lập kỳ lẻ', () => {
    const row = baseRow({
      services_raw: [{ service_id: 'private-pdv', unit_price: 150_000, service: { name: 'PDV', fee_type: 'TIEN_PHI_DICH_VU' } }],
      period_start_date: '2026-07-01',
      period_end_date: '2026-07-15',
    });
    const repriced = reresolveRowPricing(row, { ...DEFAULTS, pdv: 200_000 });
    expect(repriced).toMatchObject({ pdv_from_contract: true, pdv_amount: 150_000, pdv_service_id: 'private-pdv' });
    expect(buildInvoiceItems(repriced, CTX)).toContainEqual(expect.objectContaining({ unit_price: 75_000, service_id: 'private-pdv' }));
  });
  it("user đã override nước → giữ nguyên; chưa override → tính lại theo giá mới", () => {
    const row = baseRow({ water_overridden: true, water_amount: 123456 });
    const out = reresolveRowPricing(row, { ...DEFAULTS, water: 130000 });
    expect(out.water_amount).toBe(123456);
    const row2 = baseRow({ water_overridden: false });
    const out2 = reresolveRowPricing(row2, { ...DEFAULTS, water: 130000 });
    expect(out2.water_amount).toBe(2 * 130000);
  });
});

describe("computeExcelRowTotal", () => {
  it("không prorate: rent + điện + nước + pdv - giảm + nợ cũ", () => {
    const r = baseRow({ discount: 100000, previous_debt: 250000 });
    expect(computeExcelRowTotal(r)).toBe(3000000 + 175000 + 200000 + 150000 - 100000 + 250000);
  });
  it("có prorate (15 ngày): rent/nước/pdv chia 30 nhân ngày; điện + nợ giữ nguyên", () => {
    const r = baseRow({
      period_start_date: "2026-07-01", period_end_date: "2026-07-15",
      previous_debt: 90000,
    });
    const p = (n: number) => Math.round((n / 30) * 15);
    expect(computeExcelRowTotal(r)).toBe(p(3000000) + 175000 + p(200000) + p(150000) - 0 + 90000);
  });
});

describe("buildInvoiceItems — thứ tự + công thức cũ", () => {
  it.each([1_650_000, 0])('keeps transferred rent %i and prorates only water and service fees in the selected range', transferPeriodRent => {
    const row = baseRow({ transferPeriodRent, period_start_date: '2026-07-03', period_end_date: '2026-07-17' });
    expect(computeExcelRowTotal(row)).toBe(transferPeriodRent + 175_000 + 100_000 + 75_000);
    const [rent, , water, pdv] = buildInvoiceFormData(row, CTX).items;
    expect(rent.unit_price).toBe(transferPeriodRent);
    expect(rent.from_date).toBeUndefined();
    expect(rent.to_date).toBeUndefined();
    expect(rent.description).not.toContain('15/30');
    expect(water.unit_price * water.quantity).toBe(100_000);
    expect(pdv.unit_price * pdv.quantity).toBe(75_000);
    for (const service of [water, pdv]) expect(service).toMatchObject({ from_date: '2026-07-03', to_date: '2026-07-17' });
  });
  it("đủ 4 items đúng thứ tự RENT→điện→nước→PDV; điện unit_price = amount/consumption", () => {
    const items = buildInvoiceItems(baseRow(), CTX);
    expect(items.map((i) => i.type)).toEqual(["RENT", "SERVICE", "SERVICE", "SERVICE"]);
    expect(items[0].description).toBe("Tiền thuê phòng 101 (07/2026)");
    // điện: 175000đ / 50 kWh
    expect(items[1].unit_price).toBe(3500);
    expect(items[1].quantity).toBe(50);
    expect(items[1].previous_reading).toBe(100);
    expect(items[1].current_reading).toBe(150);
    expect(items[2].description).toBe("Tiền nước (2 người)");
    expect(items[3].description).toBe("Phí dịch vụ");
    expect(items.map((i) => i.sort_order)).toEqual([0, 1, 2, 3]);
  });
  it("consumption = 0 → điện quantity 1, unit_price = full amount", () => {
    const items = buildInvoiceItems(
      baseRow({ current_reading: 100, electric_amount: 99000 }), CTX,
    );
    const elec = items[1];
    expect(elec.quantity).toBe(1);
    expect(elec.unit_price).toBe(99000);
  });
  it("nước/PDV = 0 → không sinh item; điện 0 cũng bỏ", () => {
    const items = buildInvoiceItems(
      baseRow({ electric_amount: 0, water_amount: 0, pdv_amount: 0 }), CTX,
    );
    expect(items).toHaveLength(1);
    expect(items[0].type).toBe("RENT");
  });
  it("prorate: label (n/30 ngày) + from/to theo period; item điện vẫn theo kỳ đủ", () => {
    const items = buildInvoiceItems(
      baseRow({ period_start_date: "2026-07-01", period_end_date: "2026-07-15" }), CTX,
    );
    expect(items[0].description).toContain("(15/30 ngày)");
    expect(items[0].from_date).toBe("2026-07-01");
    expect(items[0].to_date).toBe("2026-07-15");
    expect(items[0].unit_price).toBe(Math.round((3000000 / 30) * 15));
    // item điện KHÔNG prorate — giữ from/to kỳ đủ (hành vi cũ)
    expect(items[1].from_date).toBe("2026-07-01");
    expect(items[1].to_date).toBe("2026-07-31");
  });
});

describe("buildInvoiceFormData", () => {
  it("applied_credit kẹp min(credit, discount); sources giữ khi CHƯA chỉnh tay", () => {
    const fd = buildInvoiceFormData(
      baseRow({
        applied_credit: 300000, discount: 120000,
        previous_debt: 500000,
        previous_debt_sources: [{ type: "invoice", id: "i1", amount: 500000, label: "x" }],
      }), CTX,
    );
    expect(fd.applied_credit).toBe(120000);
    expect(fd.previous_debt).toBe(500000);
    expect(fd.previous_debt_sources).toHaveLength(1);
    expect(fd.billing_month).toBe("2026-07");
    expect(fd.prepaid_amount).toBe(0);
  });
  it("bỏ nợ cũ khỏi hoá đơn (về 0) → gửi nguồn rỗng như trước", () => {
    const fd = buildInvoiceFormData(
      baseRow({
        previous_debt: 0, previous_debt_overridden: true,
        previous_debt_sources: [{ type: "invoice", id: "i1", amount: 500000, label: "x" }],
      }), CTX,
    );
    expect(fd.previous_debt_sources).toEqual([]);
    expect(fd.previous_debt).toBe(0);
  });
});

// Án lệ 12/2026: ô Nợ cũ của Mode Excel gõ tay được ⇒ khoản thu thêm bị nhét vào nợ cũ, nguồn gửi rỗng ⇒
// máy chủ (app_private.invoice_component_basis_v1, migration 20261112120719) đánh dấu PREVIOUS_DEBT_SOURCES_DO_NOT_RECONCILE
// và trigger thu tiền từ chối MỌI lần thu (55000 INVOICE_COMPONENT_MISMATCH). Chốt chặn ở tầng dựng dữ liệu
// dùng đúng công thức máy chủ: chỉ nguồn invoice/deposit, số tiền dạng số ≥ 0, lệch từ 0,01 là hỏng.
describe("buildInvoiceFormData — chốt chặn nợ cũ theo công thức máy chủ", () => {
  const src = (amount: unknown, type: unknown = "invoice") => ({ type, id: "i1", amount, label: "x" }) as never;
  const mismatch = /không khớp các khoản nợ máy tính/;
  it.each([
    ["gõ tay số khác 0 (cờ chỉnh tay, nguồn rỗng)", { previous_debt: 700_000, previous_debt_overridden: true, previous_debt_sources: [src(500_000)] }],
    ["nợ cũ khác tổng nguồn", { previous_debt: 500_000, previous_debt_sources: [src(400_000)] }],
    ["nguồn có mà nợ cũ 0", { previous_debt: 0, previous_debt_sources: [src(400_000)] }],
    // 0,01 − 0 đúng bằng 0,01 trong số thực (400000,01 − 400000 thì nhỉnh hơn), nên phân biệt được ≥ với >.
    ["lệch đúng 0,01", { previous_debt: 0.01, previous_debt_sources: [] }],
    ["nợ cũ âm, không nguồn", { previous_debt: -5, previous_debt_sources: [] }],
  ])("ném lỗi rõ nghĩa thay vì tạo hoá đơn không thu được: %s", (_name, over) => {
    let thrown: unknown;
    try { buildInvoiceFormData(baseRow(over as Partial<ExcelRowData>), CTX); } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(FinancialWorkflowError);
    expect((thrown as Error).message).toMatch(mismatch);
    // Biên nhận của dòng đi qua invoiceFailureMessage: phải ra đúng câu này, không rơi về câu chung.
    const shown = invoiceFailureMessage(thrown, "tạo hoá đơn");
    expect(shown).toBe((thrown as Error).message);
    expect(shown).not.toContain("Chưa xác định được nguyên nhân");
  });
  it.each([
    ["nguồn loại lạ", [src(400_000, "manual")]],
    ["số tiền âm", [src(-1)]],
    ["số tiền không phải số", [src("4e5")]],
    ["số tiền NaN", [src(Number.NaN)]],
    ["phần tử không phải object", [null as never]],
  ])("nguồn không hợp lệ cũng bị chặn: %s", (_name, sources) => {
    expect(() => buildInvoiceFormData(baseRow({ previous_debt: 400_000, previous_debt_sources: sources }), CTX)).toThrow(/Nguồn nợ cũ của phòng không hợp lệ/);
  });
  it.each([
    ["nguồn invoice + deposit cộng đủ", 650_000, [src(400_000), src(250_000, "deposit")]],
    ["lệch dưới 0,01", 400_000.009, [src(400_000)]],
    ["số tiền dạng chuỗi số (máy chủ chấp nhận)", 400_000, [src("400000.00")]],
    ["không nợ, không nguồn", 0, []],
  ])("khớp thì gửi đúng nguồn: %s", (_name, debt, sources) => {
    const fd = buildInvoiceFormData(baseRow({ previous_debt: debt as number, previous_debt_sources: sources as never }), CTX);
    expect(fd.previous_debt).toBe(debt);
    expect(fd.previous_debt_sources).toEqual(sources);
  });
  it("bỏ nợ cũ (về 0) vẫn qua dù dòng còn giữ nguồn máy tính", () => {
    expect(() => buildInvoiceFormData(baseRow({ previous_debt: 0, previous_debt_overridden: true, previous_debt_sources: [src(500_000)] }), CTX)).not.toThrow();
  });
});

describe("Thu thêm — một dòng «khoản khác» như form lẻ, không chia theo ngày", () => {
  it("tạo đúng một dòng OTHER/REVENUE cuối danh sách, mô tả đã cắt khoảng trắng", () => {
    const items = buildInvoiceFormData(baseRow({ extra_amount: 700_000, extra_note: "  Phí gửi xe  " }), CTX).items;
    expect(items.map((i) => i.type)).toEqual(["RENT", "SERVICE", "SERVICE", "SERVICE", "OTHER"]);
    expect(items[4]).toEqual({
      service_id: null, type: "OTHER", accounting_class: "REVENUE", description: "Phí gửi xe",
      unit_price: 700_000, quantity: 1, coefficient: 1, sort_order: 4,
    });
  });
  it("không có thu thêm thì không sinh dòng nào", () => {
    expect(buildInvoiceItems(baseRow({ extra_amount: 0, extra_note: "bỏ qua" }), CTX).some((i) => i.type === "OTHER")).toBe(false);
  });
  it("tổng dòng cộng thu thêm; có prorate thì thu thêm giữ nguyên", () => {
    expect(computeExcelRowTotal(baseRow({ extra_amount: 700_000, extra_note: "x" })))
      .toBe(3000000 + 175000 + 200000 + 150000 + 700_000);
    const prorated = baseRow({ extra_amount: 700_000, extra_note: "x", period_start_date: "2026-07-01", period_end_date: "2026-07-15" });
    const p = (n: number) => Math.round((n / 30) * 15);
    expect(computeExcelRowTotal(prorated)).toBe(p(3000000) + 175000 + p(200000) + p(150000) + 700_000);
    const extra = buildInvoiceItems(prorated, CTX).find((i) => i.type === "OTHER")!;
    expect(extra.unit_price * extra.quantity * extra.coefficient).toBe(700_000);
    expect(extra.description).not.toContain("ngày");
    expect(extra.from_date).toBeUndefined();
  });
  it.each([
    ["thiếu nội dung", { extra_amount: 700_000, extra_note: "" }, /Nhập nội dung thu thêm/],
    ["nội dung chỉ có khoảng trắng", { extra_amount: 700_000, extra_note: "   " }, /Nhập nội dung thu thêm/],
    ["số tiền không hợp lệ", { extra_amount: Number.NaN, extra_note: "x" }, /số nguyên đồng/],
    ["số tiền âm", { extra_amount: -1, extra_note: "x" }, /số nguyên đồng/],
    ["số tiền lẻ", { extra_amount: 0.5, extra_note: "x" }, /số nguyên đồng/],
  ])("chặn dòng %s, báo rõ ở biên nhận", (_name, over, message) => {
    const row = baseRow(over);
    expect(excelExtraChargeError(row)).toMatch(message);
    let thrown: unknown;
    try { buildInvoiceFormData(row, CTX); } catch (error) { thrown = error; }
    expect(invoiceFailureMessage(thrown, "tạo hoá đơn")).toMatch(message);
  });
  it("không có số tiền thì không đòi nội dung", () => {
    expect(excelExtraChargeError(baseRow({ extra_amount: 0, extra_note: "" }))).toBeUndefined();
  });
  // Form lẻ (useInvoiceRentSupport) lấy căn cứ hỗ trợ = Σ mọi dòng không phải DEPOSIT/NON_PNL, tức có cả dòng
  // «Khoản thu thêm» OTHER/REVENUE; máy chủ (quote_contract_rent_support_v1) cũng cộng mọi dòng REVENUE. Bảng Excel khớp.
  it("căn cứ hỗ trợ khách cũ có cả thu thêm, khớp form lẻ và máy chủ", () => {
    const schedule = { version: 2 as const, start_billing_month: "2026-09", segments: [{ month_count: 3, monthly_amount: "300000" }] };
    const row = baseRow({ rent_price: 200_000, electric_amount: 0, water_amount: 0, pdv_amount: 0, current_reading: 100,
      support_schedule: schedule as never, support_plan_revision: 1, invoice_support_amount: 0, support_billing_month: "2026-10" });
    expect(requoteExcelRowSupport(row, "2026-10").support_error).toMatch(/vượt doanh thu/);
    const withExtra = requoteExcelRowSupport({ ...row, extra_amount: 200_000, extra_note: "Phí gửi xe" }, "2026-10");
    expect(withExtra.support_error).toBeUndefined();
    expect(withExtra.invoice_support_amount).toBe(300_000);
    const items = buildInvoiceFormData(withExtra, { ...CTX, billingMonth: "2026-10" }).items;
    const revenue = items.reduce((sum, i) => sum + (i.accounting_class === "DEPOSIT" || i.accounting_class === "NON_PNL" ? 0 : i.unit_price * i.quantity * i.coefficient), 0);
    expect(revenue).toBe(400_000);
  });
});

describe("buildInvoiceCountByContract", () => {
  it("đếm theo contract", () => {
    const m = buildInvoiceCountByContract([
      { id: "1", contract_id: "c1" },
      { id: "2", contract_id: "c1" },
      { id: "3", contract_id: "c2" },
    ]);
    expect(m.get("c1")).toBe(2);
    expect(m.get("c2")).toBe(1);
  });
});

describe('v2 Excel support uses the requested month', () => {
  const schedule = { version: 2 as const, start_billing_month: '2026-09', segments: [{ month_count: 3, monthly_amount: '300000' }, { month_count: 9, monthly_amount: '100000' }] };
  it('counts actual service revenue toward the support cap', () => {
    const rows = buildExcelRows({ contracts: [{ id: 'c1', room_id: 'r1', rent_price: 200000, discounts: { version: 2 }, rent_support: { schedule, revision: 1 } }], billingMonth: '2026-10',
      meterByRoom: new Map(), lastReading: new Map(), creditByContract: new Map(), invoiceCountByContract: new Map(), previousDebtByContract: new Map(), defaults: DEFAULTS });
    expect(rows[0].discount).toBe(300000);
  });
  it('rejects a row loaded for a different month before submission', () => {
    expect(() => buildInvoiceFormData(baseRow({ support_plan_revision: 1, support_billing_month: '2026-10', invoice_support_amount: 300000, discount: 300000 }), CTX)).toThrow(/Tháng hóa đơn đã đổi/);
  });
  it.each([['2026-11', 300000], ['2026-10', 300000], ['2026-12', 100000]])('month %s ignores any invoice count', (billingMonth, support) => {
    const rows = buildExcelRows({ contracts: [{ id: 'c1', room_id: 'r1', rent_price: 3000000, discounts: { version: 2 }, rent_support: { schedule, revision: 2 } }], billingMonth,
      meterByRoom: new Map(), lastReading: new Map(), creditByContract: new Map([['c1', 50000]]), invoiceCountByContract: new Map([['c1', 99]]), previousDebtByContract: new Map(), defaults: DEFAULTS });
    expect(rows[0].discount).toBe(support + 50000);
    expect(rows[0]).toMatchObject({ invoice_support_amount: support, support_billing_month: billingMonth, support_plan_revision: 2, applied_credit: 50000 });
    const form = buildInvoiceFormData(rows[0], { ...CTX, billingMonth });
    expect(form.rent_support_context).toMatchObject({ version: 1, expected_plan_revision: 2, manual_discount_amount: '0' });
  });
});

it('ưu tiên tiền chuyển phòng, sau đó giá đang chờ rồi mới đến giá hiện hành', () => {
  const args = {
    contracts: [{id:'c1',room_id:'r1',rent_price:4700000,room:{name:'P101'}}] as RawContract[],
    meterByRoom:new Map(),lastReading:new Map(),creditByContract:new Map(),invoiceCountByContract:new Map(),
    previousDebtByContract:new Map(),defaults:DEFAULTS,
  };
  expect(buildExcelRows(args)[0].rent_price).toBe(4700000);
  const before = {...args,monthRents:{c1:4500000}};
  expect(buildExcelRows(before)[0].rent_price).toBe(4500000);
  expect(buildExcelRows({...before,transferRents:{c1:4850000}})[0]).toMatchObject({rent_price:4850000,transferPeriodRent:4850000});
});
