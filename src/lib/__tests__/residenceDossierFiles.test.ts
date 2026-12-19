// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const boundary = vi.hoisted(() => ({
  uploadFileDetailed: vi.fn(),
  storedObjectSize: vi.fn(),
  compressImage: vi.fn(),
  deleteFile: vi.fn(),
  getSessionUser: vi.fn(),
  from: vi.fn(),
}));

vi.mock('@/lib/storage', () => ({
  uploadFileDetailed: boundary.uploadFileDetailed,
  deleteFile: boundary.deleteFile,
  getPublicUrl: (b: string, p: string) => `https://x.supabase.co/storage/v1/object/public/${b}/${p}`,
  sanitizeStorageFileName: (n: string) => n.replace(/[^a-zA-Z0-9._-]/g, '_'),
}));
vi.mock('../storage/resilientUpload', () => ({ storedObjectSize: boundary.storedObjectSize }));
vi.mock('../imageCompress', async importOriginal => ({ ...await importOriginal<typeof import('../imageCompress')>(), compressImage: boundary.compressImage }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: boundary.getSessionUser }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: boundary.from } }));

import {
  DOSSIER_PHOTO, DossierBusyError, DossierFileError, DossierFileRejectedError, dossierStorageValue, listCustomerDossierFiles, removeDossierFile,
  pickDeregistrationFiles, slugTen, tenTepHoSo, uploadDossierFile,
  type ResidenceDossierFile,
} from '../residenceDossierFiles';
import { FinancialWorkflowError } from '../financialWorkflowError';
import { UploadRejectedError } from '../uploadDeadline';

beforeEach(() => { localStorage.clear(); });

const dauCho = () => Object.keys(localStorage).filter((key) => key.startsWith('ihome:financial-pending:'));

type Chain = Record<string, ReturnType<typeof vi.fn>> & { then: (res: (v: unknown) => void) => void };
function table(result: unknown): Chain {
  const chain = {} as Chain;
  for (const m of ['select', 'eq', 'is', 'in', 'gte', 'order', 'insert', 'update', 'single', 'maybeSingle']) {
    chain[m] = vi.fn(() => chain);
  }
  chain.then = (res) => res(result);
  return chain;
}

describe('tenTepHoSo', () => {
  it('ảnh chủ quyền mang tên toà và số thứ tự', () => {
    expect(tenTepHoSo({ kind: 'OWNERSHIP', buildingName: '950NK', index: 1, ext: 'jpg' })).toBe('chuquyen950nk1.jpg');
    expect(tenTepHoSo({ kind: 'OWNERSHIP', buildingName: '950NK', index: 2, ext: 'png' })).toBe('chuquyen950nk2.png');
  });
  it('ảnh của khách mang tên khách, bỏ dấu', () => {
    expect(tenTepHoSo({ kind: 'CT01', customerName: 'Nguyễn Gia Bình', index: 1, ext: 'jpg' })).toBe('nguyengiabinhct011.jpg');
    expect(tenTepHoSo({ kind: 'LEASE', customerName: 'Nguyễn Gia Bình', index: 3, ext: 'jpg' })).toBe('nguyengiabinhhopdong3.jpg');
    expect(tenTepHoSo({ kind: 'CT01_XOA', customerName: 'Lê Quốc Duy', index: 1, ext: 'jpg' })).toBe('lequocduyct01huy1.jpg');
    expect(tenTepHoSo({ kind: 'THANH_LY', customerName: 'Lê Quốc Duy', index: 2, ext: 'png' })).toBe('lequocduythanhly2.png');
  });
  it('thiếu tên thì vẫn ra tên dùng được, không có ký tự lạ', () => {
    const t = tenTepHoSo({ kind: 'OWNERSHIP', index: 0, ext: '' });
    expect(t).toBe('chuquyentoanha1.jpg');
    expect(t).toMatch(/^[a-z0-9]+\.[a-z0-9]+$/);
  });
  it('slugTen bỏ dấu và khoảng trắng', () => {
    expect(slugTen('Toà 950 NK')).toBe('toa950nk');
    expect(slugTen('Đặng Thuỳ Trâm')).toBe('dangthuytram');
  });
});

describe('uploadDossierFile', () => {
  const DA_LUU = 'user-1/ct01/1-nguyengiabinhct011.jpg';

  beforeEach(() => {
    boundary.from.mockReset();
    boundary.uploadFileDetailed.mockReset();
    boundary.storedObjectSize.mockReset();
    boundary.compressImage.mockReset();
    boundary.deleteFile.mockReset();
    boundary.getSessionUser.mockResolvedValue({ id: 'user-1' });
    // Mặc định: ảnh đã đủ nhỏ nên bộ nén trả nguyên tệp; kho nhận ở một đường dẫn cố định.
    boundary.compressImage.mockImplementation(async (file: File) => file);
    boundary.uploadFileDetailed.mockResolvedValue({
      url: `https://x.supabase.co/storage/v1/object/public/residence-docs/${DA_LUU}`, path: DA_LUU, type: 'image/jpeg', size: 1,
    });
  });

  // Mỗi lần from('residence_dossier_files') là một truy vấn mới: đếm ảnh trả [], chèn trả dòng mới.
  function filesTable(inserted: unknown) {
    return () => {
      const chain = table({ data: [], error: null });
      chain.insert = vi.fn(() => { chain.then = (res) => res({ data: inserted, error: null }); return chain; });
      return chain;
    };
  }

  it('đặt tên theo khách, ảnh đã nhỏ thì gửi nguyên tệp, rồi ghi dòng bảng', async () => {
    const buildings = table({ data: { organization_id: 'org-1', name: '950NK' }, error: null });
    const inserted = { id: 'f1', kind: 'CT01', object_name: DA_LUU, bucket_id: 'residence-docs' };
    const dem = table({ data: [], error: null });      // lần 1: đếm ảnh đã có
    const files = table({ data: inserted, error: null }); // lần 2: chèn dòng mới
    let lanGoi = 0;
    boundary.from.mockImplementation((t: string) => {
      if (t === 'buildings') return buildings;
      lanGoi += 1;
      return lanGoi === 1 ? dem : files;
    });

    const goc = new File(['x'], 'IMG_20260915_1.jpg', { type: 'image/jpeg' });
    const out = await uploadDossierFile({
      kind: 'CT01', buildingId: 'b1', customerId: 'c1', contractId: 'ct1', customerName: 'Nguyễn Gia Bình', file: goc,
    });

    expect(boundary.uploadFileDetailed.mock.calls[0][0]).toBe('residence-docs');
    expect(boundary.uploadFileDetailed.mock.calls[0][1]).toMatch(/^user-1\/ct01\/\d+-[a-f0-9-]{36}-nguyengiabinhct011\.jpg$/);
    expect(boundary.uploadFileDetailed.mock.calls[0][2]).toBe(goc);
    // Cổng DVC từ chối WebP nên KHÔNG đi bộ nén mặc định của kho: gửi đúng byte đã chuẩn bị.
    expect(boundary.uploadFileDetailed.mock.calls[0][3]).toMatchObject({ imagePolicy: 'identity-original', resilient: { readableBeforeAttach: false } });
    expect(files.insert.mock.calls[0][0]).toMatchObject({
      kind: 'CT01', building_id: 'b1', organization_id: 'org-1', customer_id: 'c1', contract_id: 'ct1',
      content_type: 'image/jpeg', size_bytes: 1, created_by: 'user-1', file_name: 'nguyengiabinhct011.jpg',
    });
    expect(boundary.storedObjectSize).not.toHaveBeenCalled();
    expect(out).toEqual(inserted);
  });

  // 04/12/2026: ảnh gốc 12 MP của điện thoại nặng 2,7–2,9 MB, trên mạng Viettel mất 25–46 giây
  // và có lượt quá hạn 60 giây. Ảnh giấy tờ của khách thu về JPEG ~0,5 MB trước khi gửi.
  it('ảnh của khách được thu về JPEG trước khi gửi; tên, định dạng, cỡ ghi theo tệp ĐÃ GỬI chứ không theo ảnh gốc', async () => {
    const buildings = table({ data: { organization_id: 'org-1', name: '950NK' }, error: null });
    const files = filesTable({ id: 'f1', kind: 'CT01', object_name: DA_LUU, bucket_id: 'residence-docs' });
    const chains: Chain[] = [];
    boundary.from.mockImplementation((t: string) => {
      if (t === 'buildings') return buildings;
      const chain = files();
      chains.push(chain);
      return chain;
    });
    const goc = new File([new Uint8Array(2_900_000)], 'man-hinh.png', { type: 'image/png' });
    const daNen = new File([new Uint8Array(520_000)], 'man-hinh.jpg', { type: 'image/jpeg' });
    boundary.compressImage.mockResolvedValue(daNen);

    await uploadDossierFile({ kind: 'CT01', buildingId: 'b1', customerId: 'c1', customerName: 'Nguyễn Gia Bình', file: goc });

    expect(DOSSIER_PHOTO).toEqual({ maxEdge: 2000, quality: 0.8, bytes: 700 * 1024 });
    expect(boundary.compressImage).toHaveBeenCalledWith(goc, {
      maxEdge: 2000, quality: 0.8, format: 'image/jpeg', minBytes: 700 * 1024, targetBytes: 700 * 1024,
    });
    // Ảnh gốc là PNG nhưng tệp gửi đi là JPEG ⇒ tên và đuôi theo JPEG.
    expect(boundary.uploadFileDetailed.mock.calls[0][1]).toMatch(/-nguyengiabinhct011\.jpg$/);
    expect(boundary.uploadFileDetailed.mock.calls[0][2]).toBe(daNen);
    const row = chains.find((chain) => chain.insert.mock.calls.length > 0)?.insert.mock.calls[0][0];
    expect(row).toMatchObject({ content_type: 'image/jpeg', size_bytes: 520_000, file_name: 'nguyengiabinhct011.jpg' });
  });

  it('cả 4 loại ảnh của khách đều được thu nhỏ; giấy tờ chỗ ở hợp pháp của toà thì KHÔNG (chữ rất nhỏ, mã QR)', async () => {
    const buildings = table({ data: { organization_id: 'org-1', name: '950NK' }, error: null });
    const files = filesTable({ id: 'f1', object_name: DA_LUU, bucket_id: 'residence-docs' });
    boundary.from.mockImplementation((t: string) => (t === 'buildings' ? buildings : files()));
    const anh = () => new File([new Uint8Array(10)], 'image.jpg', { type: 'image/jpeg' });
    for (const kind of ['CT01', 'LEASE', 'CT01_XOA', 'THANH_LY'] as const) {
      await uploadDossierFile({ kind, buildingId: 'b1', customerId: 'c1', file: anh() });
    }
    expect(boundary.compressImage).toHaveBeenCalledTimes(4);
    boundary.compressImage.mockClear();
    const soDo = anh();
    await uploadDossierFile({ kind: 'OWNERSHIP', buildingId: 'b1', file: soDo });
    expect(boundary.compressImage).not.toHaveBeenCalled();
    expect(boundary.uploadFileDetailed.mock.lastCall?.[2]).toBe(soDo);
  });

  // Lần gửi lại nhận 409: tệp đã lên từ lần trước nhưng kho chưa cho đọc cỡ khi chưa có dòng hồ sơ.
  describe('tệp nhận là đã lên nhưng chưa đối chiếu cỡ (unverified)', () => {
    const inserted = { id: 'f1', kind: 'CT01', object_name: DA_LUU, bucket_id: 'residence-docs' };
    function dung(goDong: unknown = { data: { id: 'f1' }, error: null }) {
      const buildings = table({ data: { organization_id: 'org-1', name: '950NK' }, error: null });
      const files = filesTable(inserted);
      const go = table(goDong);
      let lan = 0;
      boundary.from.mockImplementation((t: string) => {
        if (t === 'buildings') return buildings;
        lan += 1;
        return lan <= 2 ? files() : go; // 1 = đếm, 2 = chèn, 3 = gỡ dòng
      });
      boundary.uploadFileDetailed.mockResolvedValue({ url: 'x', path: DA_LUU, type: 'image/jpeg', size: 3, unverified: true });
      return { go };
    }
    const ct01 = () => uploadDossierFile({ kind: 'CT01', buildingId: 'b1', customerId: 'c1', file: new File(['abc'], 'image.jpg', { type: 'image/jpeg' }) });

    it('có dòng hồ sơ rồi thì đọc cỡ thật: đúng cỡ ⇒ nhận ảnh', async () => {
      const { go } = dung();
      boundary.storedObjectSize.mockResolvedValue(3);
      await expect(ct01()).resolves.toEqual(inserted);
      expect(boundary.storedObjectSize).toHaveBeenCalledWith('residence-docs', DA_LUU);
      expect(go.update).not.toHaveBeenCalled();
      expect(dauCho()).toEqual([]);
    });

    it('chưa đọc được cỡ (mạng chập chờn): vẫn nhận — 409 đã cho biết tệp nằm trong kho', async () => {
      const { go } = dung();
      boundary.storedObjectSize.mockResolvedValue(null);
      await expect(ct01()).resolves.toEqual(inserted);
      expect(go.update).not.toHaveBeenCalled();
    });

    // Lỗi mạng/lỗi kho của lệnh hỏi đã thành null ở trên. Thứ còn ném được là lỗi ngoài dự kiến:
    // không nuốt thành "đã lưu" — báo kết quả chưa rõ, giữ dòng và dấu chờ để lần sau đối chiếu.
    it('lệnh hỏi cỡ ném lỗi ngoài dự kiến: báo kết quả CHƯA RÕ, không gỡ dòng hồ sơ, giữ dấu chờ đối chiếu', async () => {
      const { go } = dung();
      boundary.storedObjectSize.mockRejectedValue(new TypeError('lỗi lập trình trong lớp kho'));
      await expect(ct01()).rejects.toMatchObject({ outcome: 'unknown' });
      expect(go.update).not.toHaveBeenCalled();
      expect(dauCho()).toHaveLength(1);
    });

    it('lệch cỡ: gỡ dòng khỏi hồ sơ và báo chọn lại, không để ảnh sai trong hồ sơ', async () => {
      const { go } = dung();
      boundary.storedObjectSize.mockResolvedValue(12);
      await expect(ct01()).rejects.toMatchObject({ outcome: 'failure', message: expect.stringContaining('không khớp ảnh vừa chọn nên chưa được lưu') });
      expect(go.update.mock.calls[0][0]).toHaveProperty('deleted_at');
      expect(go.eq).toHaveBeenCalledWith('id', 'f1');
      expect(dauCho()).toEqual([]);
    });

    it('lệch cỡ mà gỡ dòng hỏng: báo rõ ảnh cần xoá tay, kèm mã để đối chiếu', async () => {
      dung({ data: null, error: { message: 'Failed to fetch' } });
      boundary.storedObjectSize.mockResolvedValue(12);
      await expect(ct01()).rejects.toMatchObject({ outcome: 'partial', completed: [{ id: 'f1', label: 'Ảnh hồ sơ cần xoá' }] });
    });
  });

  it('tệp trùng tên mà kho chưa cho kiểm: cho chọn lại và không chèn dòng hồ sơ', async () => {
    const buildings = table({ data: { organization_id: 'org-1' }, error: null });
    const files = table({ data: [], error: null });
    boundary.from.mockImplementation((name: string) => name === 'buildings' ? buildings : files);
    boundary.uploadFileDetailed.mockRejectedValueOnce(new FinancialWorkflowError('Trùng tên', 'failure', [], new UploadRejectedError(409, 'Duplicate')));
    await expect(uploadDossierFile({ kind: 'CT01', buildingId: 'b1', customerId: 'c1', file: new File(['x'], 'a.png', { type: 'image/png' }) }))
      .rejects.toMatchObject({ outcome: 'failure', message: expect.stringContaining('Chọn lại ảnh') });
    expect(files.insert).not.toHaveBeenCalled();
  });

  it('ảnh chủ quyền không gắn khách và lấy tên toà từ database', async () => {
    const buildings = table({ data: { organization_id: 'org-1', name: '950NK' }, error: null });
    const files = table({ data: [], error: null });
    const filesInsert = table({ data: { id: 'f2', object_name: DA_LUU, bucket_id: 'residence-docs' }, error: null });
    let lanGoi = 0;
    boundary.from.mockImplementation((t: string) => {
      if (t === 'buildings') return buildings;
      lanGoi += 1;
      return lanGoi === 1 ? files : filesInsert; // lần 1 = đếm ảnh đã có, lần 2 = chèn
    });
    await uploadDossierFile({ kind: 'OWNERSHIP', buildingId: 'b1', customerId: 'c1', file: new File(['x'], 'g.png', { type: 'image/png' }) });
    expect(filesInsert.insert.mock.calls[0][0]).toMatchObject({
      kind: 'OWNERSHIP', customer_id: null, file_name: 'chuquyen950nk1.png',
    });
  });

  it('từ chối tệp không phải ảnh trước khi tải', async () => {
    await expect(uploadDossierFile({ kind: 'OWNERSHIP', buildingId: 'b1', file: new File(['x'], 'a.pdf', { type: 'application/pdf' }) }))
      .rejects.toBeInstanceOf(DossierFileError);
    expect(boundary.uploadFileDetailed).not.toHaveBeenCalled();
  });

  it('từ chối WebP vì Cổng DVC không nhận', async () => {
    await expect(uploadDossierFile({ kind: 'OWNERSHIP', buildingId: 'b1', file: new File(['x'], 'a.webp', { type: 'image/webp' }) }))
      .rejects.toThrow(/JPG hoặc PNG/);
    expect(boundary.uploadFileDetailed).not.toHaveBeenCalled();
  });

  it('lỗi do CHÍNH TỆP (sai định dạng, quá 10MB) mang loại riêng để ô ảnh không mời «Thử lại» đúng tệp đó', async () => {
    const pdf = uploadDossierFile({ kind: 'OWNERSHIP', buildingId: 'b1', file: new File(['x'], 'a.pdf', { type: 'application/pdf' }) });
    await expect(pdf).rejects.toBeInstanceOf(DossierFileRejectedError);
    const quaTo = uploadDossierFile({ kind: 'OWNERSHIP', buildingId: 'b1', file: new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'a.jpg', { type: 'image/jpeg' }) });
    await expect(quaTo).rejects.toBeInstanceOf(DossierFileRejectedError);
    // Thiếu khách không phải lỗi của tệp.
    const thieuKhach = await uploadDossierFile({ kind: 'CT01', buildingId: 'b1', file: new File(['x'], 'a.jpg', { type: 'image/jpeg' }) }).catch((e: unknown) => e);
    expect(thieuKhach).toBeInstanceOf(DossierFileError);
    expect(thieuKhach).not.toBeInstanceOf(DossierFileRejectedError);
    expect(boundary.compressImage).not.toHaveBeenCalled();
  });

  it('CT01 thiếu khách thì báo lỗi', async () => {
    await expect(uploadDossierFile({ kind: 'CT01', buildingId: 'b1', file: new File(['x'], 'a.jpg', { type: 'image/jpeg' }) }))
      .rejects.toThrow(/khách/i);
  });

  it('lỗi quyền 42501 thành thông báo tiếng Việt', async () => {
    const buildings = table({ data: { organization_id: 'org-1' }, error: null });
    const files = table({ data: null, error: { code: '42501' } });
    boundary.from.mockImplementation((t: string) => (t === 'buildings' ? buildings : files));
    await expect(uploadDossierFile({ kind: 'CT01', buildingId: 'b1', customerId: 'c1', file: new File(['x'], 'a.jpg', { type: 'image/jpeg' }) }))
      .rejects.toThrow(/không có quyền/i);
  });

  it('xóa ảnh vừa tải nếu dòng hồ sơ không lưu được', async () => {
    const buildings = table({ data: { organization_id: 'org-1' }, error: null });
    const count = table({ data: [], error: null });
    const insert = table({ data: null, error: { code: '23514' } });
    let index = 0;
    boundary.from.mockImplementation((name: string) => name === 'buildings' ? buildings : (++index === 1 ? count : insert));
    boundary.deleteFile.mockResolvedValue(undefined);
    await expect(uploadDossierFile({ kind: 'CT01', buildingId: 'b1', customerId: 'c1', file: new File(['x'], 'a.jpg', { type: 'image/jpeg' }) }))
      .rejects.toThrow(/chưa lưu được ảnh vào hồ sơ/i);
    expect(boundary.deleteFile).toHaveBeenCalledWith('residence-docs', DA_LUU);
  });

  const lease = () => uploadDossierFile({ kind: 'LEASE', buildingId: 'b1', customerId: 'c1', file: new File(['x'], 'image.jpg', { type: 'image/jpeg' }) });

  it('lần tải dở trước (mạng rớt, trang tải lại) không chặn mãi lần tải sau trên cùng máy', async () => {
    const buildings = table({ data: { organization_id: 'org-1', name: '950NK' }, error: null });
    const inserted = { id: 'f9', kind: 'LEASE', object_name: DA_LUU, bucket_id: 'residence-docs' };
    const files = filesTable(inserted);
    boundary.from.mockImplementation((t: string) => (t === 'buildings' ? buildings : files()));
    boundary.uploadFileDetailed.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    await expect(lease()).rejects.toThrow(/chưa xác nhận được ảnh đã lưu/i);
    expect(dauCho()).toHaveLength(1);

    // Prod 16/10: lần sau báo "Chưa xác nhận xong yêu cầu tải ảnh hồ sơ trước đó" mãi mãi.
    await expect(lease()).resolves.toEqual(inserted);
    expect(boundary.uploadFileDetailed).toHaveBeenCalledTimes(2);
    expect(dauCho()).toEqual([]);
  });

  it('kho từ chối hẳn thì giữ đúng lý do và không để lại dấu chờ', async () => {
    const buildings = table({ data: { organization_id: 'org-1', name: '950NK' }, error: null });
    boundary.from.mockImplementation((t: string) => (t === 'buildings' ? buildings : filesTable(null)()));
    boundary.uploadFileDetailed.mockRejectedValueOnce(new FinancialWorkflowError('Máy chủ đã từ chối tải tệp.', 'failure', []));
    await expect(lease()).rejects.toThrow('Máy chủ đã từ chối tải tệp.');
    expect(dauCho()).toEqual([]);
  });

  // Hết lượt tự tải lại vì mạng chậm: kho đã dọn lần gửi dở, chưa có gì được lưu ⇒ bấm «Thử lại»
  // gửi lại ngay được, không bị dấu "chờ đối chiếu" chặn.
  it('mạng chậm quá hạn (kết quả RÕ là chưa lưu): không để lại dấu chờ, lần bấm Thử lại gửi được ngay', async () => {
    const buildings = table({ data: { organization_id: 'org-1', name: '950NK' }, error: null });
    const inserted = { id: 'f9', kind: 'LEASE', object_name: DA_LUU, bucket_id: 'residence-docs' };
    const files = filesTable(inserted);
    boundary.from.mockImplementation((t: string) => (t === 'buildings' ? buildings : files()));
    const quaHan = new FinancialWorkflowError('Mạng chậm — quá 90 giây chưa tải xong tệp. Tệp chưa được lưu; bấm Thử lại khi mạng ổn hơn.', 'failure', []);
    boundary.uploadFileDetailed.mockRejectedValueOnce(quaHan);
    await expect(lease()).rejects.toBe(quaHan);
    expect(dauCho()).toEqual([]);
    await expect(lease()).resolves.toEqual(inserted);
  });

  // Mạng chậm: người dùng đóng rồi mở lại thẻ khách (ô ảnh mới không còn khoá nút) và chọn lại ảnh
  // trong lúc ảnh trước CÒN ĐANG GỬI. Bản trước gỡ dấu của lượt đang chạy, nên chính lượt đó khi lưu
  // xong lại báo «chưa hoàn tất» cho một ảnh đã lưu và mở hộp cảnh báo.
  it('ảnh trước của mục này còn đang gửi: lượt mới dừng, chưa gửi gì, không đụng dấu; lượt trước lưu xong bình thường', async () => {
    const buildings = table({ data: { organization_id: 'org-1', name: '950NK' }, error: null });
    const inserted = { id: 'f9', kind: 'LEASE', object_name: DA_LUU, bucket_id: 'residence-docs' };
    const files = filesTable(inserted);
    boundary.from.mockImplementation((t: string) => (t === 'buildings' ? buildings : files()));
    let khoNhan: (value: unknown) => void = () => undefined;
    boundary.uploadFileDetailed.mockImplementationOnce(() => new Promise((resolve) => { khoNhan = resolve; }));

    const luotTruoc = lease();
    await vi.waitFor(() => expect(boundary.uploadFileDetailed).toHaveBeenCalledTimes(1));
    const dauTruoc = dauCho().map((key) => localStorage.getItem(key));
    expect(dauTruoc).toHaveLength(1);

    const loi = await lease().then(() => null, (error: unknown) => error);
    expect(loi).toBeInstanceOf(DossierBusyError);
    // Lỗi RÕ (lượt này chưa ghi gì) thuộc họ lỗi ghi chung: nơi hiện lỗi nào của khối cũng đọc được câu.
    expect(loi).toBeInstanceOf(FinancialWorkflowError);
    expect(loi).toMatchObject({ outcome: 'failure', completed: [] });
    expect((loi as Error).message).toMatch(/lượt tải ảnh hồ sơ trước của mục này vẫn đang chạy/i);
    expect(boundary.uploadFileDetailed).toHaveBeenCalledTimes(1);
    expect(dauCho().map((key) => localStorage.getItem(key))).toEqual(dauTruoc);

    khoNhan({ url: `https://x.supabase.co/storage/v1/object/public/residence-docs/${DA_LUU}`, path: DA_LUU, type: 'image/jpeg', size: 1 });
    await expect(luotTruoc).resolves.toEqual(inserted);
    expect(dauCho()).toEqual([]);

    // Lượt trước xong rồi: gửi lại là được.
    await expect(lease()).resolves.toEqual(inserted);
    expect(boundary.uploadFileDetailed).toHaveBeenCalledTimes(2);
  });

  it('hai mục khác nhau của cùng khách (hợp đồng và CT01) gửi cùng lúc không chặn nhau', async () => {
    const buildings = table({ data: { organization_id: 'org-1', name: '950NK' }, error: null });
    const inserted = { id: 'f9', kind: 'LEASE', object_name: DA_LUU, bucket_id: 'residence-docs' };
    const files = filesTable(inserted);
    boundary.from.mockImplementation((t: string) => (t === 'buildings' ? buildings : files()));
    let khoNhan: (value: unknown) => void = () => undefined;
    boundary.uploadFileDetailed.mockImplementationOnce(() => new Promise((resolve) => { khoNhan = resolve; }));

    const hopDong = lease();
    await vi.waitFor(() => expect(boundary.uploadFileDetailed).toHaveBeenCalledTimes(1));
    await expect(uploadDossierFile({ kind: 'CT01', buildingId: 'b1', customerId: 'c1', file: new File(['x'], 'ct01.jpg', { type: 'image/jpeg' }) }))
      .resolves.toEqual(inserted);

    khoNhan({ url: `https://x.supabase.co/storage/v1/object/public/residence-docs/${DA_LUU}`, path: DA_LUU, type: 'image/jpeg', size: 1 });
    await expect(hopDong).resolves.toEqual(inserted);
    expect(dauCho()).toEqual([]);
  });
});

describe('listCustomerDossierFiles', () => {
  it('lọc theo khách, chưa xoá', async () => {
    const rows = [{ id: '1', kind: 'LEASE' }];
    const files = table({ data: rows, error: null });
    boundary.from.mockReturnValue(files);
    expect(await listCustomerDossierFiles('c1')).toEqual(rows);
    expect(files.eq).toHaveBeenCalledWith('customer_id', 'c1');
    expect(files.is).toHaveBeenCalledWith('deleted_at', null);
  });
});

describe('removeDossierFile', () => {
  it('xoá mềm bằng deleted_at', async () => {
    const files = table({ data: { id: 'f1' }, error: null });
    boundary.from.mockReturnValue(files);
    await removeDossierFile('f1');
    expect(files.update.mock.calls[0][0]).toHaveProperty('deleted_at');
    expect(files.eq).toHaveBeenCalledWith('id', 'f1');
  });

  it('lần xoá trước chưa rõ kết quả không chặn mãi lần xoá lại', async () => {
    boundary.getSessionUser.mockResolvedValue({ id: 'user-1' });
    boundary.from.mockReturnValueOnce(table({ data: null, error: { message: 'Failed to fetch' } }));
    await expect(removeDossierFile('f1')).rejects.toThrow();
    expect(dauCho()).toHaveLength(1);
    boundary.from.mockReturnValueOnce(table({ data: { id: 'f1' }, error: null }));
    await expect(removeDossierFile('f1')).resolves.toBeUndefined();
    expect(dauCho()).toEqual([]);
  });

  it('lần xoá trước còn đang chạy: lần bấm sau dừng, không gửi lệnh thứ hai; lần trước xong bình thường', async () => {
    boundary.getSessionUser.mockResolvedValue({ id: 'user-1' });
    boundary.from.mockReset();
    const dangXoa = table(null);
    let mayChuTraLoi: () => void = () => undefined;
    dangXoa.then = (res) => { mayChuTraLoi = () => res({ data: { id: 'f1' }, error: null }); };
    boundary.from.mockReturnValue(dangXoa);

    const lanTruoc = removeDossierFile('f1');
    await vi.waitFor(() => expect(dangXoa.update).toHaveBeenCalledTimes(1));

    await expect(removeDossierFile('f1')).rejects.toBeInstanceOf(DossierBusyError);
    expect(dangXoa.update).toHaveBeenCalledTimes(1);
    expect(dauCho()).toHaveLength(1);

    mayChuTraLoi();
    await expect(lanTruoc).resolves.toBeUndefined();
    expect(dauCho()).toEqual([]);
  });
});

describe('dossierStorageValue', () => {
  it('dựng URL public để StorageImage ký lúc đọc', () => {
    expect(dossierStorageValue({ bucket_id: 'residence-docs', object_name: 'u/x.webp' }))
      .toBe('https://x.supabase.co/storage/v1/object/public/residence-docs/u/x.webp');
  });
});

describe('pickDeregistrationFiles', () => {
  const f = (id: string, kind: ResidenceDossierFile['kind'], contract_id: string | null) => ({ id, kind, contract_id }) as ResidenceDossierFile;
  it('chỉ lấy CT01 huỷ và biên bản của ĐÚNG hợp đồng, không lùi về ảnh của hợp đồng khác', () => {
    const files = [f('a', 'CT01', 'k1'), f('b', 'CT01_XOA', 'k0'), f('c', 'CT01_XOA', 'k1'), f('d', 'THANH_LY', 'k0'), f('e', 'LEASE', 'k1')];
    // Biên bản d thuộc hợp đồng k0 (toà cũ): gửi kèm hồ sơ k1 là nộp nhầm giấy sang phường khác.
    expect(pickDeregistrationFiles(files, 'k1').map(x => x.id)).toEqual(['c']);
    expect(pickDeregistrationFiles(files, 'k0').map(x => x.id)).toEqual(['b', 'd']);
  });
  it('không có ảnh nào thì trả rỗng để gói xoá báo thiếu', () => {
    expect(pickDeregistrationFiles([f('a', 'CT01', 'k1')], 'k1')).toEqual([]);
  });
});
