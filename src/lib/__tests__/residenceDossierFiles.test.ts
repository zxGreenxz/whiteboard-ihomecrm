// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const boundary = vi.hoisted(() => ({
  uploadFile: vi.fn(),
  deleteFile: vi.fn(),
  getSessionUser: vi.fn(),
  from: vi.fn(),
}));

vi.mock('@/lib/storage', () => ({
  uploadFile: boundary.uploadFile,
  deleteFile: boundary.deleteFile,
  getPublicUrl: (b: string, p: string) => `https://x.supabase.co/storage/v1/object/public/${b}/${p}`,
  parseStorageRef: (v: string) => {
    const m = v.match(/\/object\/public\/([^/]+)\/(.+)$/);
    return m ? { bucket: m[1], path: m[2] } : null;
  },
  sanitizeStorageFileName: (n: string) => n.replace(/[^a-zA-Z0-9._-]/g, '_'),
}));
vi.mock('@/lib/authSession', () => ({ getSessionUser: boundary.getSessionUser }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: boundary.from } }));

import {
  DossierFileError, dossierStorageValue, listCustomerDossierFiles, removeDossierFile,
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
  beforeEach(() => {
    boundary.from.mockReset();
    boundary.uploadFile.mockReset();
    boundary.deleteFile.mockReset();
    boundary.getSessionUser.mockResolvedValue({ id: 'user-1' });
    boundary.uploadFile.mockResolvedValue('https://x.supabase.co/storage/v1/object/public/residence-docs/user-1/ct01/1-nguyengiabinhct011.jpg');
  });

  it('đặt tên theo khách, giữ ảnh gốc, rồi ghi dòng bảng', async () => {
    const buildings = table({ data: { organization_id: 'org-1', name: '950NK' }, error: null });
    const inserted = { id: 'f1', kind: 'CT01', object_name: 'user-1/ct01/1-nguyengiabinhct011.jpg', bucket_id: 'residence-docs' };
    const dem = table({ data: [], error: null });      // lần 1: đếm ảnh đã có
    const files = table({ data: inserted, error: null }); // lần 2: chèn dòng mới
    let lanGoi = 0;
    boundary.from.mockImplementation((t: string) => {
      if (t === 'buildings') return buildings;
      lanGoi += 1;
      return lanGoi === 1 ? dem : files;
    });

    const out = await uploadDossierFile({
      kind: 'CT01', buildingId: 'b1', customerId: 'c1', contractId: 'ct1', customerName: 'Nguyễn Gia Bình',
      file: new File(['x'], 'IMG_20260915_1.jpg', { type: 'image/jpeg' }),
    });

    expect(boundary.uploadFile.mock.calls[0][0]).toBe('residence-docs');
    expect(boundary.uploadFile.mock.calls[0][1]).toMatch(/^user-1\/ct01\/\d+-[a-f0-9-]{36}-nguyengiabinhct011\.jpg$/);
    // Cổng DVC từ chối WebP nên phải giữ nguyên byte gốc.
    expect(boundary.uploadFile.mock.calls[0][3]).toMatchObject({ imagePolicy: 'identity-original', resilient: { readableBeforeAttach: false } });
    expect(files.insert.mock.calls[0][0]).toMatchObject({
      kind: 'CT01', building_id: 'b1', organization_id: 'org-1', customer_id: 'c1', contract_id: 'ct1',
      content_type: 'image/jpeg', created_by: 'user-1', file_name: 'nguyengiabinhct011.jpg',
    });
    expect(out).toEqual(inserted);
  });

  it('tệp trùng tên mà kho chưa cho kiểm: cho chọn lại và không chèn dòng hồ sơ', async () => {
    const buildings = table({ data: { organization_id: 'org-1' }, error: null });
    const files = table({ data: [], error: null });
    boundary.from.mockImplementation((name: string) => name === 'buildings' ? buildings : files);
    boundary.uploadFile.mockRejectedValueOnce(new FinancialWorkflowError('Trùng tên', 'failure', [], new UploadRejectedError(409, 'Duplicate')));
    await expect(uploadDossierFile({ kind: 'CT01', buildingId: 'b1', customerId: 'c1', file: new File(['x'], 'a.png', { type: 'image/png' }) }))
      .rejects.toMatchObject({ outcome: 'failure', message: expect.stringContaining('Chọn lại ảnh') });
    expect(files.insert).not.toHaveBeenCalled();
  });

  it('ảnh chủ quyền không gắn khách và lấy tên toà từ database', async () => {
    const buildings = table({ data: { organization_id: 'org-1', name: '950NK' }, error: null });
    const files = table({ data: [], error: null });
    const filesInsert = table({ data: { id: 'f2', object_name: 'user-1/ct01/1-nguyengiabinhct011.jpg', bucket_id: 'residence-docs' }, error: null });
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
    expect(boundary.uploadFile).not.toHaveBeenCalled();
  });

  it('từ chối WebP vì Cổng DVC không nhận', async () => {
    await expect(uploadDossierFile({ kind: 'OWNERSHIP', buildingId: 'b1', file: new File(['x'], 'a.webp', { type: 'image/webp' }) }))
      .rejects.toThrow(/JPG hoặc PNG/);
    expect(boundary.uploadFile).not.toHaveBeenCalled();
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
    expect(boundary.deleteFile).toHaveBeenCalledWith('residence-docs', 'user-1/ct01/1-nguyengiabinhct011.jpg');
  });

  // Mỗi lần from('residence_dossier_files') là một truy vấn mới: đếm ảnh trả [], chèn trả dòng mới.
  function filesTable(inserted: unknown) {
    return () => {
      const chain = table({ data: [], error: null });
      chain.insert = vi.fn(() => { chain.then = (res) => res({ data: inserted, error: null }); return chain; });
      return chain;
    };
  }
  const lease = () => uploadDossierFile({ kind: 'LEASE', buildingId: 'b1', customerId: 'c1', file: new File(['x'], 'image.jpg', { type: 'image/jpeg' }) });

  it('lần tải dở trước (mạng rớt, trang tải lại) không chặn mãi lần tải sau trên cùng máy', async () => {
    const buildings = table({ data: { organization_id: 'org-1', name: '950NK' }, error: null });
    const inserted = { id: 'f9', kind: 'LEASE', object_name: 'user-1/ct01/1-nguyengiabinhct011.jpg', bucket_id: 'residence-docs' };
    const files = filesTable(inserted);
    boundary.from.mockImplementation((t: string) => (t === 'buildings' ? buildings : files()));
    boundary.uploadFile.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    await expect(lease()).rejects.toThrow(/chưa xác nhận được ảnh đã lưu/i);
    expect(dauCho()).toHaveLength(1);

    // Prod 16/10: lần sau báo "Chưa xác nhận xong yêu cầu tải ảnh hồ sơ trước đó" mãi mãi.
    await expect(lease()).resolves.toEqual(inserted);
    expect(boundary.uploadFile).toHaveBeenCalledTimes(2);
    expect(dauCho()).toEqual([]);
  });

  it('kho từ chối hẳn thì giữ đúng lý do và không để lại dấu chờ', async () => {
    const buildings = table({ data: { organization_id: 'org-1', name: '950NK' }, error: null });
    boundary.from.mockImplementation((t: string) => (t === 'buildings' ? buildings : filesTable(null)()));
    boundary.uploadFile.mockRejectedValueOnce(new FinancialWorkflowError('Máy chủ đã từ chối tải tệp.', 'failure', []));
    await expect(lease()).rejects.toThrow('Máy chủ đã từ chối tải tệp.');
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
