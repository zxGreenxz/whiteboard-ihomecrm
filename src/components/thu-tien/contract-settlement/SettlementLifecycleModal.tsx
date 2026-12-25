// =============================================================================
// SettlementLifecycleModal — hồ sơ một khoản chi, theo bản thiết kế 03.
//
// Ba phần: đầu phiếu · DÒNG THỜI GIAN VÒNG ĐỜI HỢP ĐỒNG · hai cột nội dung.
//
// ⚠ MỌI NÚT TIỀN TÁC ĐỘNG ĐÚNG `voucherId` ĐANG MỞ. Không bao giờ chuyển sang
// phiếu khác chỉ vì cùng phòng hay cùng hợp đồng.
//
// Chi, Hoàn tác, Huỷ là đúng các hộp của trang Thu chi (NutPhieu + useHopPhieu).
// Màn này chỉ có hai việc riêng: sửa thông tin nhận tiền và ghi chú bổ sung.
// =============================================================================

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CommissionReasonField } from '@/components/income-expenses/CommissionReasonField';
import BankSelect from '@/components/income-expenses/BankSelect';
import { MoPhieu } from '@/components/thu-chi/MoPhieu';
import { NutPhieu } from '@/components/thu-chi/NutPhieu';
import { useHopPhieu } from '@/components/thu-chi/useHopPhieu';
import { useThuChiNut } from '@/hooks/thu-chi/useThuChiNut';
import { suyTrangThai } from '@/lib/thuChi/hopDong';
import { isCommissionReasonValid, COMMISSION_REASON_MESSAGE } from '@/lib/commissionAudit';
import { buildVietQRImageUrl, matchRecipientBankCode, RECIPIENT_BANKS } from '@/lib/vietqrDeeplink';
import { ChungTuThanhToan } from './ChungTuThanhToan';
import { useIncomeExpenseSupplements } from '@/hooks/income-expenses/supplements';
import { formatSupplementAuthor } from '@/lib/incomeExpenseSupplement';
import { ContractLifecycleBand } from './ContractLifecycleBand';
import { RentSupportReconciliationPanel } from '@/components/contracts/RentSupportReconciliationPanel';
import { SettlementVoucherDetails } from './SettlementVoucherDetails';
import { LoadingState } from '@/components/loading/LoadingState';
import { mocNgayNghiepVu, type LaneSubject } from '@/lib/contractLifecycle';
import { vnTodayISO } from '@/lib/vnDate';
import {
  KIND_LABEL, STATUS_STYLE, fmtMoney, fmtNgay, isBlocker,
  DAU_CAN_BO_SUNG, DAU_DA_BO_SUNG, type SettlementRow, type ViewStatus,
} from '@/lib/contractSettlement';
import type { useSettlementActions } from '@/hooks/useSettlementActions';
import { NHAN_VUONG_MAC } from './nhan';
import type { ModalReadState } from './modalReadState';
import { voucherFailureMessage } from '@/lib/voucherFeedback';

type Actions = ReturnType<typeof useSettlementActions>;

interface Props {
  row: SettlementRow;
  view: ViewStatus;
  actions: Actions;
  onClose: () => void;
  onRetrySources?: () => void;
}

/** Khoá idempotency của một lệnh; giữ lại khi thử lại lệnh chưa rõ kết quả. */
const khoaMoi = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `cs-${Math.random().toString(36).slice(2)}`;

/**
 * Tên ngân hàng ĐÃ CHUẨN HOÁ theo danh mục dùng chung (`RECIPIENT_BANKS`), tức
 * `shortName` — y hệt giá trị form Thu chi lưu vào `receive_bank_name`.
 *
 * ⚠ Không nhận diện được thì TRẢ LẠI NGUYÊN CHUỖI CŨ, không trả rỗng. Dữ liệu
 * nhiều năm có đủ kiểu ("NH TMCP SO 1 CN Q7"); xoá trắng nó là lặng lẽ làm mất
 * thông tin duy nhất người dùng có để đối chiếu và chọn lại.
 */
function chuanHoaNganHang(tho: string | null | undefined): string {
  const s = (tho ?? '').trim();
  if (!s) return '';
  const code = matchRecipientBankCode(s);
  return RECIPIENT_BANKS.find((b) => b.code === code)?.shortName ?? s;
}

export function SettlementLifecycleModal(props: Props) {
  // Chữ đang gõ và lệnh đang chạy chỉ thuộc một phiếu. Đổi phiếu tạo phiên
  // mới; completion của phiên đã unmount không được đóng/cập nhật phiên mới.
  return <SettlementLifecycleModalContent key={props.row.voucherId} {...props} />;
}

function SettlementLifecycleModalContent({ row, view, actions, onClose, onRetrySources }: Props) {
  const kha = actions.availabilityOf(row);
  const [lifecycleReadState, setLifecycleReadState] = useState<ModalReadState>('loading');
  const [basisReadState, setBasisReadState] = useState<ModalReadState>('loading');
  const nguonDoiChieu = [
    row.validationState ?? 'ready',
    ...(row.organizationId && row.contractId ? [lifecycleReadState] : []),
    basisReadState,
  ];
  const coNguonLoi = nguonDoiChieu.includes('error');
  /**
   * Vai của lane đích lấy từ ĐÚNG loại phiếu. `row.kind` có thể là 'unknown'
   * (phiếu thủ công chưa nhận được loại) — khi đó lane mang nhãn trung tính,
   * KHÔNG được mặc định thành "Hợp đồng của phiếu hoàn".
   */
  const vaiLane: LaneSubject = { kind: 'voucher', voucherKind: row.kind };
  /**
   * Mốc ngày NGHIỆP VỤ của hồ sơ: ngày phiếu. Bản lùi dùng `vnTodayISO`, KHÔNG
   * dùng `new Date().toISOString()` — bản UTC trả HÔM QUA trong khoảng
   * 00:00–07:00 giờ Việt Nam.
   */
  const businessDate = mocNgayNghiepVu(row.eventDate, vnTodayISO());
  const [lyDo, setLyDo] = useState('');
  const [loiLyDo, setLoiLyDo] = useState<string | null>(null);
  const lyDoRef = useRef<HTMLTextAreaElement>(null);
  const maxLyDo = 5000 - (row.supplementPending ? DAU_DA_BO_SUNG : DAU_CAN_BO_SUNG).length - 1;
  const [nguoiNhan, setNguoiNhan] = useState(row.recipientName ?? '');
  /**
   * Ngân hàng lưu theo `shortName` như form Thu chi, prefill từ giá trị ĐANG CÓ
   * đã chuẩn hoá. Bản cũ khởi tạo RỖNG rồi suy ra "đã sửa" từ `!== ''`, nên
   * phiếu vốn đã có ngân hàng mở lên là lập tức bị coi như vừa sửa.
   */
  const [nganHang, setNganHang] = useState(() => chuanHoaNganHang(row.bankName));
  const [soTk, setSoTk] = useState(row.bankAccount ?? '');
  const [loiLuu, setLoiLuu] = useState<string | null>(null);
  const [dangLuuNhan, setDangLuuNhan] = useState(false);
  const [recipientReason, setRecipientReason] = useState('');
  const isCommission = row.kind === 'commission' || row.kind === 'bonus' || row.commissionKind === 'broker' || row.commissionKind === 'sale';
  /** URL ảnh QR tải hỏng; so theo URL nên đổi tài khoản là tự hết lỗi cũ. */
  const [qrHong, setQrHong] = useState<string | null>(null);
  /** Đổi để React dựng lại <img> — thử lại mà KHÔNG bịa thêm tham số vào URL. */
  const [lanQR, setLanQR] = useState(0);
  const lenhBoSung = useRef<{ command: string; idempotencyKey: string } | null>(null);
  const [dangGhiChu, setDangGhiChu] = useState(false);
  const dangGhiChuRef = useRef(false);

  // ── Nút tiền: trạng thái và lý do khoá do máy chủ trả lời, hộp là hộp của trang Thu chi ──
  const idHoi = useMemo(() => [row.voucherId], [row.voucherId]);
  const hoiNut = useThuChiNut(idHoi);
  const hopPhieu = useHopPhieu();

  /** Mọi kết quả await phải còn thuộc phiên phiếu đang mở. */
  const phieuHienTai = useRef(row.voucherId);
  phieuHienTai.current = row.voucherId;
  const conSong = useRef(true);
  useEffect(() => {
    conSong.current = true;
    return () => { conSong.current = false; };
  }, []);
  /** Kết quả về sau khi đóng modal hoặc đã đổi phiếu thì BỎ, không gắn lung tung. */
  const conDungPhieu = useCallback(
    (id: string) => conSong.current && phieuHienTai.current === id,
    [],
  );
  const supplements = useIncomeExpenseSupplements(row.voucherId, true);

  /**
   * THÔNG TIN NHẬN TIỀN ĐÃ LƯU — nguồn DUY NHẤT dựng QR và là mốc so "đã sửa".
   *
   * ĐỌC THẲNG TỪ `row`, tức từ bản vừa đọc lại của server. KHÔNG có ảnh chụp
   * client nào xen vào: `editRecipient` đã `await lamMoi()` trước khi resolve
   * (`useSettlementActions.ts`), nên tới nhịp lưu-xong thì `row` đã là bản mới,
   * và máy chủ chuẩn hoá khác thứ vừa gõ thì lệch lộ ra ngay là "đang sửa, chưa lưu".
   */
  const nhanTien = useMemo(() => ({
    ten: (row.recipientName ?? '').trim(),
    nganHang: chuanHoaNganHang(row.bankName),
    soTk: (row.bankAccount ?? '').trim(),
  }), [row.recipientName, row.bankName, row.bankAccount]);

  /**
   * "Đã sửa" = LỆCH SO VỚI BẢN ĐÃ LƯU ĐÃ CHUẨN HOÁ, không phải "ô ngân hàng
   * khác rỗng". Nhờ vậy phiếu vốn có sẵn ngân hàng — kể cả viết là
   * "VIETTINBANK" — mở lên không tự nhận là vừa bị sửa. Phiếu không sửa được ở
   * đây thì không có gì đang dở.
   */
  const doiNguoiNhan = kha.editRecipient && (
    nguoiNhan.trim() !== nhanTien.ten
    || nganHang.trim() !== nhanTien.nganHang
    || soTk.trim() !== nhanTien.soTk);

  /** Chuỗi ngân hàng đang giữ nhưng danh mục chung không nhận ra. */
  const nganHangLa = nganHang.trim();
  const nganHangCu = nganHangLa !== '' && !matchRecipientBankCode(nganHangLa);

  /**
   * Ảnh VietQR THẬT, quét được — không phải ô mô phỏng như bản demo thiết kế.
   * Hiện QR giả trên app thật là mời người ta quét nhầm, nên thiếu dữ kiện thì
   * nói thẳng là chưa dựng được QR và thiếu ĐÚNG thứ gì.
   */
  const qr = useMemo(() => {
    const code = matchRecipientBankCode(nhanTien.nganHang);
    const bin = RECIPIENT_BANKS.find((b) => b.code === code)?.bin;
    if (!bin || !nhanTien.soTk) return null;
    return buildVietQRImageUrl({
      bin, accountNumber: nhanTien.soTk, amount: row.amount,
      note: row.voucherCode ?? undefined, accountName: nhanTien.ten || undefined,
    });
  }, [nhanTien, row.amount, row.voucherCode]);

  const thieuChoQR = useMemo(() => {
    const thieu: string[] = [];
    if (!nhanTien.nganHang) thieu.push('chưa có ngân hàng');
    else if (!matchRecipientBankCode(nhanTien.nganHang)) {
      thieu.push(`ngân hàng đang lưu là “${nhanTien.nganHang}” — không khớp danh mục, chọn lại ở ô Ngân hàng`);
    }
    if (!nhanTien.soTk) thieu.push('chưa có số tài khoản');
    return thieu.join(' · ');
  }, [nhanTien]);

  /**
   * Chỉ phiếu Chưa chi mới hiện QR. Phiếu đã chi, đã huỷ hay ghi nhận nội bộ mà
   * vẫn treo QR là mời chuyển khoản lần hai cho một khoản đã xong.
   */
  const chuaChi = view === 'review' || view === 'unpaid';

  /**
   * Dropdown ngân hàng đi portal RIÊNG của Radix, là ANH EM của `.cs-scrim`
   * chứ không nằm trong nó. Radix chép z-index tính được của content lên bọc
   * ngoài — cũng là 50, bằng đúng `.cs-scrim`, nên hiện tại nó chỉ nổi lên trên
   * nhờ THỨ TỰ DOM. Lớp `cs-modal-mo` ghim việc đó thành luật (xem CSS), và chỉ
   * sống đúng lúc hộp thoại này mở.
   */
  useEffect(() => {
    document.body.classList.add('cs-modal-mo');
    return () => { document.body.classList.remove('cs-modal-mo'); };
  }, []);

  const st = STATUS_STYLE[view];
  /** Vướng mắc đáng xem lại trước khi chi. Chỉ nhắc, không khoá nút. */
  const vuongMac = row.issues.filter(isBlocker);

  /**
   * PATCH THƯA: chỉ gửi khoá ĐÃ ĐỔI, và không gửi `p_items` — server giữ nguyên
   * các dòng hạng mục. Ngân hàng chỉ viết khi người dùng chọn cái khác: chữ cũ
   * viết lệch chuẩn ("VIETTINBANK") vẫn ra đúng BIN nên không có lý do gì để
   * lặng lẽ viết đè lên dữ liệu thật của phiếu.
   */
  const dangLuuRef = useRef(false);
  const luuNhanTien = async () => {
    // `dangLuuNhan` chỉ đổi sau một vòng render nên hai cú bấm trong CÙNG vòng
    // vẫn lọt — ref chặn ngay.
    if (dangLuuRef.current) return;
    const id = row.voucherId;
    const ten = nguoiNhan.trim();
    const nh = nganHang.trim();
    const tk = soTk.trim();

    const patch: Parameters<Actions['editRecipient']>[0] = { voucherId: id };
    if (ten !== nhanTien.ten) patch.payerName = ten || null;
    if (nh !== nhanTien.nganHang) patch.bankName = nh || null;
    if (tk !== nhanTien.soTk) patch.bankAccount = tk || null;
    if (Object.keys(patch).length === 1) return;
    if (isCommission && !isCommissionReasonValid(recipientReason)) { setLoiLuu(COMMISSION_REASON_MESSAGE); return; }
    if (isCommission) patch.reason = recipientReason.trim();

    dangLuuRef.current = true;
    setDangLuuNhan(true);
    setLoiLuu(null);
    try {
      // `editRecipient` chỉ resolve SAU `lamMoi()`, nên khi tới đây `row` đã
      // được đọc lại. Không chụp lại giá trị client ở đây — xem `nhanTien`.
      await actions.editRecipient(patch);
    } catch (e) {
      // Phiếu đổi giữa chừng thì kết quả này KHÔNG được gắn sang phiếu mới.
      if (conDungPhieu(id)) setLoiLuu(voucherFailureMessage(e, 'lưu thông tin người nhận'));
    } finally {
      dangLuuRef.current = false;
      if (conDungPhieu(id)) setDangLuuNhan(false);
    }
  };

  /** Gửi yêu cầu bổ sung, hoặc báo đã bổ sung xong nếu phiếu đang có yêu cầu. */
  const guiGhiChu = async () => {
    if (dangGhiChuRef.current || actions.isBusy) return;
    const xong = row.supplementPending;
    const noiDung = lyDo.trim();
    if (!noiDung || noiDung.length > maxLyDo) {
      setLoiLyDo(noiDung ? `Lý do được nhập tối đa ${maxLyDo} ký tự. Hãy rút ngắn nội dung.` : 'Nhập lý do bổ sung thông tin cho phiếu.');
      lyDoRef.current?.focus();
      return;
    }
    setLoiLyDo(null);
    const id = row.voucherId;
    const command = JSON.stringify([id, xong ? 'done' : 'request', noiDung]);
    // Thử lại đúng nội dung cũ thì giữ khoá để máy chủ không ghi hai dòng; lệnh khác lấy khoá mới.
    if (lenhBoSung.current?.command !== command) lenhBoSung.current = { command, idempotencyKey: khoaMoi() };
    const lenh = lenhBoSung.current;
    dangGhiChuRef.current = true;
    setDangGhiChu(true);
    try {
      await (xong ? actions.markSupplementDone : actions.requestSupplement)({ voucherId: id, noiDung, idempotencyKey: lenh.idempotencyKey });
      if (!conDungPhieu(id)) return;
      lenhBoSung.current = null;
      setLyDo((hienTai) => hienTai.trim() === noiDung ? '' : hienTai);
      await supplements.refetch();
    } catch (error) {
      if (conDungPhieu(id)) setLoiLyDo(voucherFailureMessage(error, 'gửi ghi chú bổ sung'));
    } finally {
      dangGhiChuRef.current = false;
      if (conDungPhieu(id)) setDangGhiChu(false);
    }
  };

  // ⚠ PHẢI dựng qua portal ra document.body.
  //
  // `.tt-stage` của trang Thanh toán là `position: fixed; z-index: 0` — tức một
  // STACKING CONTEXT. Modal nằm trong đó thì z-index bao nhiêu cũng chỉ có tác
  // dụng BÊN TRONG context ấy. Đã dính thật khi thử tay: nút trong modal bị
  // `.ptt-m-ovrow` của khung điện thoại chắn pointer event. Đừng chữa bằng cách
  // nâng z-index — nâng bao nhiêu cũng vô ích.
  //
  // Hộp Chi / Hoàn tác / Huỷ đứng NGOÀI `.cs-scrim`: sự kiện bấm của React nổi theo
  // cây component, đặt bên trong thì bấm trong hộp là đóng luôn hồ sơ này.
  return <>{createPortal(
    <div className="cs-scrim" onClick={onClose}>
      <div className="cs-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>

        {/* ── Đầu phiếu ──────────────────────────────────────────────────── */}
        <div className="cs-m-head">
          <div style={{ minWidth: 0 }}>
            <div className="cs-m-code">
              <MoPhieu voucherId={row.voucherId} className="cs-linkbtn">{row.voucherCode ?? 'Mở phiếu'}</MoPhieu>
              {' · '}{row.contractNumber ?? 'Chưa gắn hợp đồng'}
            </div>
            <h2 className="cs-m-title">
              {KIND_LABEL[row.kind]} <span className="sl">/</span>{' '}
              <span className="mono">{row.buildingName} · {row.roomName ?? '—'}</span>
            </h2>
            <div className="cs-m-meta">
              <span className="cs-tag" style={{ background: st.bg, color: st.fg }}>{st.nhan}</span>
              <span>Khách: <b>{row.customerName}</b></span>
              {/* `nhanTien` chứ không phải `row`: lưu tên mới xong mà đầu phiếu
                  còn in tên cũ là hai chỗ trên CÙNG màn nói hai điều khác nhau. */}
              <span>Người nhận: <b>{nhanTien.ten || '—'}</b></span>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start', flexShrink: 0 }}>
            <div className="cs-m-amt">
              <div className="cap">Số tiền trên phiếu</div>
              <div className="val">{fmtMoney(row.amount)}</div>
            </div>
            <button type="button" className="cs-x" onClick={onClose} aria-label="Đóng">×</button>
          </div>
        </div>

        {/* ⚠ `ghiChuHoan` CHỈ dành cho phiếu hoàn. Bản cũ gắn nó cho mọi loại
            nên phiếu hoa hồng cũng hiện "Còn hoàn: <số hoa hồng>" — lấy số hoa
            hồng dán nhãn hoàn, đúng thứ plan §3.2 cấm. Dải tự bỏ qua nếu loại
            không phải hoàn, nhưng không truyền vẫn là rõ ràng hơn. */}
        <ContractLifecycleBand
          onReadStateChange={setLifecycleReadState}
          organizationId={row.organizationId}
          roomId={row.roomId}
          contractId={row.contractId}
          subject={vaiLane}
          businessDate={businessDate}
          sourceLabel="Phiếu đang xem"
          sourceText={`${row.voucherCode ?? 'Chưa có mã'} · ${KIND_LABEL[row.kind]}`}
          ghiChuHoan={row.kind === 'refund' ? {
            text: view === 'paid' ? `Đã hoàn: ${fmtMoney(row.amount)}` : `Còn hoàn: ${fmtMoney(row.amount)}`,
            mau: view === 'paid' ? 'var(--c-paid)' : 'var(--c-partial)',
          } : null}
        />

        {row.organizationId && row.contractId && <RentSupportReconciliationPanel
          organizationId={row.organizationId} contractId={row.contractId} voucherId={row.voucherId}
        />}
        {/* ── Hai cột ────────────────────────────────────────────────────── */}
        <div className="cs-body">
          <div className="cs-notes">
            <SettlementVoucherDetails row={row} onReadStateChange={setBasisReadState} />

            <h3 style={{ marginTop: 16 }}>Lịch sử bổ sung</h3>
            {supplements.isLoading ? (
              <LoadingState label="lịch sử bổ sung" rows={2} />
            ) : supplements.isError ? (
              <div className="cs-note-s" style={{ color: 'var(--c-unpaid)' }}>
                Không đọc được ghi chú bổ sung. Chưa kết luận được là phiếu không có yêu cầu nào.
              </div>
            ) : (supplements.data ?? []).length === 0 ? (
              <div className="cs-note-s">Chưa có ghi chú bổ sung nào.</div>
            ) : (
              (supplements.data ?? []).map((s) => (
                <div key={s.id} className="cs-log">
                  <div style={{ whiteSpace: 'pre-line' }}>{s.note}</div>
                  <span>{formatSupplementAuthor(s)}</span>
                </div>
              ))
            )}
          </div>

          {/* ── Cột phải ─────────────────────────────────────────────────── */}
          <div className="cs-side">
            <div>
              <h4>Người nhận tiền</h4>
              {kha.editRecipient ? (
                <div style={{ display: 'grid', gap: 7 }}>
                  <input className="cs-in" value={nguoiNhan} placeholder="Tên người nhận"
                    onChange={(e) => setNguoiNhan(e.target.value)} />
                  {/* DÙNG NGUYÊN `BankSelect` của Thu chi: gõ-để-tìm theo tên,
                      tên không dấu và alias trên CÙNG một danh mục VietQR. Không
                      dựng danh mục thứ hai — hai danh mục là hai sự thật. */}
                  <BankSelect className="cs-in cs-bank" value={nganHang} onChange={setNganHang} />
                  {nganHangCu && (
                    <div className="cs-note-s" style={{ color: 'var(--c-partial)' }}>
                      Ngân hàng đang lưu: “{nganHangLa}” — không khớp danh mục, chọn lại trong ô
                      trên để dựng được QR. Chưa chọn thì chuỗi cũ vẫn được giữ nguyên.
                    </div>
                  )}
                  <input className="cs-in mono" value={soTk} placeholder="Số tài khoản"
                    onChange={(e) => setSoTk(e.target.value)} />
                  {/* Nút chỉ hiện khi CÓ THỨ ĐỂ LƯU — so với bản đã lưu đã chuẩn
                      hoá, không phải "ô ngân hàng khác rỗng". */}
                  {doiNguoiNhan && isCommission && <CommissionReasonField id="settlement-recipient-reason" value={recipientReason} onChange={setRecipientReason} label="Lý do đổi thông tin nhận hoa hồng" />}
                  {doiNguoiNhan && (
                    <button type="button" className="cs-btn primary sm"
                      disabled={actions.isBusy || dangLuuNhan}
                      onClick={() => { void luuNhanTien(); }}>
                      {dangLuuNhan ? 'Đang lưu…' : 'Lưu thông tin nhận tiền'}
                    </button>
                  )}
                  {/* ⚠ Phải kèm `doiNguoiNhan`. `loiLuu` chỉ bị dọn khi lưu lần nữa
                      hoặc đổi phiếu; người dùng gõ lại đúng giá trị cũ thì không
                      còn gì chưa lưu, để dòng đỏ đứng đó là nói sai. */}
                  {loiLuu && doiNguoiNhan && (
                    <div className="cs-note-s" style={{ color: 'var(--c-unpaid)' }}>
                      {loiLuu} Thông tin vừa gõ vẫn còn đây. Tải lại phiếu để đối chiếu trước khi chi.
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <div className="cs-side-kv"><span className="k">Tên</span><span>{nhanTien.ten || '—'}</span></div>
                  <div className="cs-side-kv"><span className="k">Ngân hàng</span><span>{nhanTien.nganHang || '—'}</span></div>
                  <div className="cs-side-kv">
                    <span className="k">Số tài khoản</span>
                    <span style={{ fontFamily: 'var(--mono)' }}>{nhanTien.soTk || '—'}</span>
                  </div>
                  {chuaChi && row.approvalStatus === 'UNAPPROVED' && (
                    <div className="cs-note-s" style={{ marginTop: 6 }}>Cần quyền sửa phiếu thu chi để đổi thông tin này.</div>
                  )}
                </>
              )}

              {/* ── QR chuyển khoản ──────────────────────────────────────────
                  Nguồn dữ kiện là `nhanTien` — bản ĐÃ LƯU, không phải draft. */}
              {chuaChi && (
                <div style={{ marginTop: 10 }}>
                  {doiNguoiNhan ? (
                    <div className="cs-note-s" style={{ color: 'var(--c-partial)' }}>
                      Thông tin nhận tiền đang sửa và <b>chưa lưu</b>. QR cũ thuộc về tài khoản cũ
                      nên đã tạm gỡ — lưu xong mới dựng lại QR đúng tài khoản.
                    </div>
                  ) : qr ? (
                    qrHong === qr ? (
                      <div className="cs-qr">
                        <div className="cs-note-s" style={{ color: 'var(--c-unpaid)' }}>
                          Không tải được ảnh QR. Mạng hoặc dịch vụ VietQR đang lỗi — số tài khoản
                          bên trên vẫn dùng để chuyển tay được.
                        </div>
                        <button type="button" className="cs-btn sm" style={{ marginTop: 6 }}
                          onClick={() => { setQrHong(null); setLanQR((n) => n + 1); }}>
                          Thử lại ảnh QR
                        </button>
                      </div>
                    ) : (
                      <div className="cs-qr">
                        {/* `key` đổi là React dựng lại thẻ ảnh ⇒ tải lại, mà URL
                            giữ NGUYÊN — không nhét tham số lạ vào một URL tiền. */}
                        <img key={lanQR} src={qr} onError={() => setQrHong(qr)}
                          alt={`VietQR chuyển khoản cho ${nhanTien.ten || 'người nhận'}`} />
                        <div className="cs-note-s">
                          QR chuyển khoản · {nhanTien.ten || '—'} · {nhanTien.nganHang}
                          {' · '}<span style={{ fontFamily: 'var(--mono)' }}>{nhanTien.soTk}</span>
                        </div>
                      </div>
                    )
                  ) : (
                    <div className="cs-note-s">Chưa dựng được QR: {thieuChoQR}.</div>
                  )}
                </div>
              )}
            </div>

            <div>
              <h4>Chứng từ thanh toán</h4>
              {view === 'paid' && (
                <div className="cs-proof" style={{ marginBottom: 8 }}>
                  <div>{row.bookName ?? 'Sổ không rõ'}</div>
                  <div className="val">{fmtMoney(row.amount)}</div>
                  {/* Không đọc được bút toán thì NÓI RA, đừng in "Chi ngày —"
                      để người xem tưởng phiếu thiếu ngày. */}
                  <div>
                    {row.postedOn
                      ? `Chi ngày ${fmtNgay(row.postedOn)}`
                      : 'Chưa rõ ngày chi: phiếu ở sổ quỹ bạn không giữ, hoặc là phiếu cũ'}
                  </div>
                </div>
              )}
              <ChungTuThanhToan attachments={row.attachments} />
              {row.hasAttachment && chuaChi && (
                <div className="cs-note-s" style={{ marginTop: 6, color: 'var(--brand)' }}>
                  Đã có ảnh nên phiếu không còn vướng thông tin thanh toán.
                </div>
              )}
            </div>

            {/* ── Nút ──────────────────────────────────────────────────── */}
            <div className="cs-acts">
              {coNguonLoi && chuaChi && (
                <div className="cs-warnbox" role="status">
                  Chưa đọc đủ căn cứ của phiếu. Kiểm tra lại trước khi chi.
                  {row.validationState === 'error' && onRetrySources && (
                    <button type="button" className="cs-btn sm" onClick={onRetrySources}>Thử lại dữ liệu phiếu</button>
                  )}
                </div>
              )}
              {chuaChi && vuongMac.length > 0 && (
                <div className="cs-warnbox">
                  Cần rà soát trước khi chi: {vuongMac.map((i) => NHAN_VUONG_MAC.vuong[i].nhan).join(' · ')}.
                </div>
              )}
              {view === 'noncash' && (
                <div className="cs-cancelbox">Phiếu ghi nhận nội bộ. Tiền không ra từ sổ quỹ.</div>
              )}
              {view === 'cancelled' && <div className="cs-cancelbox">Phiếu đã huỷ.</div>}

              {/* Số tài khoản đang sửa dở thì chưa cho chi: QR và hộp Chi đều theo bản ĐÃ LƯU,
                  chi lúc này là chi vào tài khoản cũ. */}
              {doiNguoiNhan || dangLuuNhan ? (
                <div className="cs-warnbox">
                  Thông tin nhận tiền đang sửa và chưa lưu. Bấm <b>Lưu thông tin nhận tiền</b> rồi mới chi.
                </div>
              ) : (
                <NutPhieu voucherId={row.voucherId} organizationId={row.organizationId}
                  trangThai={suyTrangThai({ type: 'EXPENSE', approval_status: row.approvalStatus, posting_status: row.postingStatus, posting_mode: row.postingMode })}
                  hoi={hoiNut} hop={hopPhieu}
                  className="cs-nut" chiClassName="cs-btn primary" huyClassName="cs-btn sm" lyDoClassName="cs-note-s" />
              )}

              {(kha.requestSupplement || kha.markSupplementDone) && (
                <>
                  <textarea ref={lyDoRef} aria-label={row.supplementPending ? 'Đã bổ sung gì' : 'Cần bổ sung gì'} aria-invalid={!!loiLyDo} aria-describedby="settlement-reason-message"
                    className={`cs-ta ${loiLyDo ? 'loi' : ''}`} rows={2} value={lyDo}
                    onChange={(e) => { setLyDo(e.target.value); setLoiLyDo(null); }}
                    placeholder={row.supplementPending ? 'Đã bổ sung gì…' : 'Cần bổ sung gì…'} />
                  {loiLyDo && <p id="settlement-reason-message" className="cs-note-s" style={{ color: 'var(--c-unpaid)' }}>{loiLyDo}</p>}
                  <button type="button" className="cs-btn sm" disabled={actions.isBusy || dangGhiChu || !lyDo.trim()}
                    onClick={() => { void guiGhiChu(); }}>
                    {row.supplementPending ? 'Đã bổ sung' : 'Cần bổ sung'}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="cs-m-foot">
          Chỉ chi đúng phiếu đang mở. Hợp đồng trong dòng thời gian dùng để đối chiếu.
        </div>
      </div>

    </div>,
    document.body,
  )}{hopPhieu.hop}</>;
}
