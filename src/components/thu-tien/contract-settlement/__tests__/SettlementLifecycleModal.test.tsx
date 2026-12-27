// @vitest-environment jsdom
// =============================================================================
// SettlementLifecycleModal — hồ sơ một khoản chi.
//
// Chi, Hoàn tác, Huỷ là hộp của trang Thu chi: ở đây chỉ kiểm việc NỐI DÂY (đúng
// phiếu, đúng việc, bấm trong hộp không đóng hồ sơ). Luật bên trong hộp đã có bộ
// kiểm riêng ở income-expenses và thu-chi.
//
// Giả lập: câu trả lời của máy chủ về nút, hộp thu chi, ghi chú bổ sung, hai khối
// đọc căn cứ. Phần còn lại là modal thật.
// =============================================================================

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({
  lifecycleState: 'ready',
  basisState: 'ready',
  /** Câu trả lời của máy chủ cho phiếu đang hỏi. */
  nut: {} as Record<string, unknown>,
  hoiId: [] as string[],
}));

vi.mock('@/hooks/thu-chi/useThuChiNut', () => ({
  useThuChiNut: (ids: string[]) => {
    H.hoiId = ids;
    return { data: Object.fromEntries(ids.map((id) => [id, H.nut])), isError: false, isFetching: false, refetch: vi.fn() };
  },
}));
vi.mock('@/components/thu-chi/HopPhieu', () => ({
  default: ({ viec, voucherId, onClose }: { viec: string; voucherId: string; onClose: () => void }) => (
    <div data-testid="hop" data-viec={viec} data-phieu={voucherId}><button type="button" onClick={onClose}>Đóng hộp</button></div>
  ),
}));
vi.mock('@/hooks/income-expenses/supplements', () => ({
  useIncomeExpenseSupplements: () => ({
    data: [], isLoading: false, isError: false, refetch: vi.fn(),
  }),
}));
vi.mock('@/hooks/useSignedUrl', () => ({ useSignedUrl: (v: string) => v }));
vi.mock('@/components/ui/attachment-lightbox', () => ({
  AttachmentLightbox: ({ attachments, index }: { attachments: string[]; index: number | null }) => (
    <div data-testid="lightbox" data-mo={index === null ? '' : attachments[index] ?? ''} />
  ),
}));
vi.mock('@/components/contracts/RentSupportReconciliationPanel', () => ({ RentSupportReconciliationPanel: () => null }));
vi.mock('../ContractLifecycleBand', async () => {
  const { useEffect } = await import('react');
  return { ContractLifecycleBand: ({ onReadStateChange }: { onReadStateChange?: (s: string) => void }) => {
    const state = H.lifecycleState;
    useEffect(() => { onReadStateChange?.(state); }, [onReadStateChange, state]);
    return <div data-testid="dai" />;
  } };
});
vi.mock('../SettlementVoucherDetails', async () => {
  const { useEffect } = await import('react');
  return { SettlementVoucherDetails: ({ onReadStateChange }: { onReadStateChange?: (s: string) => void }) => {
    const state = H.basisState;
    useEffect(() => { onReadStateChange?.(state); }, [onReadStateChange, state]);
    return <div data-testid="can-cu" />;
  } };
});

import { SettlementLifecycleModal } from '../SettlementLifecycleModal';
import { viewStatusOf, type SettlementRow } from '@/lib/contractSettlement';
import type { useSettlementActions } from '@/hooks/useSettlementActions';

type Actions = ReturnType<typeof useSettlementActions>;

// ── Định danh: UUID, KHÔNG BAO GIỜ mã phiếu (production có mã trùng) ────────
const ORG = '0a0a0a0a-0000-4000-8000-000000000001';
const TOA = '0b0b0b0b-0000-4000-8000-000000000001';
const PHONG = '0b0b0b0b-0000-4000-8000-000000000401';
const HD = '0c0c0c0c-0000-4000-8000-000000000001';
const V_A = '0f0f0f0f-0000-4000-8000-00000000000a';
const V_B = '0f0f0f0f-0000-4000-8000-00000000000b';
const ANH_1 = 'https://kho.test/bien-lai-1.png';
const ANH_2 = 'https://kho.test/bien-lai-2.png';
const TIEN = 3_076_000;

const phieu = (over: Partial<SettlementRow> = {}): SettlementRow => ({
  key: `refund:${V_A}`, kind: 'refund', kindSource: 'system_source', kindConflict: false,
  voucherId: V_A, voucherCode: 'PC2609095', contractId: HD, contractNumber: 'HĐT-401/32PVC',
  terminationId: null, roomId: PHONG, buildingName: '32PVC', roomName: '401',
  customerName: 'Nguyễn Văn A', recipientName: 'Nguyễn Văn A', amount: TIEN,
  notes: null, systemSource: 'termination.refund', commissionKind: null,
  basis: { kind: 'not-applicable' }, status: 'unpaid',
  approvalStatus: 'UNAPPROVED', postingStatus: 'UNPOSTED', postingMode: 'CASHBOOK',
  bankAccount: '0123456789', attachments: [ANH_1], hasAttachment: true,
  bankName: 'Vietcombank', eventDate: '2026-09-05', origin: 'contract',
  eventLabel: 'Thanh lý', postedOn: null, bookName: null, issues: [],
  supplementPending: false, reviewState: null, reviewVersion: 0,
  approvalVersion: 1, postingVersion: 0, organizationId: ORG, buildingId: TOA,
  ...over,
});
const DA_CHI: Partial<SettlementRow> = { status: 'paid', approvalStatus: 'APPROVED', postingStatus: 'POSTED', postedOn: '2026-09-06', bookName: 'Sổ tiền mặt' };

type Kha = ReturnType<Actions['availabilityOf']>;

const dungActions = (kha: Partial<Kha> = {}): Actions => ({
  availabilityOf: () => ({ editRecipient: false, requestSupplement: false, markSupplementDone: false, ...kha }),
  editRecipient: vi.fn().mockResolvedValue(undefined),
  requestSupplement: vi.fn().mockResolvedValue(undefined),
  markSupplementDone: vi.fn().mockResolvedValue(undefined),
  isBusy: false,
});

interface Man {
  actions: Actions;
  dong: ReturnType<typeof vi.fn>;
  thuLai: ReturnType<typeof vi.fn>;
  doiPhieu: (row: SettlementRow) => void;
  unmount: () => void;
}

function dungMan(row: SettlementRow, kha: Partial<Kha> = {}): Man {
  const actions = dungActions(kha);
  const dong = vi.fn();
  const thuLai = vi.fn();
  const khung = (r: SettlementRow) => (
    <MemoryRouter>
      <SettlementLifecycleModal row={r} view={viewStatusOf(r)} actions={actions} onClose={dong} onRetrySources={thuLai} />
    </MemoryRouter>
  );
  const { rerender, unmount } = render(khung(row));
  return { actions, dong, thuLai, unmount, doiPhieu: (r) => rerender(khung(r)) };
}

const nut = (name: RegExp | string) => screen.queryByRole('button', { name }) as HTMLButtonElement | null;
const chuTrenMan = () => (document.body.textContent ?? '');

/**
 * `BankSelect` → `SearchableSelect` → Radix Popover + cmdk. Ba API trình duyệt
 * dưới đây jsdom KHÔNG có; thiếu chúng thì dropdown ném ngay lúc mở, không phải
 * lỗi của màn này. Cùng bộ vá với `AddressCascadingDropdowns.test.tsx`.
 */
beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  Object.defineProperty(Element.prototype, 'hasPointerCapture', { value: () => false });
  Object.defineProperty(Element.prototype, 'setPointerCapture', { value: () => undefined });
  Object.defineProperty(Element.prototype, 'releasePointerCapture', { value: () => undefined });
  Object.defineProperty(Element.prototype, 'scrollIntoView', { value: () => undefined });
});

const NUT_CHUA_CHI = {
  state: 'CHUA_CHI', pay: { allowed: true, reason: null, lockedCashbookId: null, hasImage: true },
  undo: { allowed: false, reason: null }, cancel: { allowed: true, reason: null, mode: null, effects: [] }, warnings: [],
};
const NUT_DA_CHI = { ...NUT_CHUA_CHI, state: 'DA_CHI', pay: { ...NUT_CHUA_CHI.pay, allowed: false }, undo: { allowed: true, reason: null } };

beforeEach(() => {
  H.lifecycleState = 'ready';
  H.basisState = 'ready';
  H.nut = NUT_CHUA_CHI;
  H.hoiId = [];
});
afterEach(cleanup);

describe('nút tiền — hộp của trang Thu chi, đúng phiếu đang mở', () => {
  it('Chưa chi: một nút Chi và một nút Huỷ; bấm trong hộp không đóng hồ sơ', async () => {
    const man = dungMan(phieu());
    expect(H.hoiId).toEqual([V_A]);
    expect(nut('Hoàn tác')).toBeNull();
    expect(chuTrenMan()).not.toMatch(/[Dd]uyệt/);

    fireEvent.click(nut('Chi')!);
    const hop = await screen.findByTestId('hop');
    expect(hop.dataset).toMatchObject({ viec: 'CHI', phieu: V_A });
    fireEvent.click(nut('Đóng hộp')!);
    expect(screen.queryByTestId('hop')).toBeNull();
    expect(man.dong).not.toHaveBeenCalled();

    fireEvent.click(nut('Huỷ')!);
    expect((await screen.findByTestId('hop')).dataset).toMatchObject({ viec: 'HUY', phieu: V_A });
  });

  it('Đã chi: có Hoàn tác, không mời chi lần nữa', async () => {
    H.nut = NUT_DA_CHI;
    dungMan(phieu(DA_CHI));
    expect(nut('Chi')).toBeNull();
    expect(chuTrenMan()).toContain('Chi ngày 06/09/2026');
    fireEvent.click(nut('Hoàn tác')!);
    expect((await screen.findByTestId('hop')).dataset).toMatchObject({ viec: 'HOAN_TAC', phieu: V_A });
  });

  it('phiếu đã hoàn tác về lại Chưa chi nên chi lại được', () => {
    dungMan(phieu({ approvalStatus: 'APPROVED', postingStatus: 'REVERSED' }));
    expect(nut('Chi')!.disabled).toBe(false);
  });

  it('không chi được thì hiện nguyên lý do của máy chủ', () => {
    H.nut = { ...NUT_CHUA_CHI, pay: { ...NUT_CHUA_CHI.pay, allowed: false, reason: 'Hoa hồng này trả qua lương. Tiền ra theo phiếu lương nên không chi riêng.' } };
    dungMan(phieu({ kind: 'commission' }));
    expect(nut('Chi')!.disabled).toBe(true);
    expect(chuTrenMan()).toContain('Hoa hồng này trả qua lương. Tiền ra theo phiếu lương nên không chi riêng.');
  });

  it('còn vướng mắc hoặc chưa đọc đủ căn cứ thì nhắc, KHÔNG khoá Chi', () => {
    H.basisState = 'error';
    const man = dungMan(phieu({ validationState: 'error', issues: ['AMOUNT_MISMATCH', 'OLD_PERIOD'] }));
    expect(chuTrenMan()).toContain('Cần rà soát trước khi chi: Lệch căn cứ.');
    expect(chuTrenMan()).toContain('Chưa đọc đủ căn cứ của phiếu.');
    expect(nut('Chi')!.disabled).toBe(false);
    fireEvent.click(nut('Thử lại dữ liệu phiếu')!);
    expect(man.thuLai).toHaveBeenCalledOnce();
  });

  it('mã phiếu mở thẳng phiếu ở trang Thu chi', () => {
    dungMan(phieu());
    expect(screen.getByRole('link', { name: 'PC2609095' }).getAttribute('href')).toBe(`/income-expense/voucher/${V_A}`);
  });

  it('ảnh trên phiếu: khử trùng, bấm phóng to đúng ảnh', () => {
    dungMan(phieu({ attachments: [ANH_1, ANH_2, ANH_2] }));
    const anh = [...document.querySelectorAll('.cs-anh')] as HTMLElement[];
    expect(anh).toHaveLength(2);
    fireEvent.click(anh[1]);
    expect(screen.getByTestId('lightbox').dataset.mo).toBe(ANH_2);
  });
});

describe('ghi chú bổ sung — lệnh của đúng hồ sơ', () => {
  const oYeuCau = () => screen.getByPlaceholderText('Cần bổ sung gì…') as HTMLTextAreaElement;
  const gui = (chu: string) => { fireEvent.change(oYeuCau(), { target: { value: chu } }); fireEvent.click(nut('Cần bổ sung')!); };

  it('quá dài thì báo tại ô, giữ chữ đang gõ, không gửi', async () => {
    const man = dungMan(phieu(), { requestSupplement: true });
    gui('x'.repeat(5000));
    await waitFor(() => expect(oYeuCau().getAttribute('aria-invalid')).toBe('true'));
    expect(document.activeElement).toBe(oYeuCau());
    expect(oYeuCau().value).toHaveLength(5000);
    expect(screen.getByText(/Lý do được nhập tối đa/)).toBeTruthy();
    expect(man.actions.requestSupplement).not.toHaveBeenCalled();
    gui('Thiếu chứng từ khoản chi');
    await waitFor(() => expect(man.actions.requestSupplement).toHaveBeenCalledOnce());
  });

  it('yêu cầu bổ sung rồi báo đã bổ sung trong cùng hồ sơ là hai lệnh có hai khoá', async () => {
    const man = dungMan(phieu(), { requestSupplement: true, markSupplementDone: true });
    gui('Bổ sung ảnh chuyển khoản');
    await waitFor(() => expect(man.actions.requestSupplement).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(oYeuCau().value).toBe(''));
    man.doiPhieu(phieu({ supplementPending: true, issues: ['SUPPLEMENT_PENDING'] }));
    fireEvent.change(screen.getByPlaceholderText('Đã bổ sung gì…'), { target: { value: 'Đã đối chiếu ảnh' } });
    fireEvent.click(nut('Đã bổ sung')!);
    await waitFor(() => expect(man.actions.markSupplementDone).toHaveBeenCalledTimes(1));
    const request = vi.mocked(man.actions.requestSupplement).mock.calls[0][0];
    const done = vi.mocked(man.actions.markSupplementDone).mock.calls[0][0];
    expect(done.voucherId).toBe(V_A);
    expect(done.idempotencyKey).not.toBe(request.idempotencyKey);
  });

  it('mất phản hồi giữ khoá khi thử lại cùng nội dung, đổi nội dung tạo lệnh mới', async () => {
    const man = dungMan(phieu(), { requestSupplement: true });
    const request = vi.mocked(man.actions.requestSupplement);
    request.mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce(new Error('timeout'));
    const lan = async (n: number, chu: string) => {
      gui(chu);
      await waitFor(() => expect(request).toHaveBeenCalledTimes(n));
      await act(async () => { await Promise.resolve(); });
    };
    await lan(1, 'Thiếu biên lai');
    await lan(2, 'Thiếu biên lai');
    expect(request.mock.calls[1][0]).toEqual(request.mock.calls[0][0]);
    await lan(3, 'Thiếu số tài khoản');
    expect(request.mock.calls[2][0].idempotencyKey).not.toBe(request.mock.calls[1][0].idempotencyKey);
  });

  it('bấm hai lần liền chỉ gửi một lần', async () => {
    const man = dungMan(phieu(), { requestSupplement: true });
    let xong!: () => void;
    vi.mocked(man.actions.requestSupplement).mockImplementation(() => new Promise<void>((r) => { xong = r; }));
    fireEvent.change(oYeuCau(), { target: { value: 'Thiếu biên lai' } });
    const n = nut('Cần bổ sung')!;
    fireEvent.click(n);
    fireEvent.click(n);
    expect(man.actions.requestSupplement).toHaveBeenCalledOnce();
    await act(async () => { xong(); });
  });

  it('phiếu A về muộn không xoá chữ đang gõ ở phiếu B; phiếu B có khoá lệnh mới', async () => {
    const man = dungMan(phieu(), { requestSupplement: true });
    let finish!: () => void;
    const request = vi.mocked(man.actions.requestSupplement);
    request.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    gui('Thiếu biên lai');
    man.doiPhieu(phieu({ voucherId: V_B, key: `refund:${V_B}` }));
    expect(oYeuCau().value).toBe('');
    fireEvent.change(oYeuCau(), { target: { value: 'Thiếu biên lai' } });
    await act(async () => { finish(); });
    expect(oYeuCau().value).toBe('Thiếu biên lai');
    fireEvent.click(nut('Cần bổ sung')!);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(request.mock.calls[1][0].voucherId).toBe(V_B);
    expect(request.mock.calls[1][0].idempotencyKey).not.toBe(request.mock.calls[0][0].idempotencyKey);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// T4 — ngân hàng có tìm kiếm, lưu nhất quán và QR
//
// Hai lỗi đang sửa:
// 1. Ô ngân hàng là input chữ tự do và khởi tạo RỖNG, trong khi Thu chi đã có
//    `BankSelect` gõ-để-tìm trên danh mục VietQR dùng chung. Vì khởi tạo rỗng,
//    "đã sửa" bị suy ra từ `nganHang.trim() !== ''` — phiếu có sẵn ngân hàng
//    mở lên là đã coi như sửa.
// 2. Chi trong lúc số tài khoản vừa gõ còn chưa lưu là chi vào tài khoản cũ, nên
//    chưa lưu thì không có nút Chi.
//
// ⚠ Định danh phiếu là (UUID, organization_id). Mã phiếu KHÔNG phải định danh:
// production có nhiều phiếu trùng mã.
// ═══════════════════════════════════════════════════════════════════════════

const SUA_DUOC: Partial<Kha> = { editRecipient: true };
const STK_MOI = '999888777';

const oTen = () => screen.getByPlaceholderText('Tên người nhận') as HTMLInputElement;
const oStk = () => screen.getByPlaceholderText('Số tài khoản') as HTMLInputElement;
const oBank = () => screen.getByRole('combobox', { name: 'Ngân hàng người nhận' }) as HTMLButtonElement;
const moBank = () => { fireEvent.click(oBank()); };
const oTim = () => screen.getByPlaceholderText('Gõ tên ngân hàng...') as HTMLInputElement;
const timBank = (s: string) => fireEvent.change(oTim(), { target: { value: s } });
const nutLuu = () =>
  screen.queryByRole('button', { name: /Lưu thông tin nhận tiền/ }) as HTMLButtonElement | null;
const anhQR = () => document.querySelector('.cs-qr img') as HTMLImageElement | null;
const srcQR = () => anhQR()?.getAttribute('src') ?? null;
const nutChi = () => nut('Chi');

/**
 * BẢN ĐỌC LẠI CỦA SERVER sau một lần lưu — cha đẩy `row` mới xuống.
 *
 * ⚠ Phải gọi tay ở mọi bài lưu-thành-công, và đó là CHỦ Ý. `editRecipient` chỉ
 * resolve SAU `await lamMoi()` (`useSettlementActions.ts`), nên ở đời thật lúc
 * lời hứa đó về thì `row` đã là bản mới. Modal KHÔNG còn giữ ảnh chụp giá trị
 * vừa gõ để lấp vào khoảng giữa: ảnh chụp ấy không sớm hơn được nhịp nào (vì
 * refetch đã xong trước), nó chỉ CHE mất chuyện server ghi khác thứ client gửi.
 * Bắt bài kiểm dựng đúng thứ tự thật là cách duy nhất để lệch đó lộ ra.
 */
const docLai = (man: Man, over: Partial<SettlementRow>) => man.doiPhieu(phieu(over));

describe('T4 — chọn ngân hàng, lưu và QR', () => {
  // ── Prefill: chuẩn hoá qua danh mục chung, KHÔNG coi là đã sửa ────────────

  it('phiếu đã có ngân hàng nhận diện được: prefill shortName và KHÔNG tự coi là đã sửa', () => {
    dungMan(phieu(), SUA_DUOC);

    expect(oBank().textContent).toContain('Vietcombank');
    expect(nutLuu()).toBeNull();                      // chưa đụng gì ⇒ không có gì để lưu
    expect(nutChi()?.disabled).toBe(false);                  // và không bị chặn chi
  });

  it('chữ cũ viết khác chuẩn vẫn là CÙNG ngân hàng, mở lên không thành "đã sửa"', () => {
    dungMan(phieu({ bankName: 'VIETTINBANK' }), SUA_DUOC);

    expect(oBank().textContent).toContain('VietinBank');
    expect(nutLuu()).toBeNull();
  });

  it('dữ liệu cũ không nhận diện được thì GIỮ NGUYÊN trên màn để người dùng chọn lại', () => {
    dungMan(phieu({ bankName: 'NH TMCP SO 1 CN Q7' }), SUA_DUOC);

    // Không âm thầm xoá trắng: chuỗi cũ phải đọc được ở đâu đó trên màn.
    expect(chuTrenMan()).toContain('NH TMCP SO 1 CN Q7');
    expect(nutLuu()).toBeNull();                      // giữ nguyên ≠ đã sửa
    expect(anhQR()).toBeNull();
    expect(chuTrenMan()).toMatch(/không khớp danh mục/i);
  });

  it('phiếu không có ngân hàng: chỉ đường bổ sung, không dựng QR, không coi là đã sửa', () => {
    dungMan(phieu({ bankName: null }), SUA_DUOC);

    expect(nutLuu()).toBeNull();
    expect(anhQR()).toBeNull();
    expect(chuTrenMan()).toMatch(/chưa có ngân hàng/i);
  });

  it('thiếu số tài khoản thì nói đúng thứ còn thiếu, không đổ lỗi cho ngân hàng', () => {
    dungMan(phieu({ bankAccount: null }), SUA_DUOC);

    expect(anhQR()).toBeNull();
    expect(chuTrenMan()).toMatch(/chưa có số tài khoản/i);
  });

  // ── Sửa xong mà chưa lưu thì chưa có nút Chi ──────────────────────────────

  it('sửa thông tin nhận tiền: chưa lưu thì không chi được, và lưu patch THƯA', async () => {
    const man = dungMan(phieu(), SUA_DUOC);
    fireEvent.change(oStk(), { target: { value: STK_MOI } });

    expect(nutLuu()).not.toBeNull();
    expect(nutChi()).toBeNull();
    expect(chuTrenMan()).toContain('rồi mới chi');

    fireEvent.click(nutLuu()!);
    await waitFor(() => expect(man.actions.editRecipient).toHaveBeenCalledTimes(1));
    // Chỉ gửi khoá ĐÃ ĐỔI: tên và ngân hàng không đụng tới thì không có trong patch.
    expect((man.actions.editRecipient as ReturnType<typeof vi.fn>).mock.calls[0][0])
      .toEqual({ voucherId: V_A, bankAccount: STK_MOI });

    docLai(man, { bankAccount: STK_MOI });
    expect(nutLuu()).toBeNull();
    expect(nutChi()?.disabled).toBe(false);
  });

  it('lưu xong mới dựng QR, và QR mang đúng BIN/STK/tên/số tiền/mã phiếu ĐÃ LƯU', async () => {
    const man = dungMan(phieu(), SUA_DUOC);
    const cu = srcQR();
    expect(cu).toContain('970436-0123456789');

    fireEvent.change(oStk(), { target: { value: STK_MOI } });
    expect(anhQR()).toBeNull();                       // chưa lưu ⇒ không có QR nào

    fireEvent.click(nutLuu()!);
    await waitFor(() => expect(man.actions.editRecipient).toHaveBeenCalledTimes(1));
    docLai(man, { bankAccount: STK_MOI });
    await waitFor(() => expect(anhQR()).not.toBeNull());

    // `sanitizeTransferText` của VietQR bỏ dấu + hạ chữ thường — giữ nguyên
    // hành vi đó, đây là hàm dùng chung đã có bộ kiểm riêng.
    const moi = srcQR()!;
    expect(moi).toContain(`970436-${STK_MOI}`);
    expect(moi).toContain(`amount=${TIEN}`);
    expect(moi).toContain('addInfo=pc2609095');
    expect(moi).toContain('accountName=nguyen+van+a');

    // Một lượt refetch nữa với CÙNG dữ liệu: QR giữ nguyên, không lại thành "đã sửa".
    docLai(man, { bankAccount: STK_MOI });
    expect(srcQR()).toBe(moi);
    expect(nutLuu()).toBeNull();
  });

  /**
   * ⚠ BÀI GHIM VIỆC BỎ ẢNH CHỤP CLIENT.
   *
   * RPC/trigger có thể ghi KHÁC thứ gửi lên (chuẩn hoá, cắt bớt). Bản cũ giữ
   * `daLuu` — ảnh chụp giá trị người dùng vừa gõ — và ưu tiên nó cho tới khi
   * đổi phiếu hoặc đóng modal, nên QR và khối chỉ-đọc in con số CLIENT trong
   * khi phiếu thật giữ con số khác, và màn hình không bao giờ tự sửa lại.
   *
   * Đây KHÔNG phải ca ghi đè liên phiên (plan §7 miễn ca đó) — chỉ có MỘT phiên,
   * và lệch sinh ra ngay trong chính lượt ghi của phiên ấy.
   */
  it('server ghi KHÁC thứ vừa gõ: không dựng QR theo bản client, màn hình tự lộ ra là chưa khớp', async () => {
    const man = dungMan(phieu(), SUA_DUOC);
    const GO_THUA = `${STK_MOI}0000`;

    fireEvent.change(oStk(), { target: { value: GO_THUA } });
    fireEvent.click(nutLuu()!);
    await waitFor(() => expect(man.actions.editRecipient).toHaveBeenCalledTimes(1));

    // Phiếu thật chỉ giữ 999888777. Màn phải theo con số ĐÓ.
    docLai(man, { bankAccount: STK_MOI });

    expect(anhQR()).toBeNull();                       // KHÔNG dựng QR theo bản client
    expect(chuTrenMan()).toMatch(/chưa lưu/i);        // và nói thẳng là chưa khớp
    expect(nutChi()).toBeNull();
    // Thứ người dùng gõ vẫn còn nguyên để họ đối chiếu rồi sửa — không bị nuốt.
    expect(oStk().value).toBe(GO_THUA);
  });

  it('mở lại phiếu từ đầu vẫn ra đúng QR đã lưu', () => {
    dungMan(phieu({ bankAccount: STK_MOI, bankName: 'VIETTINBANK' }), SUA_DUOC);
    expect(srcQR()).toContain(`970415-${STK_MOI}`);
  });

  it('lưu lỗi thì giữ nguyên form, nói lỗi, và vẫn chưa cho chi', async () => {
    const man = dungMan(phieu(), SUA_DUOC);
    (man.actions.editRecipient as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error('permission denied for function'));

    fireEvent.change(oStk(), { target: { value: STK_MOI } });
    fireEvent.click(nutLuu()!);
    await waitFor(() => expect(chuTrenMan()).toMatch(/Không đủ quyền/));
    expect(chuTrenMan()).not.toMatch(/permission denied for function/);

    expect(oStk().value).toBe(STK_MOI);               // không nuốt mất thứ vừa gõ
    expect(nutLuu()).not.toBeNull();
    expect(anhQR()).toBeNull();
    expect(nutChi()).toBeNull();
  });

  /**
   * Lưu hỏng rồi người dùng BỎ CUỘC, gõ lại đúng số cũ. Lúc đó draft = bản đã
   * lưu ⇒ hàng rào tiền tự mở đúng (không có gì chưa lưu cả), QR cũ về.
   *
   * ⚠ Câu lỗi phải TẮT THEO. Nó chỉ bị dọn khi lưu lần nữa hoặc đổi phiếu, nên
   * nếu để lại thì dòng đỏ đứng ngay cạnh nút Chi vừa hiện lại, và nói sai.
   */
  it('lưu hỏng rồi gõ lại đúng số cũ: hết chặn thì câu lỗi cũng phải tắt theo', async () => {
    const man = dungMan(phieu(), SUA_DUOC);
    (man.actions.editRecipient as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error('permission denied for function'));

    fireEvent.change(oStk(), { target: { value: STK_MOI } });
    fireEvent.click(nutLuu()!);
    await waitFor(() => expect(chuTrenMan()).toMatch(/Không đủ quyền/));
    expect(chuTrenMan()).toMatch(/Tải lại phiếu để đối chiếu trước khi chi/);

    // Gõ lại nguyên số cũ của phiếu.
    fireEvent.change(oStk(), { target: { value: '0123456789' } });

    expect(nutLuu()).toBeNull();                      // không còn gì để lưu
    expect(nutChi()?.disabled).toBe(false);           // nút Chi trở lại
    expect(srcQR()).toContain('970436-0123456789');   // QR cũ về
    expect(chuTrenMan()).not.toMatch(/Tải lại phiếu để đối chiếu trước khi chi/);
    expect(chuTrenMan()).not.toMatch(/permission denied for function/);
  });

  it('bấm Lưu hai lần chỉ ghi MỘT lần', async () => {
    const man = dungMan(phieu(), SUA_DUOC);
    let xong: () => void = () => {};
    (man.actions.editRecipient as ReturnType<typeof vi.fn>)
      .mockImplementation(() => new Promise<void>((r) => { xong = r; }));

    fireEvent.change(oStk(), { target: { value: STK_MOI } });
    const nut = nutLuu()!;
    fireEvent.click(nut);
    fireEvent.click(nut);
    await act(async () => { await Promise.resolve(); });

    expect(man.actions.editRecipient).toHaveBeenCalledTimes(1);
    await act(async () => { xong(); });
  });

  it('phiếu Cần rà soát vì thiếu tài khoản: lưu xong là dựng được QR ngay', async () => {
    const thieu: Partial<SettlementRow> = { bankAccount: null, issues: ['MISSING_PAYMENT_INFO'], hasAttachment: false, attachments: [] };
    const man = dungMan(phieu(thieu), SUA_DUOC);
    expect(anhQR()).toBeNull();
    fireEvent.change(oStk(), { target: { value: STK_MOI } });
    fireEvent.click(nutLuu()!);
    await waitFor(() => expect(man.actions.editRecipient).toHaveBeenCalledWith({ voucherId: V_A, bankAccount: STK_MOI }));
    docLai(man, { ...thieu, bankAccount: STK_MOI });
    await waitFor(() => expect(srcQR()).toContain(`970436-${STK_MOI}`));
  });

  it('hoa hồng: đổi người nhận phải có lý do', async () => {
    const man = dungMan(phieu({ kind: 'commission', commissionKind: 'broker' }), SUA_DUOC);
    fireEvent.change(oTen(), { target: { value: 'Môi giới khác' } });
    fireEvent.click(nutLuu()!);
    expect(man.actions.editRecipient).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Lý do đổi thông tin nhận hoa hồng/), { target: { value: 'Khách đổi người nhận tiền' } });
    fireEvent.click(nutLuu()!);
    await waitFor(() => expect(man.actions.editRecipient).toHaveBeenCalledWith({ voucherId: V_A, payerName: 'Môi giới khác', reason: 'Khách đổi người nhận tiền' }));
  });

  // ── Tên dễ nhầm ───────────────────────────────────────────────────────────

  it('các tên dễ nhầm ra đúng ngân hàng và đúng BIN', () => {
    for (const [tho, ten, bin] of [
      ['VIETTINBANK', 'VietinBank', '970415'],
      ['Vietcombank', 'Vietcombank', '970436'],
      ['MB', 'MB Bank', '970422'],
      ['SACOMBANK CN Q7', 'Sacombank', '970403'],
      ['Timo by Ban Viet Bank', 'Timo', '963388'],
      ['BVBank', 'BVBank (Bản Việt)', '970454'],
    ] as const) {
      dungMan(phieu({ bankName: tho }), SUA_DUOC);
      expect(oBank().textContent, tho).toContain(ten);
      expect(srcQR(), tho).toContain(`${bin}-0123456789`);
      cleanup();
    }
  });

  // ── Ảnh QR hỏng ───────────────────────────────────────────────────────────

  it('ảnh QR tải lỗi có trạng thái lỗi và nút thử lại', async () => {
    dungMan(phieu(), SUA_DUOC);
    fireEvent.error(anhQR()!);

    await waitFor(() => expect(chuTrenMan()).toMatch(/Không tải được ảnh QR/i));
    expect(anhQR()).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Thử lại ảnh QR/ }));
    await waitFor(() => expect(anhQR()).not.toBeNull());
    expect(srcQR()).toContain('970436-0123456789');
  });

  // ── Ranh giới với các đợt trước ───────────────────────────────────────────

  it('lớp nâng z-index cho dropdown chỉ sống đúng lúc hộp thoại mở', () => {
    const man = dungMan(phieu(), SUA_DUOC);
    expect(document.body.classList.contains('cs-modal-mo')).toBe(true);
    man.unmount();
    expect(document.body.classList.contains('cs-modal-mo')).toBe(false);
  });

  it('phiếu ĐÃ CHI không mời chuyển khoản lần nữa', () => {
    H.nut = NUT_DA_CHI;
    dungMan(phieu(DA_CHI));
    expect(anhQR()).toBeNull();
  });

  it('đổi sang phiếu khác thì draft người nhận KHÔNG theo sang phiếu mới', async () => {
    const man = dungMan(phieu(), SUA_DUOC);
    fireEvent.change(oStk(), { target: { value: STK_MOI } });
    expect(nutLuu()).not.toBeNull();

    man.doiPhieu(phieu({
      key: `refund:${V_B}`, voucherId: V_B, voucherCode: 'PC2609096',
      bankAccount: '111222333', bankName: 'Sacombank', recipientName: 'Trần Thị B',
    }));

    expect(oStk().value).toBe('111222333');
    expect(oTen().value).toBe('Trần Thị B');
    expect(oBank().textContent).toContain('Sacombank');
    expect(nutLuu()).toBeNull();
    expect(srcQR()).toContain('970403-111222333');

    fireEvent.click(nutChi()!);
    expect((await screen.findByTestId('hop')).dataset.phieu).toBe(V_B);
  });

  /**
   * ⚠⚠ BÀI DUY NHẤT MỞ DROPDOWN THẬT — VÀ PHẢI LUÔN LÀ BÀI CUỐI FILE ⚠⚠
   *
   * Đo thật trên chính kho này (22/09/2026): mở popover Radix + cmdk với 54
   * option trong jsdom để lại thứ gì đó không dọn được — THÂN bài chỉ tốn
   * ~110 ms, nhưng thời gian vitest tính cho bài đó và cho MỌI bài chạy sau nó
   * tăng dần: lần mở 1 ≈ 1,6 s · lần 2 ≈ 11 s · lần 3 ≈ 16 s, và một bài KHÔNG
   * hề mở dropdown chạy sau ba lần đó cũng mất 18 s. DOM sạch sau `cleanup()`
   * (3 node, body rỗng) nên đây không phải rò node DOM.
   *
   * Vì thế: gộp mọi thứ cần dropdown thật vào ĐÚNG một bài, đặt cuối file để
   * không bài nào khác phải trả giá, và cho hạn giờ riêng. Thêm một bài mở
   * dropdown nữa là kéo cả file vào vùng hay đỏ giả vì quá 5 giây.
   *
   * Không hạ xuống mock: đây là chỗ DUY NHẤT chứng minh dropdown dùng chung
   * thật sự dựng ra ngoài modal, tìm được theo alias, chọn được bằng chuột và
   * bàn phím, không đóng modal, và ghi xuống đúng `shortName`.
   *
   * KHÔNG chứng minh được ở đây (jsdom không có bố cục thật): dropdown có bị
   * che/cắt không, và bề ngang điện thoại. Phải kiểm bằng trình duyệt thật.
   */
  it('dropdown thật: portal ngoài modal, tìm theo alias, chuột và bàn phím, không đóng modal', async () => {
    const man = dungMan(phieu({ bankName: null }), SUA_DUOC);

    // ── Lượt 1: chuột ────────────────────────────────────────────────────
    moBank();
    const modal = document.querySelector('.cs-modal') as HTMLElement;
    // Portal THẬT: nội dung không nằm trong modal nên không bị `overflow` cắt.
    expect(modal.contains(oTim())).toBe(false);
    // GHIM BỘ CHỌN CSS nâng z-index của dropdown (contract-settlement.css).
    // Radix chèn thêm một <div> giữa `body` và thẻ bọc popper, nên luật phải là
    // bộ chọn hậu duệ; viết thành con trực tiếp là luật chết không ai hay.
    expect(document.querySelector('body.cs-modal-mo [data-radix-popper-content-wrapper]'))
      .not.toBeNull();
    // Alias không dấu: "viettin" là lỗi chính tả phổ biến của VietinBank trong
    // dữ liệu thật — không được ra Vietcombank.
    timBank('viettin');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['VietinBank']);

    fireEvent.click(screen.getByRole('option', { name: 'VietinBank' }));
    expect(man.dong).not.toHaveBeenCalled();           // chọn option KHÔNG đóng modal
    expect(document.querySelector('.cs-modal')).not.toBeNull();
    expect(oBank().textContent).toContain('VietinBank');

    // Giá trị lưu là shortName của danh mục chung ⇒ QR ra đúng BIN VietinBank.
    fireEvent.click(nutLuu()!);
    await waitFor(() => expect(man.actions.editRecipient).toHaveBeenCalledTimes(1));
    expect((man.actions.editRecipient as ReturnType<typeof vi.fn>).mock.calls[0][0])
      .toEqual({ voucherId: V_A, bankName: 'VietinBank' });
    docLai(man, { bankName: 'VietinBank' });
    await waitFor(() => expect(srcQR()).toContain('970415-0123456789'));

    // ── Lượt 2: bàn phím ─────────────────────────────────────────────────
    moBank();
    timBank('viet');
    const ds = screen.getAllByRole('option').map((o) => o.textContent ?? '');
    expect(ds.length).toBeGreaterThan(1);
    fireEvent.keyDown(oTim(), { key: 'ArrowDown' });
    fireEvent.keyDown(oTim(), { key: 'Enter' });
    expect(oBank().textContent).toContain(ds[1]);      // mũi tên xuống đổi được lựa chọn
    expect(man.dong).not.toHaveBeenCalled();
  }, 120_000);
});
