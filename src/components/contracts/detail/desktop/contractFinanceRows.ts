// Bảng "Tài chính" của màn chi tiết hợp đồng (desktop bản mới): gom TIỀN CỌC +
// HOÁ ĐƠN + QUYẾT TOÁN THANH LÝ vào MỘT bảng, thay cho 3 thẻ rời và 2 tab
// (Hoá đơn / Thanh toán) của bản cũ.
//
// LUẬT ĐẾM — chỗ duy nhất dễ sai ở file này:
//   Dòng CHÍNH cộng vào tổng; dòng CON thì không. Dòng con là chi tiết của dòng
//   cha (phiếu thu cọc của dòng cọc, từng lần trả tiền của dòng hoá đơn, ba dòng
//   bóc tách của dòng net quyết toán) — cộng vào là đếm hai lần đúng số tiền đó.
//
// Ba con số tổng trong file thiết kế (8.050.000 / 12.200.000 / 10.878.500) khớp
// đúng luật này, kể cả cột "Đã thu" 9.500.000 của ca thanh lý. Chúng là fixture
// trong __tests__/contractFinanceRows.test.ts.
//
// LƯU Ý NGHĨA CỦA CỘT "ĐÃ THU" Ở DÒNG NET QUYẾT TOÁN: đó là tiền ĐI RA (phiếu
// hoàn đã vào sổ), không phải tiền thu vào. Thiết kế cố ý xếp chung cột để bảng
// chỉ có một trục số; dòng cảnh báo dưới nhóm là chỗ nói rõ chuyện đó.

import { formatAmount } from "@/components/contracts/detail/formatCurrency";
import type { ContractDepositVoucher } from "../types";
import { depositVoucherLabel, unpaidDeposit } from "../depositVoucherLabel";
import { reversalLabel } from "../paymentReversal";
import type { Payment } from "@/types/invoice";
import { nhanKyHoaDon } from "./invoicePeriodLabel";

export interface DongTien {
  id: string;
  ten: string;
  /** Cột "Kỳ / ngày". */
  ky: string;
  soTien: number | null;
  daThu: number | null;
  conNo: number | null;
  laDongCon: boolean;
  /** Hoá đơn đã huỷ vẫn hiện để tra cứu. */
  chiLichSu?: boolean;
  daHuy?: boolean;
  /** Chú thích nhỏ in sau tên (vd "cọc đầu kỳ (không vào sổ quỹ)"). */
  ghiChu?: string | null;
  /** Mã phiếu/hoá đơn in font mono trước tên. */
  ma?: string | null;
  /** Nút 👁 mở gì: id hoá đơn để điều hướng, null thì không có nút. */
  moHoaDonId?: string | null;
}

export type KhoaNhom = "TIEN_COC" | "HOA_DON" | "QUYET_TOAN";

export interface NhomTien {
  khoa: KhoaNhom;
  tieuDe: string;
  /** Nhóm thanh lý tô đỏ, hai nhóm kia tô xanh. */
  toDo: boolean;
  dong: DongTien[];
  /** Câu cảnh báo dưới nhóm; null là không có gì phải cảnh báo. */
  canhBao: string | null;
}

export interface TongTien {
  soHoaDon: number;
  soTien: number;
  daThu: number;
  /** Tổng các phần còn treo trên dòng chính, đã loại nợ chuyển. */
  conNo: number;
  // ── Ba khoản dưới đây TÁCH RIÊNG vì CHIỀU TIỀN KHÁC NHAU ─────────────
  // `conNo` là một phép trừ, không phải một câu về nghĩa. Gộp chung rồi dán
  // nhãn "còn phải thu" là nói sai: ca HĐT-075854 cho conNo = 3.700.000
  // nhưng 3.293.500 trong đó là tiền CHỦ NHÀ PHẢI HOÀN cho khách, chỉ
  // 406.500 mới là tiền thu về.
  /** Nợ hoá đơn — khách còn phải trả. */
  noHoaDon: number;
  /** Cọc còn thiếu — khách còn phải đóng. */
  thieuCoc: number;
  /** Quyết toán thanh lý chưa hoàn đủ — CHỦ NHÀ còn phải trả khách. */
  chuaHoanKhach: number;
}

export type PhieuCocChoBang = ContractDepositVoucher;

export interface LanThanhToanChoBang {
  id: string;
  amount: number | string | null;
  payment_date: string;
  payment_method?: string | null;
  notes?: string | null;
  reversed_at?: string | null;
  receipt_number?: string | null;
  reversal?: Payment["reversal"];
}

export interface HoaDonChoBang {
  id: string;
  invoice_number?: string | null;
  billing_month?: string | null;
  status?: string | null;
  total_amount?: number | string | null;
  paid_amount?: number | string | null;
  amount_due?: number;
  invoice_items?: Array<{ from_date?: string | null; to_date?: string | null }> | null;
  payments?: LanThanhToanChoBang[] | null;
}

export interface QuyetToanChoBang {
  termination_type: string | null;
  actual_move_out_date: string | null;
  total_deposit: number | null;
  outstanding_debt: number | null;
  early_termination_fee: number | null;
  refund_amount: number | null;
  posted_refund: number;
  posted_other_refund?: number;
  expected_other_refund?: number;
  rent_refund_amount?: number;
  posted_refund_count: number;
  posted_refund_codes: string[];
}

export interface HopDongChoBang {
  status: string;
  total_deposit?: number | null;
  deposit_paid?: number | null;
  deposit_remaining?: number | null;
}

const n = (gt: unknown): number => {
  const v = Number(gt);
  return Number.isFinite(v) ? v : 0;
};

const ngayVn = (gt: string | null | undefined): string => {
  if (!gt) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(gt);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : gt;
};

const PHUONG_THUC: Record<string, string> = {
  CASH: "Tiền mặt",
  BANK_TRANSFER: "Chuyển khoản",
  CARD: "Thẻ",
  OTHER: "Khác",
};

function nhomTienCoc(
  contract: HopDongChoBang,
  phieu: PhieuCocChoBang[],
): NhomTien {
  const phaiThu = n(contract.total_deposit);
  const daThu = n(contract.deposit_paid);

  const dong: DongTien[] = [
    {
      id: "coc-chinh",
      ten: contract.status === "TERMINATED" ? "Cọc theo hợp đồng / còn giữ" : "Tiền cọc theo hợp đồng",
      ky: "Theo HĐ",
      soTien: phaiThu,
      daThu,
      // `deposit_remaining` là cột của DB; dùng nó thay vì tự trừ để không đẻ ra
      // số thứ hai cãi nhau với phần còn lại của app.
      conNo: unpaidDeposit(contract, phieu),
      laDongCon: false,
    },
  ];

  for (const p of phieu) {
    const approved = p.approval_status === "APPROVED";
    dong.push({
      id: `coc-${p.id}`,
      ma: p.code,
      ten: p.account?.name ?? "",
      ky: ngayVn(p.voucher_date),
      soTien: approved ? null : p.deposit_amount,
      daThu: approved ? p.deposit_amount : null,
      conNo: null,
      laDongCon: true,
      ghiChu: depositVoucherLabel(p),
    });
  }

  return { khoa: "TIEN_COC", tieuDe: "Tiền cọc", toDo: false, dong, canhBao: null };
}

function nhomHoaDon(
  hoaDon: HoaDonChoBang[],
  tenHoaDon: (hd: HoaDonChoBang) => string,
): NhomTien {
  const dong: DongTien[] = [];

  for (const hd of hoaDon) {
    const tong = n(hd.total_amount);
    const daThu = n(hd.paid_amount);
    const collectible = ["APPROVED", "PARTIAL_PAID", "OVERDUE"].includes(hd.status ?? "");
    const history = !collectible && hd.status !== "PAID";
    const due = collectible ? Math.max(hd.amount_due ?? tong - daThu, 0) : 0;
    dong.push({
      id: hd.id,
      ten: tenHoaDon(hd),
      ky: nhanKyHoaDon(hd),
      soTien: tong,
      daThu,
      conNo: history ? null : due,
      chiLichSu: history,
      ghiChu: hd.status === "DRAFT" ? "Nháp" : hd.status === "PENDING_APPROVAL" ? "Chờ duyệt"
        : collectible && due < tong - daThu ? "Đã loại nợ chuyển kỳ" : null,
      laDongCon: false,
      daHuy: hd.status === "CANCELLED",
      moHoaDonId: hd.id,
    });

    for (const tt of hd.payments ?? []) {
      // Giữ ngày, lý do đảo và mệnh giá gốc ngoài cột đã thu.
      const chuThich = [
        tt.payment_method
          ? PHUONG_THUC[tt.payment_method] ?? tt.payment_method
          : null,
        tt.notes,
      ]
        .filter(Boolean)
        .join(" · ");
      dong.push({
        id: `tt-${tt.id}`,
        ten: chuThich || "Thanh toán",
        ma: tt.receipt_number,
        ghiChu: reversalLabel(tt),
        ky: ngayVn(tt.payment_date),
        soTien: tt.reversed_at ? n(tt.amount) : null,
        daThu: tt.reversed_at ? null : n(tt.amount),
        conNo: null,
        laDongCon: true,
      });
    }
  }

  return { khoa: "HOA_DON", tieuDe: "Hoá đơn", toDo: false, dong, canhBao: null };
}

function nhomQuyetToan(qt: QuyetToanChoBang): NhomTien {
  const boCoc = qt.termination_type === "FORFEIT";
  const net = boCoc ? n(qt.early_termination_fee) : n(qt.refund_amount);
  const daHoan = n(qt.posted_refund);
  const lech = net - daHoan;
  const otherPaid = n(qt.posted_other_refund);
  // Với hồ sơ cũ, chỉ xác định được khoản hoàn tiền phòng khi cọc đã đủ cấn các khoản thu.
  const otherDue = qt.expected_other_refund ?? (net >= 0 ? n(qt.rent_refund_amount) : 0);
  const otherRemaining = Math.max(otherDue - otherPaid, 0);

  const dong: DongTien[] = [
    {
      id: "qt-coc",
      ten: "Cọc tính quyết toán",
      ky: "",
      soTien: n(qt.total_deposit),
      daThu: null,
      conNo: null,
      laDongCon: true,
    },
    {
      id: "qt-no",
      ten: "Công nợ cấn trừ",
      ky: "",
      soTien: -n(qt.outstanding_debt),
      daThu: null,
      conNo: null,
      laDongCon: true,
    },
    {
      id: "qt-phi",
      ten: "Phí phạt + thu thêm",
      ky: "",
      soTien: -n(qt.early_termination_fee),
      daThu: null,
      conNo: null,
      laDongCon: true,
    },
    {
      id: "qt-net",
      ten: boCoc ? "Cọc giữ làm doanh thu" : "Quyết toán cọc (hồ sơ)",
      ky: ngayVn(qt.actual_move_out_date),
      soTien: net,
      daThu: daHoan,
      conNo: boCoc ? 0 : Math.max(lech, 0),
      laDongCon: false,
    },
  ];

  if (otherPaid || otherDue) {
    dong.push({ id: "qt-khac", ten: "Hoàn tiền phòng và tiền thừa", ky: "",
      soTien: otherDue || null, daThu: otherPaid, conNo: otherRemaining, laDongCon: false });
  }

  // Hồ sơ và tiền thật là HAI nguồn và trên prod chúng lệch nhau theo cả hai
  // chiều. Nói thẳng con số lệch, và nói rõ là phải rà tay — tuyệt đối không
  // tự sửa số cho khớp.
  let canhBao: string | null = null;
  if (!boCoc && lech !== 0 && (net > 0 || qt.posted_refund_count > 0)) {
    canhBao =
      qt.posted_refund_count > 0
        ? `Phiếu hoàn đã vào sổ: ${qt.posted_refund_codes.join(", ")} — lệch ${formatAmount(Math.abs(lech))} so với hồ sơ, cần rà tay.`
        : `Chưa có phiếu hoàn nào vào sổ — hồ sơ ghi ${formatAmount(net)}, cần rà tay.`;
  }
  if (qt.expected_other_refund != null && otherPaid > otherDue) {
    canhBao = [canhBao, "Khoản hoàn ngoài cọc đã chi vượt hồ sơ. Cần đối chiếu phiếu hoàn."].filter(Boolean).join(" ");
  } else if (qt.expected_other_refund == null && (otherPaid > otherDue || (net < 0 && qt.rent_refund_amount))) {
    canhBao = [canhBao, "Chưa đủ thông tin đối chiếu khoản hoàn ngoài cọc."].filter(Boolean).join(" ");
  }
  if (qt.posted_refund_count > 1) {
    canhBao = [`Có ${qt.posted_refund_count} phiếu hoàn đã vào sổ cho hợp đồng này — cần rà soát trùng trước khi chi thêm: ${qt.posted_refund_codes.join(", ")}.`, canhBao]
      .filter(Boolean).join(" ");
  }

  const ngay = ngayVn(qt.actual_move_out_date);
  return {
    khoa: "QUYET_TOAN",
    tieuDe: `Quyết toán thanh lý · ${boCoc ? "khách bỏ cọc" : "khách rời phòng"}${ngay ? ` · ${ngay}` : ""}`,
    toDo: true,
    dong,
    canhBao,
  };
}

export function dungBangTaiChinh(args: {
  contract: HopDongChoBang;
  depositVouchers: PhieuCocChoBang[];
  invoices: HoaDonChoBang[];
  terminationInfo: QuyetToanChoBang | null | undefined;
  /** Cách đặt tên hoá đơn; mặc định dùng số hoá đơn. */
  tenHoaDon?: (hd: HoaDonChoBang) => string;
}): { nhom: NhomTien[]; tong: TongTien } {
  const { contract, depositVouchers, invoices, terminationInfo } = args;
  const tenHoaDon =
    args.tenHoaDon ?? ((hd: HoaDonChoBang) => hd.invoice_number || hd.id.slice(0, 8));

  const nhom: NhomTien[] = [
    nhomTienCoc(contract, depositVouchers),
    nhomHoaDon(invoices, tenHoaDon),
  ];

  // Chỉ hiện quyết toán khi HĐ THỰC SỰ đã thanh lý. Hồ sơ thanh lý có thể tồn
  // tại ở trạng thái nháp/chờ duyệt trên một HĐ vẫn đang chạy — hiện ra là nói
  // sai chuyện đã xảy ra.
  if (contract.status === "TERMINATED" && terminationInfo) {
    nhom.push(nhomQuyetToan(terminationInfo));
  }

  const dongChinh = nhom.flatMap((g) => g.dong).filter((d) => !d.laDongCon && !d.chiLichSu);
  const soTien = dongChinh.reduce((s, d) => s + n(d.soTien), 0);
  const daThu = dongChinh.reduce((s, d) => s + n(d.daThu), 0);

  const nhomHd = nhom.find((g) => g.khoa === "HOA_DON");
  const noHoaDon = (nhomHd?.dong ?? [])
    .filter((d) => !d.laDongCon)
    .reduce((s, d) => s + n(d.conNo), 0);

  const nhomQt = nhom.find((g) => g.khoa === "QUYET_TOAN");
  const refunds = (nhomQt?.dong ?? []).filter((d) => !d.laDongCon);
  const boCoc = terminationInfo?.termination_type === "FORFEIT";
  // Bỏ cọc thì không có gì phải hoàn — cọc chuyển thành doanh thu.
  const chuaHoanKhach = nhomQt && !boCoc ? refunds.reduce((sum, row) => sum + n(row.conNo), 0) : 0;

  return {
    nhom,
    tong: {
      soHoaDon: invoices.length,
      soTien,
      daThu,
      conNo: dongChinh.reduce((sum, row) => sum + n(row.conNo), 0),
      noHoaDon,
      thieuCoc: unpaidDeposit(contract, depositVouchers),
      chuaHoanKhach,
    },
  };
}
