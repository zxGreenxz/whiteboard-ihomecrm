/* eslint-disable react-refresh/only-export-components -- khung giả cho test, không phải mã giao diện */
// Máy chủ giả cho các bài nghiệm thu giao diện kho vật tư: giữ phiếu, việc, cài đặt trong bộ nhớ và trả lời như
// các hàm material_*_v1. Màn hình chạy với hook và phần tính THẬT; chỉ biên mạng, quyền, AI, thông báo là giả.
import { useState, useSyncExternalStore, type ReactElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { configure, fireEvent, render, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import type { MaterialSearchPickerProps } from '@/components/materials/flow/MaterialSearchPicker';
import type { VoucherReceiptDialogProps } from '@/components/materials/flow/VoucherReceiptDialog';
import type { MaterialAiBatch, MaterialVoucherAi } from '@/hooks/materials/useMaterialVoucherAi';
import { materialAiKey } from '@/lib/materials/aiRead';
import { MaterialFlowConflictError } from '@/lib/materials/flowError';
import type { InboxRequest } from '@/lib/materials/flowApi';
import { duLieu, quyetDinh } from '@/lib/materials/__tests__/mauKhoVatTu';
import type {
  FlowDecideInput, FlowJob, FlowVoucher, JobAnswerInput, JobAnswerResult, MaterialAiReading, MaterialFlowInbox,
  MaterialFlowSettings, ReceiveVoucherInput, ReceiveVoucherResult,
} from '@/types/materialFlow';

// Máy đang chạy nhiều bộ test cùng lúc nên lần nạp lười đầu tiên có thể mất vài giây.
configure({ asyncUtilTimeout: 15_000 });
vi.setConfig({ testTimeout: 60_000 });

interface ThongBao {
  loai: string;
  chu: string;
  moTa: string;
  nut: { label: string; onClick: () => void } | null;
}

const macDinh = () => ({
  phieu: [] as FlowVoucher[],
  viec: [] as FlowJob[],
  danhMuc: duLieu(),
  caiDat: {
    organization_id: 'cty-1', start_date: '2026-12-31', voucher_type_ids: ['loai-nuoc'], job_type_ids: ['loai-sua'], is_default: false,
  } as MaterialFlowSettings,
  quyen: { ready: true, canView: true, canCreate: true, canEdit: true, canDelete: true },
  /** Mọi lời gọi đã nhận, theo thứ tự. */
  goi: {
    doc: [] as InboxRequest[],
    nhap: [] as ReceiveVoucherInput[],
    go: [] as Array<{ voucherId: string; purchaseId: string }>,
    viec: [] as JobAnswerInput[],
    quyet: [] as FlowDecideInput[],
    caiDat: [] as Array<Omit<MaterialFlowSettings, 'is_default'>>,
    /** Mã các phiếu đã bật đọc bằng AI. */
    docAi: [] as string[],
  },
  /** Câu lỗi cho các lần đọc danh sách kế tiếp. */
  loiDoc: [] as string[],
  /** Câu lỗi cho các lần đọc danh mục kế tiếp. */
  loiDanhMuc: [] as string[],
  /** Lỗi cho các lần ghi kế tiếp; chuỗi rỗng là lần đó ghi được. */
  loiGhi: [] as Array<string | Error>,
  /** Lần ghi kế tiếp đã vào máy chủ nhưng phản hồi bị mất: màn hình chỉ thấy câu này. */
  loiSauGhi: [] as string[],
  /** Số mục máy chủ còn mà không gửi về vì quá giới hạn mỗi nhóm. */
  conThem: { voucher_new: 0, voucher_waiting: 0, voucher_issue: 0, jobs: 0 },
  thongBao: [] as ThongBao[],
});

export const mayChu = macDinh();

const daGhi = new Map<string, ReceiveVoucherResult>();
const nghe = new Set<() => void>();
const ai = new Map<string, MaterialVoucherAi>();
const khongAi: MaterialVoucherAi = { status: 'off', reading: null, error: null, retry: () => undefined };
const aiDaLuu = new Map<string, MaterialVoucherAi>();
let loDoc: MaterialAiBatch = { running: false, done: 0, total: 0, failed: 0, error: null, start: () => undefined, stop: () => undefined };
let cua: { cho: Promise<void>; mo: () => void } | null = null;
let soPhieuNhap = 0;

/** Gọi trong `beforeEach`: về trạng thái trống, xoá mọi lời gọi đã ghi. */
export function datLaiMayChu(): void {
  Object.assign(mayChu, macDinh());
  daGhi.clear();
  ai.clear();
  aiDaLuu.clear();
  loDoc = { running: false, done: 0, total: 0, failed: 0, error: null, start: vi.fn(), stop: vi.fn() };
  cua = null;
  soPhieuNhap = 0;
}

/** Từ giờ mọi lời gọi ghi đứng chờ tới khi gọi hàm trả về. */
export function giuCuaGhi(): () => void {
  let mo = () => undefined as void;
  const cho = new Promise<void>(xong => { mo = xong; });
  cua = { cho, mo };
  return () => { cua = null; mo(); };
}

async function ghi<T>(viecLam: () => T): Promise<T> {
  await (cua?.cho ?? Promise.resolve());
  const loi = mayChu.loiGhi.shift();
  if (loi) throw typeof loi === 'string' ? new Error(loi) : loi;
  const ketQua = viecLam();
  const mat = mayChu.loiSauGhi.shift();
  if (mat) throw new Error(mat);
  return ketQua;
}

const banSao = <T,>(gia: T): T => structuredClone(gia);
const canGhi = (p: FlowVoucher) => p.issue !== null || (p.eligible && !p.receipt && p.review?.state !== 'SKIP');
const viecCanGhi = (v: FlowJob) => v.eligible && !v.review?.state && v.used.length === 0;
const phieuThay = (id: string): FlowVoucher => {
  const thay = mayChu.phieu.find(p => p.id === id);
  if (!thay) throw new Error('Không tìm thấy phiếu chi.');
  return thay;
};

function traDanhSach(yeuCau: InboxRequest): MaterialFlowInbox {
  const cho = mayChu.phieu.filter(canGhi);
  const them = mayChu.conThem;
  const dem = {
    voucher_new: cho.filter(p => !p.issue && p.review?.state !== 'WAITING').length + them.voucher_new,
    voucher_waiting: cho.filter(p => !p.issue && p.review?.state === 'WAITING').length + them.voucher_waiting,
    voucher_issue: cho.filter(p => p.issue).length + them.voucher_issue,
    jobs: mayChu.viec.filter(viecCanGhi).length + them.jobs,
  };
  const tra = (vouchers: FlowVoucher[], jobs: FlowJob[]) => banSao({ settings: mayChu.caiDat, counts: dem, vouchers, jobs });
  if (yeuCau.limit === 0) return tra([], []);
  if (yeuCau.voucherIds) return tra(mayChu.phieu.filter(p => yeuCau.voucherIds?.includes(p.id)), []);
  if (yeuCau.jobIds) {
    const viec = mayChu.viec.filter(v => yeuCau.jobIds?.includes(v.id));
    return tra(mayChu.phieu.filter(p => viec.some(v => v.voucher_ids.includes(p.id))), viec);
  }
  return tra(cho, mayChu.viec.filter(viecCanGhi));
}

function nhapKho(input: ReceiveVoucherInput): ReceiveVoucherResult {
  const lanTruoc = daGhi.get(input.request_id);
  if (lanTruoc) return { ...lanTruoc, replayed: true };
  const p = phieuThay(input.voucher_id);
  if (input.expected_total !== p.total_amount) throw new Error('Phiếu chi vừa đổi số tiền. Tải lại rồi nhập.');
  if (input.expected_purchase_id !== (p.receipt?.purchase_id ?? null)) throw new Error('Phiếu chi này vừa được nhập kho ở máy khác.');
  const tong = input.lines.reduce((cong, dong) => cong + dong.line_total, 0) + input.outside_amount;
  if (tong !== p.total_amount) throw new Error('Tiền các món chưa khớp số tiền phiếu chi.');
  soPhieuNhap += 1;
  const purchase_id = p.receipt?.purchase_id ?? `pn-${soPhieuNhap}`;
  const code = p.receipt?.code ?? `PN-${soPhieuNhap}`;
  const mon = input.lines.map((dong, i) => ({
    dong,
    material_id: dong.material_id ?? `moi-${soPhieuNhap}-${i + 1}`,
    ten: mayChu.danhMuc.materials.find(m => m.id === dong.material_id)?.name ?? dong.new_material?.name ?? '',
    donVi: mayChu.danhMuc.materials.find(m => m.id === dong.material_id)?.unit ?? dong.new_material?.unit ?? 'cái',
  }));
  const ketQua: ReceiveVoucherResult = {
    voucher_id: p.id, purchase_id, purchase_code: code, replayed: false, replaced: !!p.receipt, line_count: mon.length,
    used: mon.flatMap(({ dong, material_id }) => dong.use ? [{
      usage_id: `px-${material_id}`, job_id: dong.use.target === 'JOB' ? dong.use.job_id : null, material_id,
      quantity: dong.use.quantity, added: dong.use.quantity,
    }] : []),
    created_materials: mon.filter(m => m.dong.new_material).map(m => ({ id: m.material_id, name: m.ten })),
  };
  p.receipt = {
    purchase_id, code, purchase_date: input.purchase_date, vendor_name: input.vendor_name, notes: input.notes,
    outside_amount: input.outside_amount, voucher_total: p.total_amount, created_by_name: 'Người Một', created_at: '2026-12-31T05:00:00Z',
    lines: mon.map(({ dong, material_id, ten, donVi }, i) => {
      const viec = dong.use?.target === 'JOB' ? dong.use.job_id : null;
      return {
        id: `dong-${i + 1}`, material_id, material_name: ten, unit: donVi, quantity: dong.quantity,
        unit_price: dong.line_total / dong.quantity, line_total: dong.line_total, source_text: dong.source_text,
        used_quantity: dong.use?.quantity ?? 0, used_added: dong.use?.quantity ?? 0, used_job_id: viec,
        used_job_title: p.jobs.find(j => j.id === viec)?.title ?? null, used_at_place: dong.use?.target === 'PLACE',
      };
    }),
  };
  p.review = null;
  p.issue = null;
  daGhi.set(input.request_id, ketQua);
  return ketQua;
}

const boVatTu = (dong: ReadonlyArray<{ material_id: string; quantity: number }>) =>
  JSON.stringify(dong.map(({ material_id, quantity }) => [material_id, quantity]).sort());

function traLoiViec(input: JobAnswerInput): JobAnswerResult {
  const v = mayChu.viec.find(x => x.id === input.job_id);
  if (!v) throw new Error('Không tìm thấy công việc.');
  const dangCo = boVatTu(v.used);
  if (input.expected_used && dangCo !== boVatTu(input.expected_used) && dangCo !== boVatTu(input.lines)) {
    throw new MaterialFlowConflictError('Vật tư của công việc vừa được người khác ghi. Tải lại rồi thử lại.');
  }
  const received = input.receive.map(nhapKho);
  v.used = input.lines.map(dong => {
    const mon = mayChu.danhMuc.materials.find(m => m.id === dong.material_id);
    return { material_id: dong.material_id, material_name: mon?.name ?? '', unit: mon?.unit ?? 'cái', quantity: dong.quantity };
  });
  return { job_id: v.id, usage_id: 'px-1', lines: input.lines.map(dong => ({ ...dong, unit_cost_at_usage: 0 })), received };
}

function quyetDinhMoi(input: FlowDecideInput): { changed: number } {
  const moi = quyetDinh({
    state: input.state, note: input.note ?? null, expected_on: input.expected_on ?? null, draft: input.draft ?? null, decided_by_name: 'Người Một',
  });
  for (const id of input.voucher_ids ?? []) {
    const p = phieuThay(id);
    p.review = { ...moi, ai: p.review?.ai ?? null, ai_key: p.review?.ai_key ?? null };
  }
  for (const v of mayChu.viec) if (input.job_ids?.includes(v.id)) v.review = input.state ? moi : null;
  return { changed: (input.voucher_ids ?? input.job_ids ?? []).length };
}

/** Thay `@/lib/materials/flowApi`. */
export const flowApiGia = {
  fetchMaterialFlowInbox: async (_congTy: string, yeuCau: InboxRequest = {}) => {
    mayChu.goi.doc.push(yeuCau);
    const loi = mayChu.loiDoc.shift();
    if (loi) throw new Error(loi);
    return traDanhSach(yeuCau);
  },
  fetchMaterialMatchData: async () => {
    const loi = mayChu.loiDanhMuc.shift();
    if (loi) throw new Error(loi);
    return banSao(mayChu.danhMuc);
  },
  receiveVoucher: (input: ReceiveVoucherInput) => { mayChu.goi.nhap.push(banSao(input)); return ghi(() => nhapKho(input)); },
  unreceiveVoucher: (voucherId: string, purchaseId: string) => {
    mayChu.goi.go.push({ voucherId, purchaseId });
    return ghi(() => {
      const p = phieuThay(voucherId);
      p.receipt = null;
      p.issue = null;
      if (p.approval_status === 'CANCELLED') p.eligible = false;
      return { voucher_id: voucherId, purchase_id: purchaseId, usage_removed: 0 };
    });
  },
  answerJobMaterials: (input: JobAnswerInput) => { mayChu.goi.viec.push(banSao(input)); return ghi(() => traLoiViec(input)); },
  decideMaterialFlow: (input: FlowDecideInput) => { mayChu.goi.quyet.push(banSao(input)); return ghi(() => quyetDinhMoi(input)); },
  saveMaterialAi: async () => undefined,
  saveMaterialFlowSettings: (input: Omit<MaterialFlowSettings, 'is_default'>) => {
    mayChu.goi.caiDat.push(banSao(input));
    return ghi(() => { mayChu.caiDat = { ...input, is_default: false }; return banSao(mayChu.caiDat); });
  },
};

/** Thay `@/contexts/OrganizationContext`. */
export const congTyGia = { useOrganization: () => ({ selectedOrganizationId: 'cty-1', isLoading: false }) };
/** Thay riêng `useMaterialFlowAccess`. */
export const quyenGia = () => mayChu.quyen;

const dangKy = (bao: () => void) => { nghe.add(bao); return () => { nghe.delete(bao); }; };
const baoDoi = () => { for (const bao of [...nghe]) bao(); };

/** Đặt trạng thái AI của một phiếu; gọi trong `act` khi màn hình đang mở. */
export function datAi(voucherId: string, thay: Partial<MaterialVoucherAi>): void {
  ai.set(voucherId, { ...khongAi, ...thay });
  baoDoi();
}
export function datLoDoc(thay: Partial<MaterialAiBatch>): void {
  loDoc = { ...loDoc, ...thay };
  baoDoi();
}
/** Như hook thật: chưa đặt gì thì dùng bản đọc đã lưu trên phiếu nếu còn đúng nội dung. */
function aiCua(voucher: FlowVoucher | null): MaterialVoucherAi {
  const dat = voucher ? ai.get(voucher.id) : undefined;
  const cu = voucher?.review;
  if (dat || !voucher || !cu?.ai || cu.ai_key !== materialAiKey(voucher)) return dat ?? khongAi;
  const khoa = `${voucher.id}:${cu.ai_key}`;
  const thay = aiDaLuu.get(khoa) ?? { ...khongAi, status: 'cached', reading: cu.ai };
  aiDaLuu.set(khoa, thay);
  return thay;
}
/** Thay `@/hooks/materials/useMaterialVoucherAi`. */
export const aiGia = {
  useMaterialVoucherAi: (voucher: FlowVoucher | null, _danhMuc?: unknown, tuyChon: { enabled?: boolean } = {}) => {
    const bat = tuyChon.enabled !== false;
    if (voucher && bat && !mayChu.goi.docAi.includes(voucher.id)) mayChu.goi.docAi.push(voucher.id);
    return useSyncExternalStore(dangKy, () => (bat ? aiCua(voucher) : khongAi));
  },
  useMaterialAiBatch: () => useSyncExternalStore(dangKy, () => loDoc),
};

const nhanThongBao = (loai: string) => (chu: unknown, tuyChon?: { description?: unknown; action?: ThongBao['nut'] }) => {
  mayChu.thongBao.push({ loai, chu: String(chu), moTa: String(tuyChon?.description ?? ''), nut: tuyChon?.action ?? null });
  return mayChu.thongBao.length;
};
/** Thay `sonner`. */
export const thongBaoGia = {
  toast: Object.assign(nhanThongBao('thuong'), {
    success: nhanThongBao('duoc'), error: nhanThongBao('loi'), info: nhanThongBao('tin'), warning: nhanThongBao('nhac'),
    message: nhanThongBao('thuong'), loading: nhanThongBao('cho'), dismiss: () => undefined,
  }),
  Toaster: () => null,
};

/** Gắn bản đọc AI còn đúng vào phiếu, như máy chủ đã lưu. */
export const daDoc = (p: FlowVoucher, banDoc: MaterialAiReading): FlowVoucher => ({
  ...p, review: quyetDinh({ ...p.review, ai: banDoc, ai_key: materialAiKey(p), ai_model: 'mau-1', ai_at: '2026-12-31T03:00:00Z' }),
});

export function hien(ui: ReactElement, duongDan = '/') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const boc = (con: ReactElement) => (
    <QueryClientProvider client={queryClient}><MemoryRouter initialEntries={[duongDan]}>{con}</MemoryRouter></QueryClientProvider>
  );
  const ket = render(boc(ui));
  return { ...ket, queryClient, doi: (con: ReactElement) => ket.rerender(boc(con)) };
}

/** Số trong ô tiền, bỏ dấu chấm và chữ đ. */
export const soTien = (khung: HTMLElement, nhan: string | RegExp): number =>
  Number((within(khung).getByLabelText(nhan) as HTMLInputElement).value.replace(/\D/g, ''));
export const go = (khung: HTMLElement, nhan: string | RegExp, chu: string): void => {
  const o = within(khung).getByLabelText(nhan);
  fireEvent.focus(o);
  fireEvent.change(o, { target: { value: chu } });
  fireEvent.blur(o);
};
/** Chữ đang chọn ở ô «Dùng cho». */
export const dungCho = (mon: HTMLElement): string => {
  const o = within(mon).getByLabelText('Dùng cho') as HTMLSelectElement;
  return o.selectedOptions[0]?.textContent ?? '';
};
export const chonDungCho = (mon: HTMLElement, chu: RegExp): void => {
  const o = within(mon).getByLabelText('Dùng cho') as HTMLSelectElement;
  const muc = [...o.options].find(x => chu.test(x.textContent ?? ''));
  if (!muc) throw new Error(`Ô «Dùng cho» không có ${chu}: ${[...o.options].map(x => x.textContent).join(' | ')}`);
  fireEvent.change(o, { target: { value: muc.value } });
};

/** Bấm chuột đủ các bước, cho cả danh sách bắt `mousedown` lẫn bắt `click`. */
export const bam = (o: Element): void => {
  fireEvent.pointerDown(o);
  fireEvent.mouseDown(o);
  fireEvent.pointerUp(o);
  fireEvent.mouseUp(o);
  fireEvent.click(o);
};
/** Gõ vào ô «Tìm vật tư» rồi bấm dòng có tên bắt đầu bằng `ten`. */
export const chonVatTu = (khung: HTMLElement, ten: string, chu = ten): void => {
  fireEvent.change(within(khung).getByRole('combobox', { name: 'Tìm vật tư' }), { target: { value: chu } });
  const cacMuc = within(khung).getAllByRole('option');
  const muc = cacMuc.find(x => (x.textContent ?? '').trim().toLowerCase().startsWith(ten.toLowerCase()));
  if (!muc) throw new Error(`Danh sách vật tư không có «${ten}»: ${cacMuc.map(x => x.textContent).join(' | ')}`);
  bam(muc);
};

/** Bộ chọn vật tư tối thiểu, cùng nhãn với bản thật, để bài kiểm phần việc không phụ thuộc bản thật. */
export function BoChonGia({ materials, onPick, onCreate, initialQuery = '', disabled }: MaterialSearchPickerProps) {
  const [chu, datChu] = useState(initialQuery);
  const khop = materials.filter(m => m.name.toLowerCase().includes(chu.trim().toLowerCase()));
  return (
    <div>
      <input
        role="combobox" aria-label="Tìm vật tư" aria-expanded aria-controls="ds-vat-tu-gia" value={chu} disabled={disabled}
        onChange={e => datChu(e.target.value)}
      />
      <ul id="ds-vat-tu-gia" role="listbox">
        {khop.map(m => <li key={m.id} role="option" aria-selected={false} onClick={() => onPick(m.id)}>{`${m.name} · ${m.unit} · còn ${m.on_hand}`}</li>)}
        {onCreate && chu.trim().length >= 2 && (
          <li role="option" aria-selected={false} onClick={() => onCreate({ name: chu.trim(), unit: 'cái', category_id: null })}>
            {`Tạo món mới “${chu.trim()}”`}
          </li>
        )}
      </ul>
    </div>
  );
}

/** Bảng nhập kho giả: chỉ cho biết đang mở những phiếu nào. */
export function BangNhapKhoGia({ voucherIds, open, onOpenChange, onAnswered }: VoucherReceiptDialogProps) {
  if (!open) return null;
  return (
    <div role="dialog" aria-label="Nhập kho">
      <p>{`Đang mở ${voucherIds.join(', ')}`}</p>
      <button type="button" onClick={() => { voucherIds.forEach(id => onAnswered?.(id)); onOpenChange(false); }}>Xong bảng giả</button>
      <button type="button" onClick={() => onOpenChange(false)}>Đóng bảng giả</button>
    </div>
  );
}
