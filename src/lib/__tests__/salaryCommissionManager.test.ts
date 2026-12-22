// Hoa hồng quản lý đi sổ ảo, trả qua lương (migration 20260927155251, phương án A).
import { describe, expect, it } from "vitest";
import {
  classifyCommissionVouchers,
  commissionFlaggedNote,
  commissionItemNote,
  commissionLockBlock,
  commissionPaidElsewhere,
  commissionUnpaid,
  salaryLockVoucherIds,
  salaryNameIndex,
  salaryRemainOf,
  salCalc,
  type CommissionVoucherMeta,
  type CommissionVoucherRow,
  type SalManager,
} from "@/lib/managerSalary";
import { applySalaryExtras, type SalLineOverride } from "@/lib/salaryOverrides";

const NATHAN = "df8d1df5-1c24-4723-9733-4640c43c382b";
const JOEY = "d45a7506-5250-4d99-ac94-9f73cbd4df17";
const NGOAI = "9b3f7c10-0000-4000-8000-00000000000a"; // quản lý không có trong danh sách tháng
const KY = "2026-09-01";

const row = (id: string, p: Partial<CommissionVoucherRow> = {}): CommissionVoucherRow =>
  ({ id, name: "Hoa hồng " + id, status: "UNAPPROVED", amount: 1_000_000, payerName: "nathan", ...p });
const meta = (id: string, p: Partial<CommissionVoucherMeta> = {}): CommissionVoucherMeta => ({
  voucher_id: id, manager_id: null, account_id: "acc-tk939", account_name: "TK939", on_manager_book: false,
  included_staff_id: null, included_period: null, ...p,
});

const alias = new Map([["nathan", NATHAN], ["joey", JOEY]]);
const staff = new Set([NATHAN, JOEY]);
const chia = (rows: CommissionVoucherRow[], metas: CommissionVoucherMeta[]) =>
  classifyCommissionVouchers(rows, new Map(metas.map((x) => [x.voucher_id, x])), alias, staff, KY);

describe("classifyCommissionVouchers", () => {
  it("sổ ảo quản lý → trả qua lương (paidElsewhere 0), cả đã duyệt", () => {
    const r = chia([row("v1", { status: "APPROVED" })], [meta("v1", { manager_id: NATHAN, on_manager_book: true, account_name: "Hoa hồng QL chờ trả lương" })]);
    const it0 = r.get(NATHAN)!.items[0];
    expect(it0).toMatchObject({ approved: true, assigned: true, paidElsewhere: 0, paidFrom: null });
  });

  it("phiếu ở sổ thật mà sổ quỹ ĐÃ GHI CHI: vào thu nhập, đánh dấu đã chi từ sổ đó", () => {
    const r = chia([row("v2", { status: "APPROVED", amount: 1_620_000, postingStatus: "POSTED", postingMode: "CASHBOOK" })], [meta("v2")]);
    expect(r.get(NATHAN)!.items[0]).toMatchObject({ approved: true, assigned: false, paidElsewhere: 1_620_000, unpaidFromBook: 0, paidFrom: "TK939" });
    expect(r.get(NATHAN)!.flagged).toEqual([]);
  });

  // Chủ chốt 22/12/2026: duyệt CHƯA phải là chi — bảng lương chỉ trừ khi sổ quỹ đã ghi chi thật.
  it.each([
    ["đã duyệt, sổ quỹ chưa chi", { status: "APPROVED", postingStatus: "UNPOSTED", postingMode: "CASHBOOK" }],
    ["đã duyệt, đã hoàn tác lần chi", { status: "APPROVED", postingStatus: "REVERSED", postingMode: "CASHBOOK" }],
    ["còn chờ duyệt", { status: "UNAPPROVED", postingStatus: "UNPOSTED", postingMode: "CASHBOOK" }],
    ["còn chờ duyệt, chưa có dấu ghi sổ", { status: "UNAPPROVED" }],
  ])("sổ thật %s ⇒ KHÔNG coi là đã chi", (_ten, p) => {
    const it0 = chia([row("v2b", { amount: 2_650_000, ...p })], [meta("v2b")]).get(NATHAN)!.items[0];
    expect(it0).toMatchObject({ paidElsewhere: 0, unpaidFromBook: 2_650_000, paidFrom: "TK939" });
  });

  it.each([
    ["phiếu cũ chưa có dấu ghi sổ", { postingStatus: null, postingMode: null }],
    ["phiếu nội bộ không qua bước Chi", { postingStatus: "NOT_APPLICABLE", postingMode: "NON_CASH" }],
  ])("%s đã duyệt ⇒ giữ như trước: coi là đã chi", (_ten, p) => {
    const it0 = chia([row("v2c", { status: "APPROVED", ...p })], [meta("v2c")]).get(NATHAN)!.items[0];
    expect(it0).toMatchObject({ paidElsewhere: 1_000_000, unpaidFromBook: 0 });
  });

  it("liên kết ô QL thắng khớp tên người nhận", () => {
    const r = chia([row("v3", { payerName: "nathan" })], [meta("v3", { manager_id: JOEY, on_manager_book: true })]);
    expect(r.get(JOEY)!.items.map((x) => x.voucherId)).toEqual(["v3"]);
    expect(r.get(NATHAN)).toBeUndefined();
  });

  it("đã gán cho quản lý NGOÀI danh sách → không rơi về khớp tên", () => {
    const r = chia([row("v4", { payerName: "nathan" })], [meta("v4", { manager_id: NGOAI, on_manager_book: true })]);
    expect(r.size).toBe(0);
  });

  it("không liên kết, không khớp tên → bỏ qua", () => {
    expect(chia([row("v5", { payerName: "khách lẻ" })], [meta("v5")]).size).toBe(0);
  });

  it("lưới an toàn: meta trả nhầm dấu kỳ KHÁC → vẫn flagged, không cộng", () => {
    const r = chia([row("v6")], [meta("v6", { manager_id: NATHAN, on_manager_book: true, included_staff_id: NATHAN, included_period: "2026-08-01" })]);
    expect(r.get(NATHAN)!.items).toEqual([]);
    expect(r.get(NATHAN)!.flagged[0].includedElsewhere).toEqual({ staffId: NATHAN, period: "2026-08-01" });
  });

  it("đã tính cho NGƯỜI khác cùng kỳ → flagged", () => {
    const r = chia([row("v7")], [meta("v7", { included_staff_id: JOEY, included_period: KY })]);
    expect(r.get(NATHAN)!.flagged.map((x) => x.voucherId)).toEqual(["v7"]);
  });

  it("dấu của chính người + chính kỳ (tháng đã chốt) → vẫn là khoản của kỳ", () => {
    const r = chia([row("v8", { status: "APPROVED" })], [meta("v8", { manager_id: NATHAN, on_manager_book: true, included_staff_id: NATHAN, included_period: KY })]);
    expect(r.get(NATHAN)!.items.map((x) => x.voucherId)).toEqual(["v8"]);
  });

  it("thiếu meta (không có dòng) → coi là sổ thật, không phải trả qua lương", () => {
    const r = classifyCommissionVouchers([row("v9")], new Map(), alias, staff, KY);
    expect(r.get(NATHAN)!.items[0]).toMatchObject({ paidElsewhere: 0, unpaidFromBook: 1_000_000, paidFrom: null, assigned: false });
  });
});

describe("salCalc trừ hoa hồng đã chi từ sổ thật", () => {
  const base = { base: 6_000_000, investment: 0, advance: 500_000, roomRent: 2_000_000 };
  it("sổ ảo: cả gross lẫn thực nhận đều có", () => {
    const c = salCalc({ ...base, commission: 1_000_000, commissionItems: [{ label: "a", amount: 1_000_000, approved: true, paidElsewhere: 0 }] });
    expect(c.gross).toBe(7_000_000);
    expect(c.takehome).toBe(7_000_000 - 500_000 - 2_000_000);
  });
  it("sổ thật: gross có, thực nhận không (không chuyển lần hai)", () => {
    const c = salCalc({ ...base, commission: 1_000_000, commissionItems: [{ label: "a", amount: 1_000_000, approved: true, paidElsewhere: 1_000_000 }] });
    expect(c.gross).toBe(7_000_000);
    expect(c.takehome).toBe(6_000_000 - 500_000 - 2_000_000);
  });
  it("không truyền commissionItems → như cũ", () => {
    expect(salCalc({ ...base, commission: 0 }).takehome).toBe(6_000_000 - 2_500_000);
    expect(commissionPaidElsewhere(undefined)).toBe(0);
  });
});

describe("hoa hồng duyệt rồi mà chưa chi (chủ báo 22/12/2026)", () => {
  // Mẫu theo đúng ca chủ báo: thu nhập có khoản hoa hồng, sổ quỹ chưa ghi chi đồng nào.
  const nv = (over: Partial<SalManager> = {}, item: Partial<SalManager["commissionItems"][number]> = {}): SalManager => {
    const m: SalManager = {
      id: "s1", name: "NATHAN", short: "Nathan", alias: "", role: "QL", initials: "N", tone: "primary",
      workdays: 25, base: 6_000_000, roomRent: 1_000_000, incomeGoal: 0, bonusAuto: [], adjustments: [],
      investment: 0, investmentBy: [], investmentLocked: true, commission: 2_650_000,
      commissionItems: [{ label: "HH", code: "PC-1", amount: 2_650_000, approved: true, voucherId: "v", paidElsewhere: 0, unpaidFromBook: 2_650_000, paidFrom: "ATam", ...item }],
      commissionFlagged: [], advance: 500_000, advanceItems: [], roomRentItems: [], roomRentInvoice: null,
      paid: 0, stats: { jobs: 0, repairs: 0, afterHour: 0, workdays: 25, streak: 0 }, trend: [],
      status: "DRAFT", salaryMonthlyId: null, ledger: [], frozen: null, organizationId: "org", ...over,
    };
    m.calc = salCalc(m);
    return m;
  };

  it("thực nhận KHÔNG bị trừ; phần chuyển được qua lương thì đứng ngoài khoản chưa chi", () => {
    const m = nv();
    expect(m.calc!.takehome).toBe(6_000_000 + 2_650_000 - 500_000 - 1_000_000);
    expect(commissionUnpaid(m)).toBe(2_650_000);
    expect(salaryRemainOf(m)).toBe(6_000_000 - 500_000 - 1_000_000);
  });

  it("sổ quỹ ghi chi xong: thực nhận bị trừ, số chuyển qua lương y nguyên — không trả hai lần", () => {
    const daChi = nv({}, { paidElsewhere: 2_650_000, unpaidFromBook: 0 });
    expect(daChi.calc!.takehome).toBe(6_000_000 - 500_000 - 1_000_000);
    expect(salaryRemainOf(daChi)).toBe(salaryRemainOf(nv()));
  });

  it("chuyển sang trả qua lương xong: cả khoản nằm trong số chuyển", () => {
    expect(salaryRemainOf(nv({}, { unpaidFromBook: 0, paidFrom: null }))).toBe(6_000_000 + 2_650_000 - 500_000 - 1_000_000);
  });

  it("chốt lương bị chặn và gọi đúng tên người, mã phiếu; đã chi hoặc đã chuyển thì chốt được", () => {
    // Người đã chốt: phiếu chờ duyệt phát sinh sau KHÔNG gửi kèm, vì máy chủ duyệt mọi phiếu chờ được gửi lên.
    const kem = (status: SalManager["status"], approved: boolean) => salaryLockVoucherIds(nv({ status }, { voucherId: "v-kem", approved }));
    expect([kem("LOCKED", false), kem("LOCKED", true), kem("DRAFT", false)]).toEqual([[], ["v-kem"], ["v-kem"]]);
    const loi = commissionLockBlock([nv(), nv({ name: "JOEY" }, { unpaidFromBook: 0 })]);
    expect(loi).toContain("NATHAN: PC-1");
    expect(loi).not.toContain("JOEY");
    expect(commissionLockBlock([nv({}, { paidElsewhere: 2_650_000, unpaidFromBook: 0 })])).toBeNull();
    expect(commissionLockBlock([nv({}, { unpaidFromBook: 0 })])).toBeNull();
  });

  it("kỳ đã chốt đọc số đóng băng: không chặn, không trừ thêm", () => {
    const chot = nv({ status: "LOCKED" });
    expect(commissionUnpaid(chot)).toBe(0);
    expect(commissionLockBlock([chot])).toBeNull();
  });

  it("sửa tay số tiền khoản chưa chi: phần chưa chi đi theo, số chuyển qua lương không đổi", () => {
    const m = nv();
    const VID = "0e0f3c2a-1111-4222-8333-944455556666";
    m.commissionItems[0].voucherId = VID;
    const after = applySalaryExtras(m, [], [{ staffId: "s1", key: "sale:" + VID, label: "HH", computed: 2_650_000, amount: 3_000_000, reason: "lý do", byName: "Chủ", at: "2026-12-22T08:00:00Z" }]);
    after.calc = salCalc(after);
    expect(after.commissionItems[0]).toMatchObject({ amount: 3_000_000, unpaidFromBook: 3_000_000, paidElsewhere: 0 });
    expect(salaryRemainOf(after)).toBe(salaryRemainOf(m));
  });
});

it("salaryNameIndex khớp biệt danh và tên gọi, không phân biệt hoa thường", () => {
  const index = salaryNameIndex([{ staffId: "a", alias: " Nathan ", fullName: "Trần Văn Mẫu" }, { staffId: "b", alias: null, fullName: "JOEY" }]);
  expect([index.get("nathan"), index.get("mẫu"), index.get("joey"), index.get("trần")]).toEqual(["a", "a", "b", undefined]);
});

describe("ghi đè số tiền dòng hoa hồng sổ thật", () => {
  const VID = "0e0f3c2a-1111-4222-8333-944455556666";
  const m = (): SalManager => ({
    id: "s1", name: "NATHAN", short: "Nathan", alias: "", role: "QL", initials: "N", tone: "primary",
    workdays: 25, base: 6_000_000, roomRent: 0, incomeGoal: 0, bonusAuto: [], adjustments: [],
    investment: 0, investmentBy: [], investmentLocked: true,
    commission: 1_000_000,
    commissionItems: [{ label: "HH", amount: 1_000_000, approved: true, voucherId: VID, paidElsewhere: 1_000_000, paidFrom: "TK939" }],
    commissionFlagged: [], advance: 0, advanceItems: [], roomRentItems: [], roomRentInvoice: null,
    paid: 0, stats: { jobs: 0, repairs: 0, afterHour: 0, workdays: 25, streak: 0 }, trend: [],
    status: "DRAFT", salaryMonthlyId: null, ledger: [], frozen: null, organizationId: "org",
  });
  const ovr = (amount: number): SalLineOverride =>
    ({ staffId: "s1", key: "sale:" + VID, label: "HH", computed: 1_000_000, amount, reason: "lý do", byName: "Chủ", at: "2026-09-27T08:00:00Z" });

  it("sửa về 0 không kéo tiền chuyển xuống (không thu hồi ngầm)", () => {
    const before = salCalc(m()).takehome;
    const after = applySalaryExtras(m(), [], [ovr(0)]);
    expect(after.commissionItems[0]).toMatchObject({ amount: 0, paidElsewhere: 0 });
    expect(salCalc(after).takehome).toBe(before);
  });
  it("sửa tăng chỉ đổi thu nhập, không đổi tiền chuyển", () => {
    const before = salCalc(m());
    const after = salCalc(applySalaryExtras(m(), [], [ovr(1_200_000)]));
    expect(after.gross).toBe(before.gross + 200_000);
    expect(after.takehome).toBe(before.takehome);
  });
});

describe("dòng mô tả", () => {
  it("năm trạng thái + kỳ chốt", () => {
    expect(commissionItemNote({ label: "", amount: 1, approved: false, paidElsewhere: 0 }, false)).toBe("chờ duyệt · trả qua lương khi chốt");
    expect(commissionItemNote({ label: "", amount: 1, approved: true, paidElsewhere: 0 }, false)).toBe("đã duyệt · trả qua lương");
    expect(commissionItemNote({ label: "", amount: 1, approved: true, paidElsewhere: 1, paidFrom: "TK939" }, false)).toBe("đã chi từ sổ TK939 — không chuyển lại");
    expect(commissionItemNote({ label: "", amount: 1, approved: false, unpaidFromBook: 1, paidFrom: "ATam" }, false)).toBe("chờ duyệt · sổ ATam chưa chi — chưa chọn cách trả");
    expect(commissionItemNote({ label: "", amount: 1, approved: true, unpaidFromBook: 1, paidFrom: "ATam" }, false)).toBe("đã duyệt · sổ ATam chưa chi — chưa chọn cách trả");
    expect(commissionItemNote({ label: "", amount: 1, approved: true, paidElsewhere: 1, paidFrom: "TK939" }, true)).toBe("đã chốt · đã chi từ sổ TK939");
    expect(commissionFlaggedNote({ label: "", amount: 1, approved: true, includedElsewhere: { staffId: "x", period: "2026-08-01" } })).toBe("đã tính vào lương người khác kỳ 08/2026 — không cộng lại");
  });
});

describe('rent support payroll source identity',()=>{
 const support={voucher_id:'v-rent',state:'READY' as const,source_id:'source',staff_id:NATHAN,part:{source_id:'source',operation_id:'op',party_id:'party',voucher_id:'v-rent',item_id:'item',period_month:KY,gross:'3000000',withheld:'1800000',net:'1200000',proof_hash:'proof'},issue:null};
 it('uses registered staff identity rather than a payer name and keeps net only',()=>{
 const result=chia([row('v-rent',{payerName:'joey',amount:1200000,itemIds:['item'],support})],[meta('v-rent',{on_manager_book:true})]);
 expect(result.get(JOEY)).toBeUndefined();expect(result.get(NATHAN)?.items[0]).toMatchObject({amount:1200000,support});
 expect(commissionItemNote(result.get(NATHAN)!.items[0],false)).toContain('1.800.000');
 });
 it('does not silently recalculate a stale part from net proportions',()=>{
 expect(()=>chia([row('v-rent',{amount:1000000,itemIds:['item'],support})],[meta('v-rent',{manager_id:NATHAN,on_manager_book:true})])).toThrow();
 });
 // K11-34: máy chủ trả NEEDS_REVIEW (không part) cho phiếu toà ngoài phạm vi của người
 // KHÔNG có trong bảng lương đang xem ⇒ bỏ qua phiếu đó, không làm hỏng cả bảng.
 const review=(staffId:string|null)=>({voucher_id:'v-rent',state:'NEEDS_REVIEW' as const,source_id:null,staff_id:staffId,part:null,issue:'Phiếu ở toà ngoài phạm vi của bạn'});
 it('skips a review-only source of a staff not on this payroll instead of failing the whole payroll',()=>{
 const result=chia([row('v-rent',{payerName:'joey',support:review(NGOAI)}),row('v-joey',{payerName:'joey'})],[meta('v-rent'),meta('v-joey')]);
 expect(result.get(JOEY)?.items.map(i=>i.voucherId)).toEqual(['v-joey']);
 });
 it('still fails closed when the review-only source belongs to a staff on this payroll, is linked to one, or names nobody',()=>{
 expect(()=>chia([row('v-rent',{support:review(NATHAN)})],[meta('v-rent')])).toThrow();
 expect(()=>chia([row('v-rent',{support:review(NGOAI)})],[meta('v-rent',{manager_id:JOEY})])).toThrow();
 expect(()=>chia([row('v-rent',{support:review(null)})],[meta('v-rent')])).toThrow();
 });
});
