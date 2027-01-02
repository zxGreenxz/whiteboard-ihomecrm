// @vitest-environment jsdom
// Bài nghiệm thu hook AI đọc phiếu. Giả ở biên mạng: tải ảnh, hàm máy chủ quick-entry, lệnh lưu bản đọc.
import { StrictMode, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMaterialAiBatch, useMaterialVoucherAi } from '@/hooks/materials/useMaterialVoucherAi';
import { materialAiKey } from '@/lib/materials/aiRead';
import { banDocAi, DANH_MUC, duLieu, phieu, quyetDinh } from '@/lib/materials/__tests__/mauKhoVatTu';
import type { FlowVoucher, MaterialMatchData } from '@/types/materialFlow';

const bien = vi.hoisted(() => ({ rpc: vi.fn(), congTy: 'cty-1' as string | null }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: bien.rpc, auth: { getSession: async () => ({ data: { session: { access_token: 'the-gia' } } }) } },
}));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: bien.congTy, isLoading: false }) }));
vi.mock('@/lib/storage', () => ({ createSignedUrlFromStored: async (tep: string) => `https://anh.test/${tep}` }));
vi.mock('@/lib/imageCompress', () => ({ compressImage: async (tep: File) => tep }));

interface CauHoi { ten: string; coAnh: boolean; dai: number; tra: (reply: Response) => void }
let hoi: CauHoi[] = [];
/** Trả lời tự động cho từng câu hỏi; null = để câu hỏi treo cho bài tự trả. */
let traLoi: ((ten: string, lan: number) => Response) | null;
let anh: (duongDan: string) => Response;
let soPhieu = 0;

const dapAn = (note: string) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
  version: 1, doc_kind: 'shop_bill', delivery: 'arrived', expected_on: null, vendor_name: null, document_total: 80_000, note,
  lines: [{ text: 'món đọc được', source: 'image', material_id: null, new_name: 'món đọc được', unit: 'cái', quantity: 1, line_total: 80_000, kind: 'goods', confidence: 0.9 }],
}) } }] }), { status: 200, headers: { 'x-quick-entry-model': 'mo-hinh-gia', 'x-quick-entry-index': '0' } });
const loiAi = (status: number, code: string) => new Response(JSON.stringify({ error: { code } }), { status });
const anhJpeg = () => new Response(new Uint8Array([255, 216, 255]), { status: 200, headers: { 'content-type': 'image/jpeg' } });

/** Mỗi phiếu một mã và một tên riêng: hook được nhớ kết quả trong phiên nên các bài không được dùng chung phiếu. */
const phieuMoi = (thay: Partial<FlowVoucher> = {}): FlowVoucher => {
  soPhieu += 1;
  return phieu({ id: `pc-${soPhieu}`, code: `PC-${soPhieu}`, name: `mua món lạ số ${'abcdefghijklmnopqrstuvwxyz'[soPhieu % 26]}${soPhieu}`, ...thay });
};
const daLuu = (voucher: FlowVoucher, note = 'bản đã lưu'): FlowVoucher =>
  ({ ...voucher, review: quyetDinh({ ai: banDocAi({ note }), ai_key: materialAiKey(voucher) }) });

const khung = () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const lamMoi = vi.spyOn(queryClient, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  return { wrapper, lamMoi };
};
interface Vao { voucher: FlowVoucher | null; data?: MaterialMatchData; enabled?: boolean }
const mo = (dau: Vao, strict = false) => {
  const { wrapper: Boc } = khung();
  const ghi: Array<[string | null, string | null, string]> = [];
  const wrapper = ({ children }: { children: ReactNode }) => (strict ? <StrictMode><Boc>{children}</Boc></StrictMode> : <Boc>{children}</Boc>);
  const kq = renderHook(({ voucher, data = duLieu(), enabled = true }: Vao) => {
    const ai = useMaterialVoucherAi(voucher, data, { enabled });
    ghi.push([voucher?.id ?? null, ai.reading?.note ?? null, ai.status]);
    return ai;
  }, { initialProps: dau, wrapper });
  return { ...kq, ghi };
};
const lanLuu = () => bien.rpc.mock.calls.filter(([ten]) => ten === 'material_ai_save_v1');

beforeEach(() => {
  hoi = [];
  traLoi = (ten, lan) => dapAn(`${ten} lần ${lan}`);
  anh = anhJpeg;
  bien.congTy = 'cty-1';
  bien.rpc.mockReset().mockResolvedValue({ data: { saved: true }, error: null });
  if (!Blob.prototype.arrayBuffer) {
    Blob.prototype.arrayBuffer = function docHet(this: Blob) {
      return new Promise<ArrayBuffer>((xong, hong) => {
        const doc = new FileReader();
        doc.onload = () => xong(doc.result as ArrayBuffer);
        doc.onerror = () => hong(doc.error);
        doc.readAsArrayBuffer(this);
      });
    };
  }
  vi.stubGlobal('fetch', vi.fn(async (dich: RequestInfo | URL, init?: RequestInit) => {
    const url = String(dich instanceof Request ? dich.url : dich);
    if (url.startsWith('https://anh.test/')) return anh(url.slice('https://anh.test/'.length));
    if (!url.includes('/functions/v1/quick-entry/chat/completions')) throw new Error(`Gọi nhầm chỗ: ${url}`);
    const than = String(init?.body ?? '');
    const ten = /mua món lạ số \w+/.exec(than)?.[0] ?? 'không rõ phiếu';
    const lan = hoi.filter(cau => cau.ten === ten).length + 1;
    return new Promise<Response>((xong, hong) => {
      hoi.push({ ten, coAnh: than.includes('image_url'), dai: than.length, tra: xong });
      init?.signal?.addEventListener('abort', () => hong(new DOMException('đã huỷ', 'AbortError')));
      if (traLoi) xong(traLoi(ten, lan));
    });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('đọc một phiếu', () => {
  it('bản đọc đã lưu còn đúng thì dùng luôn, không gọi AI', async () => {
    const { result } = mo({ voucher: daLuu(phieuMoi()) });
    await waitFor(() => expect(result.current.status).toBe('cached'));
    expect(result.current.reading?.note).toBe('bản đã lưu');
    expect(hoi).toHaveLength(0);
  });

  it('chưa có, hoặc phiếu đã đổi nội dung: gọi AI đúng một lần, gửi kèm ảnh, rồi lưu lại', async () => {
    const goc = phieuMoi();
    const voucher = { ...daLuu(goc), total_amount: goc.total_amount + 1_000 };
    const { result, ghi } = mo({ voucher });
    await waitFor(() => expect(result.current.status).toBe('done'));
    expect(ghi.some(([, note]) => note === 'bản đã lưu'), 'không được hiện bản đọc cũ').toBe(false);
    expect(hoi).toHaveLength(1);
    expect(hoi[0]?.coAnh).toBe(true);
    await waitFor(() => expect(lanLuu()).toHaveLength(1));
    expect(lanLuu()[0]?.[1]).toMatchObject({ p_voucher_id: voucher.id, p_ai_key: materialAiKey(voucher), p_model: 'mo-hinh-gia' });
  });

  it('lưu bản đọc hỏng thì người dùng vẫn thấy bản đọc', async () => {
    bien.rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'Chưa được phép.' } });
    const { result } = mo({ voucher: phieuMoi() });
    await waitFor(() => expect(result.current.status).toBe('done'));
    expect(result.current.reading?.lines).toHaveLength(1);
    expect(result.current.error).toBeNull();
  });

  it('tải lại danh sách, thêm vật tư mới vào danh mục, đóng rồi mở lại: không đọc lại lần hai', async () => {
    bien.rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'Chưa được phép.' } });
    const voucher = phieuMoi();
    const { result, rerender, unmount } = mo({ voucher });
    await waitFor(() => expect(result.current.status).toBe('done'));
    rerender({ voucher: structuredClone(voucher), data: duLieu({ materials: [...DANH_MUC, { ...DANH_MUC[0]!, id: 'mon-moi', name: 'món mới' }] }) });
    await act(async () => { await new Promise(r => setTimeout(r, 30)); });
    expect(result.current.reading?.note).toMatch(/lần 1$/);
    unmount();
    const lai = mo({ voucher: structuredClone(voucher) });
    await waitFor(() => expect(lai.result.current.reading?.note).toMatch(/lần 1$/));
    expect(['done', 'cached']).toContain(lai.result.current.status);
    expect(hoi).toHaveLength(1);
  });

  it('React chạy hiệu ứng hai lần vẫn chỉ gọi AI một lần', async () => {
    const { result } = mo({ voucher: phieuMoi() }, true);
    await waitFor(() => expect(result.current.status).toBe('done'));
    expect(hoi).toHaveLength(1);
  });

  it('«Đọc lại» gọi AI thật dù đang có bản lưu; phiếu kế tiếp không bị đọc lại theo', async () => {
    const voucher = daLuu(phieuMoi());
    const { result, rerender } = mo({ voucher });
    await waitFor(() => expect(result.current.status).toBe('cached'));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.status).toBe('done'));
    expect(result.current.reading?.note).toMatch(/lần 1$/);
    rerender({ voucher: daLuu(phieuMoi(), 'bản lưu phiếu sau') });
    await waitFor(() => expect(result.current.reading?.note).toBe('bản lưu phiếu sau'));
    rerender({ voucher: structuredClone(voucher) });
    await waitFor(() => expect(result.current.reading?.note, 'giữ bản vừa đọc lại').toMatch(/lần 1$/));
    expect(hoi).toHaveLength(1);
  });

  it('đổi phiếu giữa chừng: kết quả phiếu cũ không bao giờ hiện vào phiếu mới', async () => {
    traLoi = null;
    const [mot, hai] = [phieuMoi(), phieuMoi()];
    const { result, rerender, ghi } = mo({ voucher: mot });
    await waitFor(() => expect(hoi).toHaveLength(1));
    rerender({ voucher: hai });
    await waitFor(() => expect(hoi).toHaveLength(2));
    await act(async () => { hoi[1]?.tra(dapAn('của phiếu hai')); });
    await waitFor(() => expect(result.current.reading?.note).toBe('của phiếu hai'));
    await act(async () => { hoi[0]?.tra(dapAn('của phiếu một')); });
    await act(async () => { await new Promise(r => setTimeout(r, 30)); });
    expect(result.current.reading?.note).toBe('của phiếu hai');
    rerender({ voucher: mot });
    await waitFor(() => expect(result.current.reading?.note).toBe('của phiếu một'));
    expect(ghi.filter(([id, note]) => (id === hai.id && note === 'của phiếu một') || (id === mot.id && note === 'của phiếu hai'))).toEqual([]);
    expect(hoi).toHaveLength(2);
  });

  it('AI lỗi tạm thời: có câu tiếng Việt, bấm «Đọc lại» thì đọc được', async () => {
    traLoi = () => loiAi(502, 'quick_entry_all_failed');
    const { result } = mo({ voucher: phieuMoi() });
    await waitFor(() => expect(result.current.status).toBe('failed'));
    expect(result.current.error).toMatch(/[À-ỹ]/);
    expect(result.current.reading).toBeNull();
    traLoi = () => dapAn('lần sau');
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.status).toBe('done'));
    expect(result.current.error).toBeNull();
  });

  it.each([[403, 'not_permitted'], [403, 'not_entitled'], [503, 'quick_entry_disabled']])('tài khoản không dùng được AI (%s %s): im lặng, không báo lỗi', async (status, code) => {
    traLoi = () => loiAi(status, code);
    const { result } = mo({ voucher: phieuMoi() });
    await waitFor(() => expect(result.current.status).toBe('off'));
    expect(result.current.error).toBeNull();
  });

  it('không có ảnh mà tên phiếu đã rõ món thì không gọi AI; tắt thì không gọi gì', async () => {
    const ro = mo({ voucher: phieu({ id: 'pc-ro', name: 'mua bộ xả bồn rửa chén G03-12AB', attachments: [] }) });
    await waitFor(() => expect(ro.result.current.status).toBe('off'));
    const tat = mo({ voucher: phieuMoi(), enabled: false });
    await act(async () => { await new Promise(r => setTimeout(r, 30)); });
    expect(tat.result.current.reading).toBeNull();
    expect(['idle', 'off']).toContain(tat.result.current.status);
    expect(hoi).toHaveLength(0);
  });

  it('lưu bản đọc bị treo thì người dùng vẫn thấy bản đọc ngay', async () => {
    bien.rpc.mockReturnValue(new Promise(() => undefined));
    const { result } = mo({ voucher: phieuMoi() });
    await waitFor(() => expect(result.current.status).toBe('done'));
    expect(result.current.reading?.lines).toHaveLength(1);
  });

  it('đọc hỏng rồi danh mục có thêm món hay danh sách tải lại: không tự hỏi AI lần nữa', async () => {
    traLoi = () => loiAi(502, 'quick_entry_all_failed');
    const voucher = phieuMoi();
    const { result, rerender } = mo({ voucher });
    await waitFor(() => expect(result.current.status).toBe('failed'));
    const daHoi = hoi.length;
    rerender({ voucher: structuredClone(voucher), data: duLieu({ materials: [...DANH_MUC, { ...DANH_MUC[0]!, id: 'mon-moi', name: 'món mới' }] }) });
    await act(async () => { await new Promise(r => setTimeout(r, 30)); });
    expect(hoi).toHaveLength(daHoi);
    expect(result.current.status).toBe('failed');
  });

  it('ảnh không nén vừa thì bỏ ảnh đó, lấy ảnh kế; không ảnh nào vừa thì đọc theo tên phiếu', async () => {
    const anhTo = () => new Response(new Uint8Array(900_000).fill(255), { status: 200, headers: { 'content-type': 'image/jpeg' } });
    anh = duongDan => (duongDan.startsWith('to') ? anhTo() : anhJpeg());
    const co = mo({ voucher: phieuMoi({ attachments: ['to.jpg', 'nho.jpg'] }) });
    await waitFor(() => expect(co.result.current.status).toBe('done'));
    expect(hoi[0]).toMatchObject({ coAnh: true });
    expect(hoi[0]?.dai).toBeLessThan(600_000);
    const khong = mo({ voucher: phieuMoi({ attachments: ['to.jpg'] }) });
    await waitFor(() => expect(khong.result.current.status).toBe('done'));
    expect(hoi[1]).toMatchObject({ coAnh: false });
  });

  it('tệp đầu không phải ảnh thì lấy ảnh kế; ảnh tải hỏng thì vẫn đọc theo tên phiếu', async () => {
    anh = duongDan => (duongDan.endsWith('.pdf') ? new Response('%PDF', { status: 200, headers: { 'content-type': 'application/pdf' } }) : anhJpeg());
    const co = mo({ voucher: phieuMoi({ attachments: ['hoa-don.pdf', 'hoa-don.jpg'] }) });
    await waitFor(() => expect(co.result.current.status).toBe('done'));
    expect(hoi[0]?.coAnh).toBe(true);
    anh = () => new Response('không thấy', { status: 404 });
    const hong = mo({ voucher: phieuMoi() });
    await waitFor(() => expect(hong.result.current.status).toBe('done'));
    expect(hoi[1]?.coAnh).toBe(false);
  });
});

describe('đọc cả lô', () => {
  const chay = () => {
    const { wrapper, lamMoi } = khung();
    const kq = renderHook(() => useMaterialAiBatch(), { wrapper });
    return { ...kq, lamMoi: () => lamMoi.mock.calls.filter(([loc]) => JSON.stringify(loc?.queryKey ?? []).includes('material-flow')) };
  };

  it('chỉ đọc phiếu cần đọc, tối đa hai phiếu một lúc, xong thì làm mới danh sách một lần chứ không sau từng phiếu', async () => {
    traLoi = null;
    const can = Array.from({ length: 6 }, () => phieuMoi());
    const bo = phieuMoi({ review: quyetDinh({ state: 'SKIP' }) });
    const { result, lamMoi } = chay();
    act(() => result.current.start([daLuu(phieuMoi()), bo, ...can], duLieu()));
    expect(result.current).toMatchObject({ running: true, total: 6, done: 0 });
    for (let da = 0; da < 6; da += 1) {
      await waitFor(() => expect(hoi.length).toBeGreaterThan(da));
      expect(hoi.length - da, 'đang hỏi cùng lúc').toBeLessThanOrEqual(2);
      await act(async () => { hoi[da]?.tra(dapAn(`phiếu ${da}`)); });
      await waitFor(() => expect(result.current.done).toBe(da + 1));
    }
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(result.current).toMatchObject({ done: 6, total: 6, failed: 0 });
    await waitFor(() => expect(lamMoi().length).toBeGreaterThanOrEqual(1));
    expect(lamMoi().length).toBeLessThanOrEqual(2);
    const doc = mo({ voucher: structuredClone(can[2]!) });
    await waitFor(() => expect(doc.result.current.reading?.note).toBe('phiếu 2'));
    expect(hoi, 'mở phiếu vừa đọc trong lô thì không đọc lại').toHaveLength(6);
  });

  it('làm mới danh sách sau khi bản đọc cuối cùng đã lưu, để danh sách mới không còn thiếu', async () => {
    const luu: Array<() => void> = [];
    bien.rpc.mockImplementation(() => new Promise(xong => luu.push(() => xong({ data: { saved: true }, error: null }))));
    const { result, lamMoi } = chay();
    act(() => result.current.start([phieuMoi(), phieuMoi()], duLieu()));
    await waitFor(() => expect(luu).toHaveLength(2));
    await act(async () => { await new Promise(r => setTimeout(r, 30)); });
    expect(lamMoi()).toHaveLength(0);
    await act(async () => { luu.forEach(xong => xong()); });
    await waitFor(() => expect(result.current.running).toBe(false));
    await waitFor(() => expect(lamMoi().length).toBeGreaterThanOrEqual(1));
  });

  it.each(['dừng', 'rời màn hình'])('%s thì không hỏi thêm phiếu nào', async cach => {
    traLoi = null;
    const { result, unmount } = chay();
    act(() => result.current.start(Array.from({ length: 5 }, () => phieuMoi()), duLieu()));
    await waitFor(() => expect(hoi).toHaveLength(2));
    if (cach === 'dừng') {
      act(() => result.current.stop());
      await waitFor(() => expect(result.current.running).toBe(false));
    } else unmount();
    await act(async () => {
      hoi.forEach((cau, thu) => cau.tra(dapAn(`trễ ${thu}`)));
      await new Promise(r => setTimeout(r, 50));
    });
    expect(hoi).toHaveLength(2);
  });

  it('hết lượt AI trong ngày thì dừng hẳn; lỗi lẻ thì đếm vào phần hỏng và đọc tiếp', async () => {
    traLoi = () => loiAi(429, 'quick_entry_daily_cap');
    const het = chay();
    act(() => het.result.current.start(Array.from({ length: 6 }, () => phieuMoi()), duLieu()));
    await waitFor(() => expect(het.result.current.running).toBe(false));
    expect(hoi.length).toBeLessThanOrEqual(2);
    expect(het.result.current.failed).toBeGreaterThan(0);
    hoi = [];
    let thu = 0;
    traLoi = () => {
      thu += 1;
      return thu === 1 ? loiAi(502, 'quick_entry_all_failed') : dapAn(`lô ${thu}`);
    };
    const le = chay();
    act(() => le.result.current.start(Array.from({ length: 4 }, () => phieuMoi()), duLieu()));
    await waitFor(() => expect(le.result.current.running).toBe(false));
    expect(le.result.current).toMatchObject({ done: 4, total: 4, failed: 1 });
  });

  it('bấm «Đọc» hai lần liền không chạy hai lô; dừng rồi đọc lại được ngay', async () => {
    traLoi = null;
    const { result } = chay();
    const ds = Array.from({ length: 3 }, () => phieuMoi());
    act(() => {
      result.current.start(ds, duLieu());
      result.current.start(ds, duLieu());
    });
    await waitFor(() => expect(hoi).toHaveLength(2));
    act(() => result.current.stop());
    const dangTreo = hoi.length;
    traLoi = (_ten, lan) => dapAn(`lô sau ${lan}`);
    act(() => result.current.start(ds, duLieu()));
    await act(async () => { hoi.slice(0, dangTreo).forEach(cau => cau.tra(dapAn('lô trước'))); });
    await waitFor(() => expect(result.current).toMatchObject({ running: false, done: 3, total: 3, failed: 0 }));
    expect(new Set(hoi.map(cau => cau.ten)).size).toBe(3);
  });
});
