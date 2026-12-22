// Customer and expiring-contract tools use the typed server RPC boundary.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
const from = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc, from } }));

const { buildRegistryDefinitions } = await import('../tools/registry');
const {
  COPILOT_ROLLOUT_CONTRACTS,
  KHOA_ROLLOUT_THONG_BAO,
  KHOA_ROLLOUT_KHU_VUC,
  KHOA_ROLLOUT_CONG_TO,
  KHOA_ROLLOUT_DANH_SACH_SALE,
  KHOA_ROLLOUT_THANH_VIEN_VAI_TRO,
  KHOA_ROLLOUT_KHO_TAI_SAN,
  KHOA_ROLLOUT_NHA_CUNG_CAP,
  KHOA_ROLLOUT_LOAI_TAI_SAN,
  KHOA_ROLLOUT_LOAI_CONG_VIEC,
  KHOA_ROLLOUT_DANH_SACH_TANG,
  KHOA_ROLLOUT_DANH_SACH_HOTLINE,
  KHOA_ROLLOUT_DINH_MUC_DICH_VU,
  KHOA_ROLLOUT_BAO_TRI_TAI_SAN,
  KHOA_ROLLOUT_DANH_SACH_TOA_NHA,
  KHOA_ROLLOUT_TRANG_THAI_GACH_NO_TU_DONG,
} = await import('../featureFlags');
import type { PermissionsMap } from '@/lib/permissions';

/**
 * Ba trường `ToolCtx` không liên quan tới điều đang đo — khai một lần.
 *
 * `isSuperAdmin: false` là mặc định CÓ CHỦ Ý: tool `superAdminOnly` phải vắng mặt
 * trừ khi một ca nói rõ người dùng là super admin.
 */
const CTX_NEN = { threadId: null, generation: 0, isSuperAdmin: false };

const SUPER = { __superadmin: true } as unknown as PermissionsMap;
const ORG = 'aaaa0000-0000-4000-8000-000000000001';
const ctx = { ...CTX_NEN, perms: SUPER, organizationId: ORG };

const tool = (name: string) => {
  const found = buildRegistryDefinitions().find((candidate) => candidate.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
};

describe('danh_sach_khu_vuc - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls the scoped directory RPC with the selected organization, bounded query and cap', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, khu_vuc: [] }, error: null });
    await tool('danh_sach_khu_vuc').execute({ tu_khoa: '  Quan 1  ', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_area_directory_v1', {
      p_organization_id: ORG,
      p_query: 'Quan 1',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats only area and accessible building facts', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        khu_vuc: [{ khu_vuc_id: 'a1', ma: 'Q1', ten: 'Quận 1', so_toa: 2, toa_nha: ['A', 'B'] }],
      },
      error: null,
    });
    const result = await tool('danh_sach_khu_vuc').execute({ so_luong: 20 }, ctx);
    expect(result).toContain('Quận 1');
    expect(result).toContain('Q1');
    expect(result).toContain('A, B');
    expect(result).toContain('/buildings');
  });

  it('keeps empty and RPC-error results explicit', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, khu_vuc: [] }, error: null });
    await expect(tool('danh_sach_khu_vuc').execute({ so_luong: 20 }, ctx)).resolves.toMatch(/không có khu vực/i);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('danh_sach_khu_vuc').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });

  it('uses its own rollout key instead of borrowing the buildings switch', () => {
    expect(tool('danh_sach_khu_vuc').rolloutKey).toBe(KHOA_ROLLOUT_KHU_VUC);
    expect(COPILOT_ROLLOUT_CONTRACTS.some((entry) => entry.contractId === KHOA_ROLLOUT_KHU_VUC)).toBe(true);
  });
});

describe('danh_sach_cong_to - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls the scoped meter directory RPC with selected organization, safe type filter and cap', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, cong_to: [] }, error: null });
    await tool('danh_sach_cong_to').execute({ tu_khoa: '  CT-N01  ', loai: 'nuoc', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_meter_directory_v1', {
      p_organization_id: ORG,
      p_query: 'CT-N01',
      p_meter_type: 'WATER',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats only operational meter and latest-reading facts', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        cong_to: [
          {
            cong_to_id: 'm1',
            ma: 'CT-N01',
            ten: 'Nước phòng 101',
            loai: 'WATER',
            trang_thai: 'ACTIVE',
            chi_so_dau: 10,
            ngay_lap: '2026-01-01',
            toa_nha: 'Toà A',
            phong: '101',
            chi_so_moi_nhat: { ky: '2026-08', chi_so_cuoi: 28, ngay_ghi: '2026-08-31', trang_thai: 'APPROVED' },
          },
        ],
      },
      error: null,
    });
    const result = await tool('danh_sach_cong_to').execute({ so_luong: 20 }, ctx);
    expect(result).toContain('CT-N01');
    expect(result).toContain('Nước');
    expect(result).toContain('phòng 101');
    expect(result).toContain('28');
    expect(result).toContain('/settings/meters');
  });

  it('keeps empty and RPC-error results explicit', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, cong_to: [] }, error: null });
    await expect(tool('danh_sach_cong_to').execute({ so_luong: 20 }, ctx)).resolves.toMatch(/không có công tơ/i);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('danh_sach_cong_to').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });

  it('uses a dedicated rollout key with the meters.view permission', () => {
    expect(tool('danh_sach_cong_to').rolloutKey).toBe(KHOA_ROLLOUT_CONG_TO);
    expect(tool('danh_sach_cong_to').requiredPermission).toEqual({ module: 'meters', action: 'view' });
    expect(COPILOT_ROLLOUT_CONTRACTS.some((entry) => entry.contractId === KHOA_ROLLOUT_CONG_TO)).toBe(true);
  });
});

describe('thong_bao_gan_day - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls the own-notification RPC with the selected organization and bounded unread filter', async () => {
    rpc.mockResolvedValue({
      data: { gioi_han: 20, tong_chua_doc: 0, so_luong: 0, thong_bao: [] },
      error: null,
    });
    await tool('thong_bao_gan_day').execute({ chi_chua_doc: true, so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_notification_feed_v1', {
      p_organization_id: ORG,
      p_unread_only: true,
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats only notification category, read state and time', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        tong_chua_doc: 1,
        so_luong: 1,
        thong_bao: [
          {
            thong_bao_id: 'n1',
            loai: 'ACTION_REQUIRED',
            trang_thai: 'PENDING',
            thoi_diem: '2026-09-08T10:00:00Z',
          },
        ],
      },
      error: null,
    });
    const result = await tool('thong_bao_gan_day').execute({ so_luong: 20 }, ctx);
    expect(result).toContain('Cần xử lý');
    expect(result).toContain('chưa đọc');
    expect(result).toContain('1 thông báo chưa đọc');
    expect(result).toContain('/notifications');
  });

  it('keeps empty and RPC-error results explicit', async () => {
    rpc.mockResolvedValueOnce({
      data: { gioi_han: 20, tong_chua_doc: 0, so_luong: 0, thong_bao: [] },
      error: null,
    });
    await expect(tool('thong_bao_gan_day').execute({ so_luong: 20 }, ctx)).resolves.toMatch(/không có thông báo/i);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('thong_bao_gan_day').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });

  it('uses a dedicated rollout key with the notifications.view permission', () => {
    expect(tool('thong_bao_gan_day').rolloutKey).toBe(KHOA_ROLLOUT_THONG_BAO);
    expect(tool('thong_bao_gan_day').requiredPermission).toEqual({ module: 'notifications', action: 'view' });
    expect(COPILOT_ROLLOUT_CONTRACTS.some((entry) => entry.contractId === KHOA_ROLLOUT_THONG_BAO)).toBe(true);
  });
});

describe('danh_sach_phong_sale - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls the scoped sale-listing RPC with a selected organization and bounded filters', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, phong_sale: [] }, error: null });
    await tool('danh_sach_phong_sale').execute(
      { tu_khoa: '  A101  ', loai_danh_sach: 'khach_nho_sale', so_luong: 20 },
      ctx,
    );
    expect(rpc).toHaveBeenCalledWith('copilot_sale_listing_directory_v1', {
      p_organization_id: ORG,
      p_query: 'A101',
      p_listing_kind: 'PASS',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats only safe sale availability facts and never customer contact or policy text', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 2,
        phong_sale: [
          {
            phong_id: 'r1', ma: 'A101', ten: '101', toa_nha: 'Toà A', tang: 1,
            gia_thue: 5200000, tien_coc: 5200000, dien_tich: 28, loai_phong: 'Studio',
            trang_thai_sale: 'AVAILABLE', ngay_trong: null,
          },
          {
            phong_id: 'r2', ma: 'B202', ten: '202', toa_nha: 'Toà B', tang: 2,
            gia_thue: 6100000, tien_coc: 6100000, dien_tich: 32, loai_phong: '1PN',
            trang_thai_sale: 'PASS', ngay_trong: '2026-10-01',
          },
        ],
      },
      error: null,
    });
    const result = await tool('danh_sach_phong_sale').execute({ so_luong: 20 }, ctx);
    expect(result).toContain('A101');
    expect(result).toContain('trống ngay');
    expect(result).toContain('B202');
    expect(result).toContain('khách nhờ sale');
    expect(result).toContain('2026-10-01');
    expect(result).toContain('/sale-phong');
    expect(result).not.toContain('0901234567');
    expect(result).not.toContain('chính sách riêng');
  });

  it('keeps empty and RPC-error results explicit', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, phong_sale: [] }, error: null });
    await expect(tool('danh_sach_phong_sale').execute({ so_luong: 20 }, ctx)).resolves.toMatch(
      /không có phòng sale/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('danh_sach_phong_sale').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });

  it('uses the dedicated sale rollout key and sale_phong.view permission', () => {
    expect(tool('danh_sach_phong_sale').rolloutKey).toBe(KHOA_ROLLOUT_DANH_SACH_SALE);
    expect(tool('danh_sach_phong_sale').requiredPermission).toEqual({ module: 'sale_phong', action: 'view' });
    expect(COPILOT_ROLLOUT_CONTRACTS.some((entry) => entry.contractId === KHOA_ROLLOUT_DANH_SACH_SALE)).toBe(true);
  });
});

describe('danh_sach_thanh_vien_vai_tro - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls the selected-organization member-role RPC with bounded non-PII filters', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, thanh_vien: [], vai_tro: [] }, error: null });
    await tool('danh_sach_thanh_vien_vai_tro').execute(
      { trang_thai: 'dang_hoat_dong', loai_thanh_vien: 'nhan_vien', chi_chua_gan_vai_tro: true, so_luong: 20 },
      ctx,
    );
    expect(rpc).toHaveBeenCalledWith('copilot_member_role_directory_v1', {
      p_organization_id: ORG,
      p_member_status: 'ACTIVE',
      p_member_type: 'STAFF',
      p_only_without_roles: true,
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats the redacted member-role state and never leaks names, email or permission keys', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        tong_hop: { thanh_vien: 4, dang_hoat_dong: 3, chua_gan_vai_tro: 1 },
        thanh_vien: [
          {
            ma_thanh_vien: 'TV-A1B2C3D4', loai: 'STAFF', trang_thai: 'ACTIVE',
            vai_tro: ['Quản lý toà'], so_quyen_hieu_luc: 12,
            email: 'private@example.com', full_name: 'Nguyễn Bí Mật', permission_key: 'users.edit',
          },
        ],
        vai_tro: [
          {
            ten: 'Quản lý toà', he_thong: false, trang_thai: 'ACTIVE',
            so_thanh_vien: 2, so_quyen_cho_phep: 12, so_quyen_cam: 1,
          },
        ],
      },
      error: null,
    });
    const result = await tool('danh_sach_thanh_vien_vai_tro').execute({ so_luong: 20 }, ctx);
    expect(result).toContain('TV-A1B2C3D4');
    expect(result).toContain('nhân viên');
    expect(result).toContain('đang hoạt động');
    expect(result).toContain('Quản lý toà');
    expect(result).toContain('12 quyền hiệu lực');
    expect(result).toContain('/settings/members');
    expect(result).not.toContain('private@example.com');
    expect(result).not.toContain('Nguyễn Bí Mật');
    expect(result).not.toContain('users.edit');
  });

  it('keeps empty and RPC-error results explicit', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, thanh_vien: [], vai_tro: [] }, error: null });
    await expect(tool('danh_sach_thanh_vien_vai_tro').execute({ so_luong: 20 }, ctx)).resolves.toMatch(
      /không có thành viên/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('danh_sach_thanh_vien_vai_tro').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });

  it('uses the dedicated member-role rollout key and users.view permission', () => {
    expect(tool('danh_sach_thanh_vien_vai_tro').rolloutKey).toBe(KHOA_ROLLOUT_THANH_VIEN_VAI_TRO);
    expect(tool('danh_sach_thanh_vien_vai_tro').requiredPermission).toEqual({ module: 'users', action: 'view' });
    expect(COPILOT_ROLLOUT_CONTRACTS.some((entry) => entry.contractId === KHOA_ROLLOUT_THANH_VIEN_VAI_TRO)).toBe(true);
  });
});

describe('tim_khach_hang - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_customer_search_v1 with selected org and search text', async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    await tool('tim_khach_hang').execute({ tu_khoa: 'An' }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_customer_search_v1', {
      p_organization_id: ORG,
      p_search: 'An',
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats flat safe rows and masks the phone', async () => {
    rpc.mockResolvedValue({
      data: [
        {
          customer_id: 'c1',
          customer_name: 'Nguyen An',
          phone: '0901234567',
          room_name: 'A101',
          building_name: 'Toa A',
        },
      ],
      error: null,
    });
    const result = await tool('tim_khach_hang').execute({ tu_khoa: 'An' }, ctx);
    expect(result).toContain('Nguyen An');
    expect(result).toContain('A101');
    expect(result).toContain('Toa A');
    expect(result).not.toContain('0901234567');
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({ data: [], error: null });
    await expect(tool('tim_khach_hang').execute({ tu_khoa: 'none' }, ctx)).resolves.toMatch(/kh.ng t.m th.y/i);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('tim_khach_hang').execute({ tu_khoa: 'An' }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('hop_dong_sap_het_han - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_expiring_contracts_v1 with local date and window', async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    await tool('hop_dong_sap_het_han').execute({ so_ngay: 30 }, ctx);
    expect(rpc).toHaveBeenCalledWith(
      'copilot_expiring_contracts_v1',
      expect.objectContaining({ p_organization_id: ORG, p_window_days: 30 }),
    );
    expect(rpc.mock.calls[0][1].p_as_of_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(from).not.toHaveBeenCalled();
  });

  it('formats flat rows with representative name and links', async () => {
    rpc.mockResolvedValue({
      data: [
        {
          contract_id: 'h1',
          contract_number: 'HD001',
          customer_name: 'Nguoi Dai Dien',
          end_date: '2026-09-01',
          effective_end_date: '2026-09-01',
          room_name: 'B202',
          building_name: 'Toa B',
        },
      ],
      error: null,
    });
    const result = await tool('hop_dong_sap_het_han').execute({ so_ngay: 30 }, ctx);
    expect(result).toContain('Nguoi Dai Dien');
    expect(result).toContain('B202');
    expect(result).toContain('Toa B');
    expect(result).toContain('/contracts/h1');
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({ data: [], error: null });
    await expect(tool('hop_dong_sap_het_han').execute({ so_ngay: 7 }, ctx)).resolves.toContain('7');
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('hop_dong_sap_het_han').execute({ so_ngay: 7 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('tim_hop_dong - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_contract_search_v1 with org, folded filters and the row cap', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, hop_dong: [] }, error: null });
    await tool('tim_hop_dong').execute({ tu_khoa: ' HD001 ', trang_thai: 'dang_thue', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_contract_search_v1', {
      p_organization_id: ORG,
      p_query: 'HD001',
      // The tool sends the DB enum, never the user-facing Vietnamese key.
      p_status: 'ACTIVE',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('sends null instead of an empty filter', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, hop_dong: [] }, error: null });
    await tool('tim_hop_dong').execute({ tu_khoa: '   ', so_luong: 20 }, ctx);
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_query: null, p_status: null });
  });

  it('formats safe flat rows with a deep link', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        hop_dong: [
          {
            hop_dong_id: 'h1',
            so_hop_dong: 'HD001',
            khach_hang: 'Nguyen An',
            phong: 'A101',
            toa_nha: 'Toa A',
            ngay_bat_dau: '2026-01-01',
            ngay_ket_thuc: '2026-12-31',
            trang_thai: 'ACTIVE',
            tien_thue: 5000000,
            tien_coc: 5000000,
            coc_da_thu: 5000000,
          },
        ],
      },
      error: null,
    });
    const result = await tool('tim_hop_dong').execute({ so_luong: 20 }, ctx);
    expect(result).toContain('HD001');
    expect(result).toContain('Nguyen An');
    expect(result).toContain('A101');
    expect(result).toContain('/contracts/h1');
    expect(result).toContain('đang thuê');
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, hop_dong: [] }, error: null });
    await expect(tool('tim_hop_dong').execute({ tu_khoa: 'none', so_luong: 20 }, ctx)).resolves.toMatch(
      /kh.ng t.m th.y/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('tim_hop_dong').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('chi_tiet_hop_dong - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_contract_detail_v1 with the selected org and the contract id', async () => {
    rpc.mockResolvedValue({ data: { tim_thay: false, hop_dong: null, hoa_don: [] }, error: null });
    await tool('chi_tiet_hop_dong').execute(
      { hop_dong_id: 'aaaa4000-0000-4000-8000-000000000011' },
      ctx,
    );
    expect(rpc).toHaveBeenCalledWith('copilot_contract_detail_v1', {
      p_organization_id: ORG,
      p_contract_id: 'aaaa4000-0000-4000-8000-000000000011',
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('answers not-found and out-of-scope the same way', async () => {
    rpc.mockResolvedValue({ data: { tim_thay: false, hop_dong: null, hoa_don: [] }, error: null });
    const result = await tool('chi_tiet_hop_dong').execute(
      { hop_dong_id: 'aaaa4000-0000-4000-8000-000000000011' },
      ctx,
    );
    expect(result).toMatch(/kh.ng t.m th.y/i);
    expect(result).not.toMatch(/kh.ng c. quy.n|permission/i);
  });

  it('renders the deposit ledger and the latest invoices', async () => {
    rpc.mockResolvedValue({
      data: {
        tim_thay: true,
        hop_dong: {
          hop_dong_id: 'h1',
          so_hop_dong: 'HD001',
          khach_hang: 'Nguyen An',
          so_nguoi_o: 2,
          phong: 'A101',
          toa_nha: 'Toa A',
          ngay_ky: '2025-12-20',
          ngay_bat_dau: '2026-01-01',
          ngay_ket_thuc: '2026-12-31',
          ngay_ket_thuc_thuc_te: null,
          ngay_du_kien_tra_phong: null,
          trang_thai: 'ACTIVE',
          chu_ky_thanh_toan: 'MONTHLY',
          tien_thue: 5000000,
          tien_coc: 5000000,
          coc_da_thu: 3000000,
          coc_con_thieu: 2000000,
        },
        hoa_don: [
          {
            hoa_don_id: 'i1',
            so_hoa_don: 'HD-2026-07',
            ky: '2026-07',
            han_thanh_toan: '2026-07-05',
            tong_tien: 5500000,
            da_tra: 5500000,
            con_lai: 0,
            trang_thai: 'PAID',
          },
        ],
      },
      error: null,
    });
    const result = await tool('chi_tiet_hop_dong').execute(
      { hop_dong_id: 'aaaa4000-0000-4000-8000-000000000011' },
      ctx,
    );
    expect(result).toContain('HD001');
    expect(result).toContain('HD-2026-07');
    expect(result).toMatch(/c.n thi.u/i);
    expect(result).toContain('/contracts/h1');
  });
});

describe('tim_phieu_thu_chi - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_income_expense_search_v1 with mapped enums and the row cap', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, phieu: [] }, error: null });
    await tool('tim_phieu_thu_chi').execute(
      { tu_khoa: 'dien', tu_ngay: '2026-07-01', den_ngay: '2026-07-31', loai: 'chi', trang_thai: 'cho_xet', so_luong: 20 },
      ctx,
    );
    expect(rpc).toHaveBeenCalledWith('copilot_income_expense_search_v1', {
      p_organization_id: ORG,
      p_query: 'dien',
      p_tu: '2026-07-01',
      p_den: '2026-07-31',
      p_loai: 'EXPENSE',
      p_trang_thai: 'UNAPPROVED',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('masks the cashbook name because account numbers live inside it', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        phieu: [
          {
            phieu_id: 'p1',
            ma_phieu: 'PC-0001',
            loai: 'EXPENSE',
            ten: 'Tien dien thang 7',
            so_tien: 1200000,
            ngay: '2026-07-10',
            hang_muc: 'Dien nuoc',
            so_quy: 'TK 19036789456013 VCB',
            trang_thai: 'UNAPPROVED',
            trang_thai_ghi_nhan: 'UNPOSTED',
            nguoi_tao: 'Ke toan A',
            toa_nha: 'Toa A',
          },
        ],
      },
      error: null,
    });
    const result = await tool('tim_phieu_thu_chi').execute({ so_luong: 20 }, ctx);
    expect(result).toContain('PC-0001');
    expect(result).toContain('Dien nuoc');
    expect(result).not.toContain('19036789456013');
    expect(result).toContain('/income-expense');
  });

  it('returns explicit absence with the canonical cashbook route for an empty result', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, phieu: [] }, error: null });
    await expect(tool('tim_phieu_thu_chi').execute({ so_luong: 20 }, ctx)).resolves.toBe(
      'Không tìm thấy phiếu thu chi nào khớp điều kiện.\n[link: /income-expense]',
    );
  });

  it('preserves RPC error behavior', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('tim_phieu_thu_chi').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('hop_cho_duyet - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_pending_requests_v1 with the selected org and the row cap', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, hop_cho: [] }, error: null });
    await tool('hop_cho_duyet').execute({ so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_pending_requests_v1', {
      p_organization_id: ORG,
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('lists what is waiting and points at the human screen', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        hop_cho: [
          {
            yeu_cau_id: 'r1',
            gui_luc: '2026-07-10T03:00:00Z',
            so_tien: 1200000,
            phieu_id: 'p1',
            ma_phieu: 'PC-0001',
            ten_phieu: 'Tien dien thang 7',
            loai: 'EXPENSE',
            nguoi_lap: 'Ke toan A',
            buoc: 1,
          },
        ],
      },
      error: null,
    });
    const result = await tool('hop_cho_duyet').execute({ so_luong: 20 }, ctx);
    expect(result).toContain('PC-0001');
    expect(result).toContain('Ke toan A');
    // Màn Chờ duyệt đã bỏ 25/11/2026 (duyệt một đường ở Thu chi): hộp chờ dẫn về Thu chi.
    expect(result).toContain('[link: /income-expense]');
    expect(result).not.toContain('/approvals');
  });

  it('says the inbox is empty instead of returning nothing', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, hop_cho: [] }, error: null });
    await expect(tool('hop_cho_duyet').execute({ so_luong: 20 }, ctx)).resolves.toMatch(/kh.ng c. phi.u/i);
  });
});

describe('tim_khach_hen - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_lead_search_v1 with the DB enum, never the Vietnamese key', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, khach_hen: [] }, error: null });
    await tool('tim_khach_hen').execute({ tu_khoa: '  An  ', trang_thai: 'da_hen', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_lead_search_v1', {
      p_organization_id: ORG,
      p_query: 'An',
      p_trang_thai: 'B2_APPOINTMENT',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('sends null instead of an empty filter', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, khach_hen: [] }, error: null });
    await tool('tim_khach_hen').execute({ tu_khoa: '   ', so_luong: 20 }, ctx);
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_query: null, p_trang_thai: null });
  });

  it('masks the phone the same way the customer tool does', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        khach_hen: [
          {
            khach_hen_id: 'l1',
            khach_hang: 'Nguyen An',
            dien_thoai: '0901234567',
            trang_thai: 'B2_APPOINTMENT',
            nguon: 'ZALO',
            toa_nha: 'Toa A',
            phong: 'A101',
            ngay_hen: '2026-09-05',
            lien_he_cuoi: null,
            hen_lien_he_toi: '2026-09-04',
            ngan_sach_tu: 3000000,
            ngan_sach_den: 5000000,
            ngay_tao: '2026-09-01',
          },
        ],
      },
      error: null,
    });
    const result = await tool('tim_khach_hen').execute({ so_luong: 20 }, ctx);
    expect(result).toContain('Nguyen An');
    expect(result).toContain('A101');
    expect(result).not.toContain('0901234567');
    expect(result).toContain('/leads');
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, khach_hen: [] }, error: null });
    await expect(tool('tim_khach_hen').execute({ tu_khoa: 'none', so_luong: 20 }, ctx)).resolves.toMatch(
      /kh.ng t.m th.y/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('tim_khach_hen').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('chi_so_cong_to - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_meter_readings_v1 with the settlement month and the row cap', async () => {
    rpc.mockResolvedValue({
      data: { ky: '2026-07', gioi_han: 20, so_luong: 0, tong_hop: [], chi_so: [] },
      error: null,
    });
    await tool('chi_so_cong_to').execute({ ky: '2026-07', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_meter_readings_v1', {
      p_organization_id: ORG,
      p_ky: '2026-07',
      p_building_id: null,
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('reports the period total from tong_hop, not from the capped list', async () => {
    // The list is one row; the period total says 75. A formatter that counted the
    // rows it printed would answer 20 here and be wrong by construction.
    rpc.mockResolvedValue({
      data: {
        ky: '2026-07',
        gioi_han: 1,
        so_luong: 1,
        tong_hop: [{ loai: 'ELECTRICITY', so_dong: 3, tong_tieu_thu: 75 }],
        chi_so: [
          {
            chi_so_id: 'm1',
            ma_phieu: 'CS-001',
            toa_nha: 'Toa A',
            phong: 'A101',
            loai: 'ELECTRICITY',
            chi_so_dau: 100,
            chi_so_cuoi: 120,
            tieu_thu: 20,
            ngay_ghi: '2026-07-31',
            trang_thai: 'UNAPPROVED',
          },
        ],
      },
      error: null,
    });
    const result = await tool('chi_so_cong_to').execute({ ky: '2026-07', so_luong: 1 }, ctx);
    expect(result).toContain('2026-07');
    expect(result).toContain('75');
    expect(result).toContain('A101');
    expect(result).toContain('/meter-readings');
  });

  it('says the period is empty instead of returning nothing', async () => {
    rpc.mockResolvedValue({
      data: { ky: '2099-01', gioi_han: 20, so_luong: 0, tong_hop: [], chi_so: [] },
      error: null,
    });
    await expect(tool('chi_so_cong_to').execute({ ky: '2099-01', so_luong: 20 }, ctx)).resolves.toContain(
      '2099-01',
    );
  });
});

describe('tim_xe - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_vehicle_search_v1 with the selected org and the row cap', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, xe: [] }, error: null });
    await tool('tim_xe').execute({ tu_khoa: '59P1-12345', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_vehicle_search_v1', {
      p_organization_id: ORG,
      p_query: '59P1-12345',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats plate, owner and room with a deep link', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        xe: [
          {
            xe_id: 'v1',
            bien_so: '59P1-12345',
            loai_xe: 'MOTORBIKE',
            mo_ta: 'Honda Vision do',
            chu_xe: 'Nguyen An',
            phong: 'A101',
            toa_nha: 'Toa A',
            phi_gui: 100000,
            ma_the: 'THE-01',
          },
        ],
      },
      error: null,
    });
    const result = await tool('tim_xe').execute({ so_luong: 20 }, ctx);
    expect(result).toContain('59P1-12345');
    expect(result).toContain('Nguyen An');
    expect(result).toMatch(/xe m.y/i);
    expect(result).toContain('/vehicles');
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, xe: [] }, error: null });
    await expect(tool('tim_xe').execute({ tu_khoa: 'none', so_luong: 20 }, ctx)).resolves.toMatch(
      /kh.ng t.m th.y/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('tim_xe').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('cong_viec - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_tasks_v1 with the DB status and the row cap', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, cong_viec: [] }, error: null });
    await tool('cong_viec').execute({ trang_thai: 'dang_lam', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_tasks_v1', {
      p_organization_id: ORG,
      p_trang_thai: 'IN_PROGRESS',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('marks the caller own job and flags an overdue one', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        cong_viec: [
          {
            cong_viec_id: 'j1',
            ma: 'CV-001',
            tieu_de: 'Sua voi nuoc',
            trang_thai: 'IN_PROGRESS',
            muc_do: 'URGENT',
            loai: 'Sua chua',
            nguoi_lam: 'Tho A',
            cua_toi: true,
            han: '2020-01-01T00:00:00Z',
            phong: 'A101',
            toa_nha: 'Toa A',
          },
        ],
      },
      error: null,
    });
    const result = await tool('cong_viec').execute({ so_luong: 20 }, ctx);
    expect(result).toContain('CV-001');
    expect(result).toContain('BẠN làm');
    expect(result).toMatch(/qu. h.n/i);
    expect(result).toContain('/tasks');
  });

  it('says there is nothing instead of returning an empty list', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, cong_viec: [] }, error: null });
    await expect(tool('cong_viec').execute({ so_luong: 20 }, ctx)).resolves.toMatch(/kh.ng c. c.ng vi.c/i);
  });
});

describe('ton_kho_vat_tu - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_material_stock_v1 with the selected org and the row cap', async () => {
    rpc.mockResolvedValue({
      data: { gioi_han: 20, so_luong: 0, tong_hop: { so_mat_hang: 0, so_mat_hang_thieu: 0, gia_tri_ton: 0 }, vat_tu: [] },
      error: null,
    });
    await tool('ton_kho_vat_tu').execute({ tu_khoa: ' bong den ', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_material_stock_v1', {
      p_organization_id: ORG,
      p_query: 'bong den',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('reports the whole-set totals next to the capped list', async () => {
    // 40 matching items, one row shown. The summary line must say 40, because the
    // number the model repeats to a human comes from the server aggregate and not
    // from counting what happened to fit.
    rpc.mockResolvedValue({
      data: {
        gioi_han: 1,
        so_luong: 1,
        tong_hop: { so_mat_hang: 40, so_mat_hang_thieu: 7, gia_tri_ton: 12000000 },
        vat_tu: [
          {
            vat_tu_id: 'm1',
            ma: 'VT-001',
            ten: 'Bong den LED',
            nhom: 'Dien',
            don_vi: 'cai',
            ton_kho: 2,
            muc_dat_lai: 10,
            duoi_muc: true,
            gia_binh_quan: 50000,
            gia_tri_ton: 100000,
          },
        ],
      },
      error: null,
    });
    const result = await tool('ton_kho_vat_tu').execute({ so_luong: 1 }, ctx);
    expect(result).toContain('40');
    expect(result).toContain('7');
    expect(result).toContain('Bong den LED');
    expect(result).toMatch(/d..i m.c/i);
    expect(result).toContain('/materials');
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({
      data: { gioi_han: 20, so_luong: 0, tong_hop: { so_mat_hang: 0, so_mat_hang_thieu: 0, gia_tri_ton: 0 }, vat_tu: [] },
      error: null,
    });
    await expect(tool('ton_kho_vat_tu').execute({ tu_khoa: 'none', so_luong: 20 }, ctx)).resolves.toMatch(
      /kh.ng t.m th.y/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('ton_kho_vat_tu').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('danh_sach_tai_san - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls the scoped asset RPC with selected organization, trimmed query and row cap', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, tai_san: [] }, error: null });
    await tool('danh_sach_tai_san').execute({ tu_khoa: '  Máy bơm  ', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_asset_directory_v1', {
      p_organization_id: ORG,
      p_query: 'Máy bơm',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats only safe inventory, placement, condition and latest-maintenance facts', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        tai_san: [
          {
            tai_san_id: 'a1',
            ma: 'TS-001',
            ten: 'Máy bơm nước',
            nhom: 'Thiết bị',
            tinh_trang: 'GOOD',
            so_luong: 2,
            toa_nha: 'Toà A',
            phong: 'A101',
            bao_tri_gan_nhat: { trang_thai: 'COMPLETED', ngay: '2026-09-01' },
          },
        ],
      },
      error: null,
    });
    const result = await tool('danh_sach_tai_san').execute({ so_luong: 20 }, ctx);
    expect(result).toContain('TS-001');
    expect(result).toContain('Máy bơm nước');
    expect(result).toContain('Thiết bị');
    expect(result).toContain('Toà A');
    expect(result).toContain('A101');
    expect(result).toContain('2026-09-01');
    expect(result).toContain('/assets');
    expect(result).not.toMatch(/giá mua|nhà cung cấp|mô tả|ảnh/i);
  });

  it('keeps empty and RPC-error behavior explicit', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, tai_san: [] }, error: null });
    await expect(tool('danh_sach_tai_san').execute({ tu_khoa: 'none', so_luong: 20 }, ctx)).resolves.toMatch(
      /không tìm thấy tài sản/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('danh_sach_tai_san').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });

  it('uses the existing assets page rollout and its own view permission', () => {
    expect(tool('danh_sach_tai_san').rolloutKey).toBe('assets.list');
    expect(tool('danh_sach_tai_san').requiredPermission).toEqual({ module: 'assets', action: 'view' });
    expect(COPILOT_ROLLOUT_CONTRACTS.some((entry) => entry.contractId === 'assets.list')).toBe(true);
  });
});

describe('danh_sach_dich_vu - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls the scoped service RPC with selected organization, trimmed query and row cap', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, dich_vu: [] }, error: null });
    await tool('danh_sach_dich_vu').execute({ tu_khoa: '  Nước  ', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_service_directory_v1', {
      p_organization_id: ORG,
      p_query: 'Nước',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats service prices only for accessible active building links', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        dich_vu: [
          {
            dich_vu_id: 's1',
            ma: 'NUOC',
            ten: 'Nước sinh hoạt',
            loai_phi: 'TIEN_NUOC',
            cach_tinh_gia: 'DON_GIA_BIEN_DONG',
            don_vi: 'm³',
            gia_mac_dinh: 12000,
            bat_buoc: true,
            toa_ap_dung: [{ toa_nha: 'Toà A', gia_ap_dung: 15000 }],
          },
        ],
      },
      error: null,
    });
    const result = await tool('danh_sach_dich_vu').execute({ so_luong: 20 }, ctx);
    expect(result).toContain('NUOC');
    expect(result).toContain('Nước sinh hoạt');
    expect(result).toContain('Toà A');
    expect(result).toContain('15.000');
    expect(result).toContain('/services');
    expect(result).not.toMatch(/mô tả|quota/i);
  });

  it('keeps empty and RPC-error behavior explicit', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, dich_vu: [] }, error: null });
    await expect(tool('danh_sach_dich_vu').execute({ tu_khoa: 'none', so_luong: 20 }, ctx)).resolves.toMatch(
      /không tìm thấy dịch vụ/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('danh_sach_dich_vu').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });

  it('uses the existing services page rollout and its own view permission', () => {
    expect(tool('danh_sach_dich_vu').rolloutKey).toBe('services.list');
    expect(tool('danh_sach_dich_vu').requiredPermission).toEqual({ module: 'services', action: 'view' });
    expect(COPILOT_ROLLOUT_CONTRACTS.some((entry) => entry.contractId === 'services.list')).toBe(true);
  });
});

// ── G1-C3: mười tool báo cáo ────────────────────────────────────────────────
//
// Mỗi tool được ghim ba thứ: nó gọi ĐÚNG RPC nào với đúng tham số, nó KHÔNG
// chạm `.from()`, và nó in ra con số TỔNG do server tính chứ không cộng lại từ
// danh sách đã bị cắt. Điểm thứ ba là điểm dễ trượt nhất: một formatter cộng
// `rows` thay vì đọc `tong_hop` vẫn "chạy đúng" trên mọi dữ liệu nhỏ hơn trần.

describe('bao_cao_phong_trong - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_report_vacant_rooms_v1 with the selected org and the row cap', async () => {
    rpc.mockResolvedValue({
      data: { gioi_han: 20, so_luong: 0, tong_hop: { so_phong_trong: 0, tien_thue_bo_lo: 0, so_toa: 0 }, phong: [] },
      error: null,
    });
    await tool('bao_cao_phong_trong').execute({ so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_report_vacant_rooms_v1', {
      p_organization_id: ORG,
      p_building_id: null,
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('prints the whole-scope total, not a sum of the truncated list', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 1,
        so_luong: 1,
        // 9 phòng trong phạm vi, danh sách chỉ trả 1 — con số phải là 9.
        tong_hop: { so_phong_trong: 9, tien_thue_bo_lo: 45000000, so_toa: 2 },
        phong: [
          {
            phong_id: 'r1',
            phong: 'A101',
            toa_nha: 'Toa A',
            tang: 1,
            dien_tich: 25,
            gia_thue: 5000000,
            tinh_trang: 'AVAILABLE',
            trong_tu: '2026-07-01',
            so_ngay_trong: 40,
          },
        ],
      },
      error: null,
    });
    const result = await tool('bao_cao_phong_trong').execute({ so_luong: 1 }, ctx);
    expect(result).toContain('9');
    expect(result).toContain('A101');
    expect(result).toContain('40');
    expect(result).toContain('/reports/real-estate/vacant-rooms');
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({
      data: { gioi_han: 20, so_luong: 0, tong_hop: { so_phong_trong: 0, tien_thue_bo_lo: 0, so_toa: 0 }, phong: [] },
      error: null,
    });
    await expect(tool('bao_cao_phong_trong').execute({ so_luong: 20 }, ctx)).resolves.toMatch(
      /kh.ng c. ph.ng n.o/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('bao_cao_phong_trong').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('bao_cao_gia_han - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('turns ky into a full month window instead of sending it raw', async () => {
    rpc.mockResolvedValue({
      data: { gioi_han: 20, so_luong: 0, tong_hop: { so_su_kien: 0, so_gia_han: 0, so_chuyen_nhuong: 0, tong_tien_thue: 0 }, su_kien: [] },
      error: null,
    });
    await tool('bao_cao_gia_han').execute({ ky: '2026-02', so_luong: 20 }, ctx);
    // Tháng 2 năm nhuận: 29 ngày. Một hằng số 30/31 ở đây sẽ cắt hoặc nới kỳ.
    expect(rpc).toHaveBeenCalledWith('copilot_report_renewals_v1', {
      p_organization_id: ORG,
      p_tu: '2026-02-01',
      p_den: '2026-02-28',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('passes tu/den through when no ky is given', async () => {
    rpc.mockResolvedValue({
      data: { gioi_han: 20, so_luong: 0, tong_hop: { so_su_kien: 0, so_gia_han: 0, so_chuyen_nhuong: 0, tong_tien_thue: 0 }, su_kien: [] },
      error: null,
    });
    await tool('bao_cao_gia_han').execute({ tu: '2026-01-01', den: '2026-03-31', so_luong: 20 }, ctx);
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_tu: '2026-01-01', p_den: '2026-03-31' });
  });

  it('labels the two event kinds in Vietnamese', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 2,
        tong_hop: { so_su_kien: 2, so_gia_han: 1, so_chuyen_nhuong: 1, tong_tien_thue: 9000000 },
        su_kien: [
          {
            loai: 'RENEWAL',
            so_hop_dong: 'HD001',
            khach_hang: 'Nguyen An',
            phong: 'A101',
            toa_nha: 'Toa A',
            ngay: '2026-08-10',
            tien_thue: 5000000,
            ngay_ket_thuc_moi: '2027-08-10',
          },
          {
            loai: 'TRANSFER',
            so_hop_dong: 'HD002',
            khach_hang: 'Tran Binh',
            phong: 'B202',
            toa_nha: 'Toa B',
            ngay: '2026-08-12',
            tien_thue: 4000000,
            ngay_ket_thuc_moi: null,
          },
        ],
      },
      error: null,
    });
    const result = await tool('bao_cao_gia_han').execute({ ky: '2026-08', so_luong: 20 }, ctx);
    expect(result).toContain('gia hạn');
    expect(result).toContain('chuyển nhượng');
    expect(result).toContain('HD001');
    expect(result).toContain('/reports/real-estate/renewals-transfers');
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({
      data: { gioi_han: 20, so_luong: 0, tong_hop: { so_su_kien: 0, so_gia_han: 0, so_chuyen_nhuong: 0, tong_tien_thue: 0 }, su_kien: [] },
      error: null,
    });
    await expect(tool('bao_cao_gia_han').execute({ ky: '2099-01', so_luong: 20 }, ctx)).resolves.toMatch(
      /kh.ng c. h.p ..ng n.o/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('bao_cao_gia_han').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('bao_cao_thanh_ly - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_report_terminations_v1 with the month window', async () => {
    rpc.mockResolvedValue({
      data: { gioi_han: 20, so_luong: 0, tong_hop: { so_ca: 0, so_thanh_ly: 0, so_het_han: 0, tong_hoan_coc: 0, mau_so_hop_dong: 0, ty_le_phan_tram: 0 }, ca: [] },
      error: null,
    });
    await tool('bao_cao_thanh_ly').execute({ ky: '2026-08', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_report_terminations_v1', {
      p_organization_id: ORG,
      p_tu: '2026-08-01',
      p_den: '2026-08-31',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('reports the rate the SERVER computed, with its denominator', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 1,
        so_luong: 1,
        tong_hop: { so_ca: 7, so_thanh_ly: 5, so_het_han: 2, tong_hoan_coc: 12000000, mau_so_hop_dong: 140, ty_le_phan_tram: 5 },
        ca: [
          {
            hop_dong_id: 'h9',
            so_hop_dong: 'HD009',
            khach_hang: 'Le Cuong',
            phong: 'C303',
            toa_nha: 'Toa C',
            ngay_ket_thuc: '2026-08-20',
            trang_thai: 'TERMINATED',
            kieu_ket_thuc: 'EARLY',
            tien_thue: 6000000,
            hoan_coc: 3000000,
            so_ngay_o: 210,
          },
        ],
      },
      error: null,
    });
    const result = await tool('bao_cao_thanh_ly').execute({ ky: '2026-08', so_luong: 1 }, ctx);
    expect(result).toContain('140');
    expect(result).toContain('5.0%');
    expect(result).toContain('đã thanh lý');
    expect(result).toContain('/contracts/h9');
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({
      data: { gioi_han: 20, so_luong: 0, tong_hop: { so_ca: 0, so_thanh_ly: 0, so_het_han: 0, tong_hoan_coc: 0, mau_so_hop_dong: 0, ty_le_phan_tram: 0 }, ca: [] },
      error: null,
    });
    await expect(tool('bao_cao_thanh_ly').execute({ ky: '2099-01', so_luong: 20 }, ctx)).resolves.toMatch(
      /kh.ng c. h.p ..ng n.o/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('bao_cao_thanh_ly').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('bao_cao_hop_dong_moi - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_report_new_leases_v1 with the signing window', async () => {
    rpc.mockResolvedValue({
      data: { gioi_han: 20, so_luong: 0, tong_hop: { so_hop_dong: 0, tong_tien_thue_thang: 0, tong_coc: 0, tong_gia_tri: 0 }, hop_dong: [] },
      error: null,
    });
    await tool('bao_cao_hop_dong_moi').execute({ ky: '2026-08', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_report_new_leases_v1', {
      p_organization_id: ORG,
      p_tu: '2026-08-01',
      p_den: '2026-08-31',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats safe flat rows with a deep link', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        tong_hop: { so_hop_dong: 3, tong_tien_thue_thang: 15000000, tong_coc: 15000000, tong_gia_tri: 180000000 },
        hop_dong: [
          {
            hop_dong_id: 'h5',
            so_hop_dong: 'HD005',
            khach_hang: 'Pham Dung',
            phong: 'D404',
            toa_nha: 'Toa D',
            ngay_ky: '2026-08-02',
            ngay_bat_dau: '2026-08-05',
            ngay_ket_thuc: '2027-08-05',
            trang_thai: 'ACTIVE',
            tien_thue: 5000000,
            tien_coc: 5000000,
            chu_ky_thanh_toan: 'MONTHLY',
            so_thang: 12,
          },
        ],
      },
      error: null,
    });
    const result = await tool('bao_cao_hop_dong_moi').execute({ ky: '2026-08', so_luong: 20 }, ctx);
    expect(result).toContain('HD005');
    expect(result).toContain('Pham Dung');
    expect(result).toContain('đang thuê');
    expect(result).toContain('/contracts/h5');
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({
      data: { gioi_han: 20, so_luong: 0, tong_hop: { so_hop_dong: 0, tong_tien_thue_thang: 0, tong_coc: 0, tong_gia_tri: 0 }, hop_dong: [] },
      error: null,
    });
    await expect(tool('bao_cao_hop_dong_moi').execute({ ky: '2099-01', so_luong: 20 }, ctx)).resolves.toMatch(
      /ch.a k. h.p ..ng m.i n.o/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('bao_cao_hop_dong_moi').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('bao_cao_ty_le_chi_phi - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_report_expense_ratio_v1 and lets the server pick the default window', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 0,
        tu: '2026-03-01',
        den: '2026-09-02',
        tong_hop: { tong_thu: 0, tong_chi: 0, ty_le_phan_tram: null, phieu_han_che_bi_loai: 0 },
        theo_thang: [],
        hang_muc: [],
      },
      error: null,
    });
    await tool('bao_cao_ty_le_chi_phi').execute({ so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_report_expense_ratio_v1', {
      p_organization_id: ORG,
      p_tu: null,
      p_den: null,
      p_building_id: null,
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('says the total is INCOMPLETE when restricted vouchers were excluded', async () => {
    // Đây là điểm khác biệt giữa "tổng thiếu" và "tổng thiếu mà không ai biết".
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        tu: '2026-03-01',
        den: '2026-08-31',
        tong_hop: { tong_thu: 100000000, tong_chi: 30000000, ty_le_phan_tram: 30, phieu_han_che_bi_loai: 4 },
        theo_thang: [{ ky: '2026-08', thu: 20000000, chi: 6000000, ty_le_phan_tram: 30 }],
        hang_muc: [{ hang_muc: 'Dien nuoc', chi: 18000000 }],
      },
      error: null,
    });
    const result = await tool('bao_cao_ty_le_chi_phi').execute({ so_luong: 20 }, ctx);
    expect(result).toContain('30.0%');
    expect(result).toContain('Dien nuoc');
    expect(result).toContain('4');
    expect(result).toMatch(/ch.a ..y ../i);
    expect(result).toContain('/reports/real-estate/expense-ratio');
  });

  it('does not print a ratio when there was no income to divide by', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        tu: '2026-03-01',
        den: '2026-08-31',
        tong_hop: { tong_thu: 0, tong_chi: 7000000, ty_le_phan_tram: null, phieu_han_che_bi_loai: 0 },
        theo_thang: [{ ky: '2026-08', thu: 0, chi: 7000000, ty_le_phan_tram: null }],
        hang_muc: [],
      },
      error: null,
    });
    const result = await tool('bao_cao_ty_le_chi_phi').execute({ so_luong: 20 }, ctx);
    // Một tỉ lệ "0.0%" ở đây là một lời nói dối: mẫu số bằng 0, không phải tử số.
    expect(result).not.toContain('0.0%');
    expect(result).toMatch(/ch.a t.nh ..../i);
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({
      data: {
        gioi_han: 20,
        so_luong: 0,
        tu: '2026-03-01',
        den: '2026-08-31',
        tong_hop: { tong_thu: 0, tong_chi: 0, ty_le_phan_tram: null, phieu_han_che_bi_loai: 0 },
        theo_thang: [],
        hang_muc: [],
      },
      error: null,
    });
    await expect(tool('bao_cao_ty_le_chi_phi').execute({ so_luong: 20 }, ctx)).resolves.toMatch(
      /kh.ng c. phi.u thu chi/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('bao_cao_ty_le_chi_phi').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('bao_cao_thu_chi_theo_ngay - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('always sends a bounded window, even when the user named none', async () => {
    // RPC từ chối `p_tu`/`p_den` NULL. Client phải tự chốt kỳ mặc định, và kỳ đó
    // phải là ngày ĐỊA PHƯƠNG — `toISOString()` lùi một ngày trước 7h sáng giờ VN.
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 0,
        tu: null,
        den: null,
        tong_hop: { so_ngay_co_phat_sinh: 0, tong_thu: 0, tong_chi: 0, rong: 0, phieu_han_che_bi_loai: 0 },
        theo_ngay: [],
      },
      error: null,
    });
    await tool('bao_cao_thu_chi_theo_ngay').execute({ so_luong: 20 }, ctx);
    const args = rpc.mock.calls[0][1];
    expect(rpc.mock.calls[0][0]).toBe('copilot_report_daily_cashbook_v1');
    expect(args.p_tu).toMatch(/^\d{4}-\d{2}-01$/);
    expect(args.p_den).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(args.p_organization_id).toBe(ORG);
    expect(from).not.toHaveBeenCalled();
  });

  it('formats per-day rows and the server period total', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 2,
        tu: '2026-08-01',
        den: '2026-08-31',
        tong_hop: { so_ngay_co_phat_sinh: 12, tong_thu: 90000000, tong_chi: 30000000, rong: 60000000, phieu_han_che_bi_loai: 0 },
        theo_ngay: [
          { ngay: '2026-08-31', thu: 5000000, chi: 1000000, rong: 4000000 },
          { ngay: '2026-08-30', thu: 3000000, chi: 0, rong: 3000000 },
        ],
      },
      error: null,
    });
    const result = await tool('bao_cao_thu_chi_theo_ngay').execute({ ky: '2026-08', so_luong: 20 }, ctx);
    expect(result).toContain('2026-08-31');
    expect(result).toContain('12');
    // Trang Tài khoản theo ngày đã gỡ và không màn nào khác hiện đúng số này.
    expect(result).not.toContain('[link:');
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({
      data: {
        gioi_han: 20,
        so_luong: 0,
        tu: '2026-08-01',
        den: '2026-08-31',
        tong_hop: { so_ngay_co_phat_sinh: 0, tong_thu: 0, tong_chi: 0, rong: 0, phieu_han_che_bi_loai: 0 },
        theo_ngay: [],
      },
      error: null,
    });
    await expect(
      tool('bao_cao_thu_chi_theo_ngay').execute({ ky: '2099-01', so_luong: 20 }, ctx),
    ).resolves.toMatch(/kh.ng c. ph.t sinh/i);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('bao_cao_thu_chi_theo_ngay').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('bao_cao_dong_tien - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('defaults to a twelve-month window and never sends a null bound', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 0,
        tu: null,
        den: null,
        tong_hop: { so_ky: 0, tong_thu: 0, tong_chi: 0, rong: 0, phieu_han_che_bi_loai: 0 },
        theo_thang: [],
      },
      error: null,
    });
    await tool('bao_cao_dong_tien').execute({ so_luong: 20 }, ctx);
    const args = rpc.mock.calls[0][1];
    expect(rpc.mock.calls[0][0]).toBe('copilot_report_cash_flow_v1');
    expect(args.p_tu).toMatch(/^\d{4}-\d{2}-01$/);
    expect(args.p_den).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // Mười hai tháng, không phải mười hai ngày.
    expect(new Date(args.p_den).getTime() - new Date(args.p_tu).getTime()).toBeGreaterThan(
      330 * 24 * 3600 * 1000,
    );
  });

  it('formats per-month rows and warns when restricted vouchers were excluded', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 2,
        tu: '2025-09-01',
        den: '2026-08-31',
        tong_hop: { so_ky: 12, tong_thu: 900000000, tong_chi: 300000000, rong: 600000000, phieu_han_che_bi_loai: 2 },
        theo_thang: [
          { ky: '2026-07', thu: 70000000, chi: 20000000, rong: 50000000 },
          { ky: '2026-08', thu: 80000000, chi: 25000000, rong: 55000000 },
        ],
      },
      error: null,
    });
    const result = await tool('bao_cao_dong_tien').execute({ so_luong: 20 }, ctx);
    expect(result).toContain('2026-08');
    expect(result).toMatch(/ch.a ..y ../i);
    expect(result).toContain('/reports/finance/cash-flow');
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({
      data: {
        gioi_han: 20,
        so_luong: 0,
        tu: '2025-09-01',
        den: '2026-08-31',
        tong_hop: { so_ky: 0, tong_thu: 0, tong_chi: 0, rong: 0, phieu_han_che_bi_loai: 0 },
        theo_thang: [],
      },
      error: null,
    });
    await expect(tool('bao_cao_dong_tien').execute({ ky: '2099-01', so_luong: 20 }, ctx)).resolves.toMatch(
      /kh.ng c. ph.t sinh/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('bao_cao_dong_tien').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('bao_cao_lich_thu_tien - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_report_payment_schedule_v1 with the look-ahead window', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_ngay: 30,
        so_luong: 0,
        tong_hop: { so_hoa_don: 0, tong_phai_thu: 0, tong_con_lai: 0, so_qua_han: 0, con_lai_qua_han: 0 },
        hoa_don: [],
      },
      error: null,
    });
    await tool('bao_cao_lich_thu_tien').execute({ so_ngay: 30, so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_report_payment_schedule_v1', {
      p_organization_id: ORG,
      p_so_ngay: 30,
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('marks an overdue invoice as overdue instead of "còn -3 ngày"', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_ngay: 30,
        so_luong: 2,
        tong_hop: { so_hoa_don: 11, tong_phai_thu: 120000000, tong_con_lai: 40000000, so_qua_han: 3, con_lai_qua_han: 9000000 },
        hoa_don: [
          {
            hoa_don_id: 'i1',
            so_hoa_don: 'INV-1',
            ky: '2026-07',
            han_thanh_toan: '2026-08-01',
            so_ngay_con_lai: -3,
            tong_tien: 5000000,
            da_tra: 2000000,
            con_lai: 3000000,
            trang_thai: 'PARTIAL_PAID',
            phong: 'A101',
            toa_nha: 'Toa A',
            khach_hang: 'Nguyen An',
          },
          {
            hoa_don_id: 'i2',
            so_hoa_don: 'INV-2',
            ky: '2026-08',
            han_thanh_toan: '2026-09-10',
            so_ngay_con_lai: 7,
            tong_tien: 4000000,
            da_tra: 0,
            con_lai: 4000000,
            trang_thai: 'APPROVED',
            phong: 'B202',
            toa_nha: 'Toa B',
            khach_hang: 'Tran Binh',
          },
        ],
      },
      error: null,
    });
    const result = await tool('bao_cao_lich_thu_tien').execute({ so_ngay: 30, so_luong: 20 }, ctx);
    expect(result).toMatch(/qu. h.n 3 ng.y/i);
    expect(result).toMatch(/c.n 7 ng.y/i);
    expect(result).toContain('11');
    expect(result).toContain('/reports/finance/payment-schedule');
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({
      data: {
        gioi_han: 20,
        so_ngay: 30,
        so_luong: 0,
        tong_hop: { so_hoa_don: 0, tong_phai_thu: 0, tong_con_lai: 0, so_qua_han: 0, con_lai_qua_han: 0 },
        hoa_don: [],
      },
      error: null,
    });
    await expect(
      tool('bao_cao_lich_thu_tien').execute({ so_ngay: 30, so_luong: 20 }, ctx),
    ).resolves.toMatch(/kh.ng c. kho.n n.o/i);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(
      tool('bao_cao_lich_thu_tien').execute({ so_ngay: 30, so_luong: 20 }, ctx),
    ).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('bao_cao_thu_thua - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_report_overpayment_v1 with the selected org and the row cap', async () => {
    rpc.mockResolvedValue({
      data: { gioi_han: 20, so_luong: 0, tong_hop: { so_hoa_don: 0, tong_thu_thua: 0 }, hoa_don: [] },
      error: null,
    });
    await tool('bao_cao_thu_thua').execute({ so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_report_overpayment_v1', {
      p_organization_id: ORG,
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('prints the server total, not the sum of the shown rows', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 1,
        so_luong: 1,
        tong_hop: { so_hoa_don: 6, tong_thu_thua: 7500000 },
        hoa_don: [
          {
            hoa_don_id: 'i7',
            so_hoa_don: 'INV-7',
            ky: '2026-08',
            tong_tien: 5000000,
            da_tra: 6000000,
            thu_thua: 1000000,
            phong: 'A101',
            toa_nha: 'Toa A',
            khach_hang: 'Nguyen An',
          },
        ],
      },
      error: null,
    });
    const result = await tool('bao_cao_thu_thua').execute({ so_luong: 1 }, ctx);
    expect(result).toContain('6');
    expect(result).toContain('INV-7');
    expect(result).toContain('/reports/finance/overpayment');
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({
      data: { gioi_han: 20, so_luong: 0, tong_hop: { so_hoa_don: 0, tong_thu_thua: 0 }, hoa_don: [] },
      error: null,
    });
    await expect(tool('bao_cao_thu_thua').execute({ so_luong: 20 }, ctx)).resolves.toMatch(
      /kh.ng c. ho. ..n n.o/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('bao_cao_thu_thua').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('bao_cao_dat_coc - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('sends the DB enum, never the user-facing Vietnamese key', async () => {
    rpc.mockResolvedValue({
      data: { gioi_han: 20, so_luong: 0, tong_hop: { so_phieu: 0, tong_tien: 0, dang_giu: 0, da_vao_hop_dong: 0 }, coc: [] },
      error: null,
    });
    await tool('bao_cao_dat_coc').execute({ trang_thai: 'da_xac_nhan', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_report_deposits_v1', {
      p_organization_id: ORG,
      p_trang_thai: 'CONFIRMED',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('sends null instead of an empty filter', async () => {
    rpc.mockResolvedValue({
      data: { gioi_han: 20, so_luong: 0, tong_hop: { so_phieu: 0, tong_tien: 0, dang_giu: 0, da_vao_hop_dong: 0 }, coc: [] },
      error: null,
    });
    await tool('bao_cao_dat_coc').execute({ so_luong: 20 }, ctx);
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_trang_thai: null });
  });

  it('labels the deposit state in Vietnamese and reports the held total', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        tong_hop: { so_phieu: 4, tong_tien: 20000000, dang_giu: 12000000, da_vao_hop_dong: 8000000 },
        coc: [
          {
            coc_id: 'd1',
            ma: 'DC-001',
            khach_hang: 'Hoang Em',
            phong: 'A101',
            toa_nha: 'Toa A',
            so_tien: 3000000,
            ngay_coc: '2026-08-20',
            giu_den: '2026-09-05',
            trang_thai: 'CONFIRMED',
            so_ngay_giu: 13,
          },
        ],
      },
      error: null,
    });
    const result = await tool('bao_cao_dat_coc').execute({ so_luong: 20 }, ctx);
    expect(result).toContain('DC-001');
    expect(result).toContain('đã xác nhận');
    expect(result).toContain('13');
    expect(result).toContain('/reports/finance/deposits');
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({
      data: { gioi_han: 20, so_luong: 0, tong_hop: { so_phieu: 0, tong_tien: 0, dang_giu: 0, da_vao_hop_dong: 0 }, coc: [] },
      error: null,
    });
    await expect(tool('bao_cao_dat_coc').execute({ so_luong: 20 }, ctx)).resolves.toMatch(
      /kh.ng c. phi.u ..t c.c/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('bao_cao_dat_coc').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('bao cao — moi tool gac bang CHINH khoa quyen cua trang', () => {
  it('khong tool nao muon quyen rong hon hang rao cua man hinh', () => {
    // Cấp một báo cáo qua Copilot bằng một quyền RỘNG hơn và dễ được cấp hơn là
    // mở cửa sau vòng qua chính hàng rào của trang đó — lỗi đã mắc một lần ở
    // `ty_le_lap_day` (đặt `rooms.view` thay vì `reports_real_estate.occupancy`).
    const MONG_DOI: Record<string, { module: string; action: string }> = {
      bao_cao_phong_trong: { module: 'reports_real_estate', action: 'vacant_rooms' },
      bao_cao_gia_han: { module: 'reports_real_estate', action: 'renewals_transfers' },
      bao_cao_thanh_ly: { module: 'reports_real_estate', action: 'terminations' },
      bao_cao_hop_dong_moi: { module: 'reports_real_estate', action: 'new_leases' },
      bao_cao_ty_le_chi_phi: { module: 'reports_real_estate', action: 'expense_ratio' },
      bao_cao_thu_chi_theo_ngay: { module: 'reports_finance', action: 'daily_cashbook' },
      bao_cao_dong_tien: { module: 'reports_finance', action: 'cash_flow' },
      bao_cao_lich_thu_tien: { module: 'reports_finance', action: 'payment_schedule' },
      bao_cao_thu_thua: { module: 'reports_finance', action: 'overpayment' },
      bao_cao_dat_coc: { module: 'reports_finance', action: 'deposits_report' },
    };
    for (const [ten, quyen] of Object.entries(MONG_DOI)) {
      expect(tool(ten).requiredPermission, ten).toEqual(quyen);
      // Cờ rollout là cờ của trang CANONICAL: chỉ trang canonical được seed cờ
      // (xem 20260902185838), nên trang con dùng cờ của cụm báo cáo của nó.
      expect(tool(ten).rolloutKey, ten).toBe(
        quyen.module === 'reports_finance' ? 'reports.finance' : 'reports.real-estate',
      );
    }
  });
});

// ── G1-C4: bốn miền gác quyền riêng ─────────────────────────────────────────

describe('bang_luong_ky - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_salary_summary_v1 with the selected org and period', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    await tool('bang_luong_ky').execute({ ky: '2026-08', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_salary_summary_v1', {
      p_organization_id: ORG,
      p_ky: '2026-08',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('sends a null period when none is asked for, so the server picks it', async () => {
    // Client tự đoán "tháng này" là hai nơi cùng quyết định một việc — và một
    // trong hai chạy ở UTC. Kỳ mặc định do server chọn bằng org_today_v1.
    rpc.mockResolvedValue({ data: null, error: null });
    await tool('bang_luong_ky').execute({ so_luong: 20 }, ctx);
    expect(rpc.mock.calls[0][1].p_ky).toBeNull();
  });

  it('prints the server totals and every pay component', async () => {
    rpc.mockResolvedValue({
      data: {
        ky: '2026-08',
        pham_vi: 'toan_cong_ty',
        gioi_han: 1,
        so_luong: 1,
        tong_hop: {
          so_nhan_vien: 4,
          tong_gross: 40000000,
          tong_thuc_nhan: 33000000,
          tong_thuong: 6000000,
          tong_khau_tru: 7000000,
          tong_da_tra: 20000000,
          so_ky_da_chot: 2,
        },
        bang_luong: [
          {
            nhan_vien_id: 'u1',
            nhan_vien: 'Tran Quan Ly',
            trang_thai: 'LOCKED',
            luong_co_ban: 8000000,
            thuong_viec: 1500000,
            thuong_hop_dong: 500000,
            hoa_hong: 1000000,
            loi_nhuan_dau_tu: 0,
            dieu_chinh: -200000,
            ung_luong: 2000000,
            tien_phong: 1000000,
            tong_gross: 11000000,
            thuc_nhan: 7800000,
            da_tra: 5000000,
          },
        ],
      },
      error: null,
    });
    const result = await tool('bang_luong_ky').execute({ so_luong: 1 }, ctx);
    expect(result).toContain('Tran Quan Ly');
    expect(result).toContain('đã chốt');
    // Tổng LÀ của server, tính trên toàn tập — không phải cộng lại từ 1 dòng
    // vừa bị cắt. `gioi_han: 1` nhưng `so_nhan_vien: 4` chứng minh điều đó.
    expect(result).toContain('4 người');
    expect(result).not.toContain('LOCKED');
  });

  it('says out loud when the answer is only the caller own row', async () => {
    // Không có câu này thì một dòng lương của riêng người hỏi trông y hệt "cả
    // công ty chỉ có một người".
    rpc.mockResolvedValue({
      data: {
        ky: '2026-08',
        pham_vi: 'chi_minh_toi',
        gioi_han: 20,
        so_luong: 1,
        tong_hop: {
          so_nhan_vien: 1,
          tong_gross: 11000000,
          tong_thuc_nhan: 7800000,
          tong_thuong: 3000000,
          tong_khau_tru: 3000000,
          tong_da_tra: 0,
          so_ky_da_chot: 0,
        },
        bang_luong: [
          {
            nhan_vien_id: 'u1',
            nhan_vien: 'Chinh Toi',
            trang_thai: 'DRAFT',
            luong_co_ban: 8000000,
            thuong_viec: 0,
            thuong_hop_dong: 0,
            hoa_hong: 3000000,
            loi_nhuan_dau_tu: 0,
            dieu_chinh: 0,
            ung_luong: 3000000,
            tien_phong: 0,
            tong_gross: 11000000,
            thuc_nhan: 7800000,
            da_tra: 0,
          },
        ],
      },
      error: null,
    });
    const result = await tool('bang_luong_ky').execute({ so_luong: 20 }, ctx);
    expect(result).toMatch(/ch.nh m.nh/i);
    // Và chiều ngược lại: khi phạm vi là toàn công ty thì câu cảnh báo KHÔNG
    // được xuất hiện, nếu không nó chỉ là một câu chú thích luôn-bật vô nghĩa.
    rpc.mockResolvedValueOnce({
      data: {
        ky: '2026-08',
        pham_vi: 'toan_cong_ty',
        gioi_han: 20,
        so_luong: 0,
        tong_hop: null,
        bang_luong: [],
      },
      error: null,
    });
    const toanCongTy = await tool('bang_luong_ky').execute({ so_luong: 20 }, ctx);
    expect(toanCongTy).not.toMatch(/ch.nh m.nh/i);
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({
      data: { ky: '2026-08', pham_vi: 'toan_cong_ty', gioi_han: 20, so_luong: 0, tong_hop: null, bang_luong: [] },
      error: null,
    });
    await expect(tool('bang_luong_ky').execute({ so_luong: 20 }, ctx)).resolves.toMatch(
      /ch.a c. b.ng l..ng/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('bang_luong_ky').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('loi_nhuan_co_dong - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_shareholder_profit_v1 with the selected org', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    await tool('loi_nhuan_co_dong').execute({ ky: '2026-07', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_shareholder_profit_v1', {
      p_organization_id: ORG,
      p_ky: '2026-07',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('prints per-building and per-shareholder rows, and flags a stale month', async () => {
    rpc.mockResolvedValue({
      data: {
        ky: '2026-07',
        pham_vi: 'toan_cong_ty',
        gioi_han: 1,
        so_luong: 1,
        tong_hop: {
          so_toa: 3,
          loi_nhuan_tinh: 90000000,
          loi_nhuan_sau_dieu_chinh: 88000000,
          luong_quan_ly: 12000000,
          da_chia_co_dong: 60000000,
          chua_chia: 16000000,
          so_toa_da_chot: 2,
          so_toa_can_tinh_lai: 1,
        },
        theo_toa: [
          {
            toa_nha_id: 'b1',
            toa_nha: 'Toa A',
            trang_thai: 'LOCKED',
            loi_nhuan_tinh: 40000000,
            loi_nhuan_sau_dieu_chinh: 39000000,
            luong_quan_ly: 5000000,
            ty_le_co_dong: 70,
            da_chia_co_dong: 27300000,
            chua_chia: 6700000,
            xu_ly_phan_chua_chia: 'RETAIN',
            can_tinh_lai: true,
          },
        ],
        theo_co_dong: [
          { co_dong_id: 's1', co_dong: 'Nguyen Co Dong', so_tien: 27300000, tong_ty_le: 70, so_toa: 1 },
        ],
      },
      error: null,
    });
    const result = await tool('loi_nhuan_co_dong').execute({ so_luong: 1 }, ctx);
    expect(result).toContain('Toa A');
    expect(result).toContain('Nguyen Co Dong');
    expect(result).toContain('giữ lại cho công ty');
    // `is_stale` = nguồn đã đổi sau lần tính gần nhất. Im lặng ở đây là trình bày
    // một con số cũ như số hiện hành.
    expect(result).toMatch(/t.nh l.i/i);
    // Tổng của server trên toàn tập (3 toà) dù danh sách bị cắt còn 1.
    expect(result).toContain('3 toà');
    expect(result).not.toContain('LOCKED');
    expect(result).not.toContain('RETAIN');
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({
      data: {
        ky: '2026-07',
        pham_vi: 'toan_cong_ty',
        gioi_han: 20,
        so_luong: 0,
        tong_hop: null,
        theo_toa: [],
        theo_co_dong: [],
      },
      error: null,
    });
    await expect(tool('loi_nhuan_co_dong').execute({ so_luong: 20 }, ctx)).resolves.toMatch(
      /ch.a c. s. li.u l.i nhu.n/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('loi_nhuan_co_dong').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('hoi_thoai_zalo - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_zalo_conversations_v1 and never touches a zalo table', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    await tool('hoi_thoai_zalo').execute({ tu_khoa: 'An', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_zalo_conversations_v1', {
      p_organization_id: ORG,
      p_query: 'An',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('normalizes a blank search to null instead of an empty LIKE', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    await tool('hoi_thoai_zalo').execute({ tu_khoa: '   ', so_luong: 20 }, ctx);
    expect(rpc.mock.calls[0][1].p_query).toBeNull();
  });

  it('ALWAYS masks the phone number and passes the message through maskPii', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 1,
        so_luong: 1,
        tong_hop: { so_hoi_thoai: 12, so_chua_doc: 3, tong_tin_chua_doc: 7, so_ghim: 1 },
        hoi_thoai: [
          {
            hoi_thoai_id: 'z1',
            nguoi_nhan: 'Le Thi Khach',
            dien_thoai: '0901234567',
            loai: 'user',
            nhom: 'tenant',
            chua_doc: 2,
            danh_dau_chua_doc: false,
            ghim: false,
            phong: 'A101',
            toa_nha: 'Toa A',
            nhan: null,
            tin_cuoi_luc: '2026-09-02T10:00:00Z',
            tin_cuoi_chieu: 'in',
            tin_cuoi: 'Em chuyen khoan roi nhe, so 0912345678 do a',
          },
        ],
      },
      error: null,
    });
    const result = await tool('hoi_thoai_zalo').execute({ so_luong: 1 }, ctx);
    expect(result).toContain('Le Thi Khach');
    expect(result).toContain('090***4567');
    // Số gốc không được lọt ra, kể cả khi nó nằm TRONG nội dung tin nhắn — nội
    // dung là văn bản do người ngoài viết, và nó đi thẳng sang nhà cung cấp mô hình.
    expect(result).not.toContain('0901234567');
    expect(result).not.toContain('0912345678');
    expect(result).toContain('cá nhân/khách trọ');
    expect(result).toContain('12 hội thoại');
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({
      data: { gioi_han: 20, so_luong: 0, tong_hop: null, hoi_thoai: [] },
      error: null,
    });
    await expect(tool('hoi_thoai_zalo').execute({ so_luong: 20 }, ctx)).resolves.toMatch(
      /kh.ng c. h.i tho.i/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('hoi_thoai_zalo').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});

describe('trang_thai_mang - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls copilot_network_status_v1 with the selected org and optional building', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    await tool('trang_thai_mang').execute(
      { toa_nha_id: 'dddd1000-0000-4000-8000-000000000011', so_luong: 20 },
      ctx,
    );
    expect(rpc).toHaveBeenCalledWith('copilot_network_status_v1', {
      p_organization_id: ORG,
      p_building_id: 'dddd1000-0000-4000-8000-000000000011',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('prints health, incidents and clients, and names a building with no router', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 2,
        so_luong: 2,
        tong_hop: {
          so_toa: 5,
          so_toa_co_router: 4,
          so_toa_online: 3,
          so_toa_offline: 1,
          tong_su_co_mo: 2,
          tong_thiet_bi_ket_noi: 87,
        },
        toa_nha: [
          {
            toa_nha_id: 'b1',
            toa_nha: 'Toa A',
            router: 'RB-A',
            model: 'hAP ax2',
            vong_doi: 'ACTIVE',
            ket_noi_duoc: false,
            suc_khoe: 'OFFLINE',
            thay_lan_cuoi: '2026-09-02T08:00:00Z',
            phien_ban: '7.14',
            cpu_phan_tram: 12,
            pppoe: 'up',
            so_ket_noi: 40,
            su_co_dang_mo: 2,
            thiet_bi_dang_ket_noi: 51,
            su_co_gan_nhat: {
              tieu_de: 'Router mat ket noi',
              muc_do: 'CRITICAL',
              trang_thai: 'OPEN',
              mo_luc: '2026-09-02T07:30:00Z',
            },
          },
          {
            toa_nha_id: 'b2',
            toa_nha: 'Toa B',
            router: null,
            model: null,
            vong_doi: null,
            ket_noi_duoc: null,
            suc_khoe: null,
            thay_lan_cuoi: null,
            phien_ban: null,
            cpu_phan_tram: null,
            pppoe: null,
            so_ket_noi: null,
            su_co_dang_mo: 0,
            thiet_bi_dang_ket_noi: 0,
            su_co_gan_nhat: null,
          },
        ],
      },
      error: null,
    });
    const result = await tool('trang_thai_mang').execute({ so_luong: 2 }, ctx);
    expect(result).toContain('MẤT KẾT NỐI');
    expect(result).toContain('mất kết nối');
    expect(result).toContain('nguy cấp');
    expect(result).toContain('Router mat ket noi');
    // Toà chưa gắn router phải được NÓI RA. Bỏ nó khỏi danh sách sẽ làm "mạng
    // toà nào đang hỏng" trả về im lặng cho đúng toà chưa được lắp gì.
    expect(result).toContain('Toa B — chưa gắn router');
    expect(result).toContain('5 toà');
    expect(result).not.toContain('OFFLINE');
    expect(result).not.toContain('CRITICAL');
  });

  it('preserves empty and error behavior', async () => {
    rpc.mockResolvedValueOnce({
      data: { gioi_han: 20, so_luong: 0, tong_hop: null, toa_nha: [] },
      error: null,
    });
    await expect(tool('trang_thai_mang').execute({ so_luong: 20 }, ctx)).resolves.toMatch(
      /kh.ng c. to. n.o/i,
    );
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('trang_thai_mang').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });
});


describe('nhan zalo phu DUNG tap gia tri ma CHECK constraint cho phep', () => {
  // Nguồn sự thật là hai CHECK constraint của bảng, chép vào đây kèm chỗ đọc:
  //   zalo_conversations_thread_type_check  'user' | 'group'
  //   zalo_conversations_kind_check         'tenant' | 'lead' | 'broker' | 'unknown'
  // (supabase/baseline/schema.sql:116513-116514)
  //
  // Bản đầu khai `User`/`Group` viết hoa và `partner`/`other`: BỐN khoá không
  // dòng nào khớp được. Không test nào đỏ vì mọi nhãn đều có `?? r.loai` phía
  // sau — hỏng kiểu này chỉ lộ ra dưới dạng "sao Copilot đọc `tenant` mà không
  // dịch", tức là không bao giờ lộ ra ở CI.
  const THREAD_TYPE = ['user', 'group'] as const;
  const KIND = ['tenant', 'lead', 'broker', 'unknown'] as const;

  async function inRa(loai: string, nhom: string): Promise<string> {
    rpc.mockReset();
    from.mockReset();
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        tong_hop: { so_hoi_thoai: 1, so_chua_doc: 0, tong_tin_chua_doc: 0, so_ghim: 0 },
        hoi_thoai: [
          {
            hoi_thoai_id: 'z1',
            nguoi_nhan: 'Khach',
            dien_thoai: null,
            loai,
            nhom,
            chua_doc: 0,
            danh_dau_chua_doc: false,
            ghim: false,
            phong: null,
            toa_nha: null,
            nhan: null,
            tin_cuoi_luc: null,
            tin_cuoi_chieu: 'in',
            tin_cuoi: null,
          },
        ],
      },
      error: null,
    });
    return tool('hoi_thoai_zalo').execute({ so_luong: 20 }, ctx);
  }

  for (const loai of THREAD_TYPE) {
    it(`thread_type "${loai}" co nhan tieng Viet, khong in ma tho`, async () => {
      const ket = await inRa(loai, 'tenant');
      expect(ket, loai).not.toContain(loai);
    });
  }

  for (const nhom of KIND) {
    it(`kind "${nhom}" co nhan tieng Viet, khong in ma tho`, async () => {
      const ket = await inRa('user', nhom);
      expect(ket, nhom).not.toContain(nhom);
    });
  }

  it('khong khai nhan cho gia tri KHONG ton tai trong CHECK constraint', async () => {
    const nguon = await import('node:fs').then(({ readFileSync }) =>
      readFileSync('src/copilot/tools/nghiepVuTools.ts', 'utf8'),
    );
    const khoi = (ten: string) => {
      const i = nguon.indexOf(`const ${ten}: Record<string, string> = {`);
      return nguon.slice(i, nguon.indexOf('};', i));
    };
    for (const cheat of ['User:', 'Group:', 'partner:', 'other:']) {
      expect(khoi('NHAN_LOAI_HOI_THOAI') + khoi('NHAN_NHOM_HOI_THOAI'), cheat).not.toContain(cheat);
    }
  });
});

describe('loi_nhuan_co_dong — pham vi cua chinh minh duoc NOI RA', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  const goi = (phamVi: string) => ({
    data: {
      ky: '2026-07',
      pham_vi: phamVi,
      gioi_han: 20,
      so_luong: 1,
      tong_hop: {
        so_toa: 1,
        loi_nhuan_tinh: 40000000,
        loi_nhuan_sau_dieu_chinh: 39000000,
        luong_quan_ly: 5000000,
        da_chia_co_dong: 27300000,
        chua_chia: 6700000,
        so_toa_da_chot: 1,
        so_toa_can_tinh_lai: 0,
      },
      theo_toa: [
        {
          toa_nha_id: 'b1',
          toa_nha: 'Toa A',
          trang_thai: 'LOCKED',
          loi_nhuan_tinh: 40000000,
          loi_nhuan_sau_dieu_chinh: 39000000,
          luong_quan_ly: 5000000,
          ty_le_co_dong: 70,
          da_chia_co_dong: 27300000,
          chua_chia: 6700000,
          xu_ly_phan_chua_chia: 'RETAIN',
          can_tinh_lai: false,
        },
      ],
      theo_co_dong: [
        { co_dong_id: 's1', co_dong: 'Nguyen Co Dong', so_tien: 27300000, tong_ty_le: 70, so_toa: 1 },
      ],
    },
    error: null,
  });

  it('cổ đông thường: câu trả lời nói rõ đây chỉ là phần của họ', async () => {
    rpc.mockResolvedValue(goi('chi_minh_toi'));
    const ket = await tool('loi_nhuan_co_dong').execute({ so_luong: 20 }, ctx);
    expect(ket).toMatch(/ch.nh m.nh/i);
  });

  it('người chốt sổ: KHÔNG có câu cảnh báo đó', async () => {
    // Một câu chú thích luôn-bật là một câu chú thích không ai đọc nữa.
    rpc.mockResolvedValue(goi('toan_cong_ty'));
    const ket = await tool('loi_nhuan_co_dong').execute({ so_luong: 20 }, ctx);
    expect(ket).not.toMatch(/ch.nh m.nh/i);
  });

  it('rỗng + phạm vi riêng: nói "bạn chưa có phần nào", không nói "công ty chưa có"', async () => {
    rpc.mockResolvedValue({
      data: {
        ky: '2026-07',
        pham_vi: 'chi_minh_toi',
        gioi_han: 20,
        so_luong: 0,
        tong_hop: null,
        theo_toa: [],
        theo_co_dong: [],
      },
      error: null,
    });
    const ket = await tool('loi_nhuan_co_dong').execute({ so_luong: 20 }, ctx);
    expect(ket).toMatch(/b.n ch.a c. ph.n/i);
  });

  it('thiếu quyền số toà: vẫn đọc phần của mình, không in "0 toà"', async () => {
    const { data } = goi('chi_minh_toi');
    rpc.mockResolvedValue({ data: { ...data, so_luong: 0, tong_hop: null, theo_toa: [] }, error: null });
    const ket = await tool('loi_nhuan_co_dong').execute({ so_luong: 20 }, ctx);
    expect(ket).toContain('không có quyền xem số của từng toà');
    expect(ket).toContain('Nguyen Co Dong');
    expect(ket).not.toContain('0 toà');
  });

  it('thiếu quyền tỷ lệ: nói rõ là thiếu quyền, không nói chưa tải được', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'not_permitted' } });
    await expect(tool('loi_nhuan_co_dong').execute({ so_luong: 20 }, ctx)).resolves.toMatch(/không có quyền xem phần chia lợi nhuận/);
  });
});

describe('bon mien nhay cam — khoa quyen va cong tac rollout', () => {
  it('moi tool gac bang DUNG khoa quyen cua man hinh no doc', () => {
    // Cấp lương/lợi nhuận/chat riêng tư qua Copilot bằng một quyền RỘNG hơn là mở
    // cửa sau vòng qua chính hàng rào của màn hình.
    const MONG_DOI: Record<string, { module: string; action: string }> = {
      bang_luong_ky: { module: 'salary', action: 'view' },
      loi_nhuan_co_dong: { module: 'shareholder_profit', action: 'view' },
      hoi_thoai_zalo: { module: 'chat_zalo', action: 'view' },
      trang_thai_mang: { module: 'network_center', action: 'view' },
    };
    for (const [ten, quyen] of Object.entries(MONG_DOI)) {
      expect(tool(ten).requiredPermission, ten).toEqual(quyen);
    }
  });

  it('rolloutKey nao cung phai la mot contract CO THAT', () => {
    // Bịa một khoá ở đây tạo một hàng trong trang admin mà
    // `set_copilot_feature_flag_v2` từ chối (RPC chỉ UPDATE dòng ĐÃ SEED), tức
    // người vận hành bấm nút và nhận một lỗi không tự chữa được.
    const khoaCoThat = new Set(COPILOT_ROLLOUT_CONTRACTS.map((c) => c.contractId));
    for (const ten of ['bang_luong_ky', 'loi_nhuan_co_dong', 'hoi_thoai_zalo', 'trang_thai_mang']) {
      const khoa = tool(ten).rolloutKey;
      expect(khoa, `${ten} khong khai rolloutKey`).toBeTruthy();
      expect(khoaCoThat.has(String(khoa)), `${ten}: rolloutKey "${khoa}" khong co trong contract`).toBe(true);
    }
    // Ba trong bốn trang nằm trong COPILOT_PAGE_EXEMPTIONS nên KHÔNG có contract
    // trang — và ba tool đó có khoá RIÊNG chứ không mượn khoá của trang khác.
    // Mượn (bản đầu dùng `reports.finance` cho bảng lương) nghĩa là bật rollout
    // báo cáo tài chính cũng bật luôn tool lương: hai quyết định vận hành không
    // liên quan trên một công tắc.
    expect(tool('hoi_thoai_zalo').rolloutKey).toBe('chat-zalo.list');
    expect(tool('bang_luong_ky').rolloutKey).toBe('copilot.sensitive.salary');
    expect(tool('loi_nhuan_co_dong').rolloutKey).toBe('copilot.sensitive.shareholder-profit');
    expect(tool('trang_thai_mang').rolloutKey).toBe('copilot.sensitive.network');
    // Và không tool nào của lát này được dùng chung khoá với tool khác.
    const khoa = ['bang_luong_ky', 'loi_nhuan_co_dong', 'hoi_thoai_zalo', 'trang_thai_mang'].map(
      (ten) => tool(ten).rolloutKey,
    );
    expect(new Set(khoa).size).toBe(khoa.length);
  });

  it('khong tool nao cham vao mot RPC ghi cua Network Center hay Zalo', async () => {
    const source = await import('node:fs').then(({ readFileSync }) =>
      readFileSync('src/copilot/tools/nghiepVuTools.ts', 'utf8'),
    );
    for (const ten of [
      'network_center_execute_action_v1',
      'network_center_ack_incident_v1',
      'network_center_create_maintenance_v1',
      'network_center_cancel_maintenance_v1',
      'network_center_request_snapshot_v1',
      'network_center_update_settings_v1',
      'zalo_send',
      'zalo_broadcast',
      'zalo_recall',
    ]) {
      expect(source, ten).not.toContain(ten);
    }
  });
});

describe('registry source contract', () => {
  it('does not query customers or contracts from the browser tools', async () => {
    const source = await import('node:fs').then(({ readFileSync }) =>
      readFileSync('src/copilot/tools/registry.ts', 'utf8'),
    );
    expect(source).toContain("copilot_customer_search_v1");
    expect(source).toContain("copilot_expiring_contracts_v1");
    expect(source).not.toMatch(/\.from\('customers'\)/);
    expect(source).not.toMatch(/\.from\('contracts'\)/);
  });

  it('reads every join-scoped table through RPC only, never from the browser', async () => {
    const source = await import('node:fs').then(({ readFileSync }) =>
      readFileSync('src/copilot/tools/nghiepVuTools.ts', 'utf8'),
    );
    for (const rpcName of [
      'copilot_contract_search_v1',
      'copilot_contract_detail_v1',
      'copilot_income_expense_search_v1',
      'copilot_pending_requests_v1',
      'copilot_lead_search_v1',
      'copilot_meter_readings_v1',
      'copilot_vehicle_search_v1',
      'copilot_tasks_v1',
      'copilot_material_stock_v1',
      'copilot_report_vacant_rooms_v1',
      'copilot_report_renewals_v1',
      'copilot_report_terminations_v1',
      'copilot_report_new_leases_v1',
      'copilot_report_expense_ratio_v1',
      'copilot_report_daily_cashbook_v1',
      'copilot_report_cash_flow_v1',
      'copilot_report_payment_schedule_v1',
      'copilot_report_overpayment_v1',
      'copilot_report_deposits_v1',
      'copilot_salary_summary_v1',
      'copilot_shareholder_profit_v1',
      'copilot_zalo_conversations_v1',
      'copilot_network_status_v1',
    ]) {
      expect(source, rpcName).toContain(`'${rpcName}'`);
    }
    for (const table of [
      'contracts',
      'income_expenses',
      'approval_requests',
      'invoices',
      'leads',
      'meter_readings',
      'vehicles',
      'jobs',
      'materials',
      'rooms',
      'deposits',
      'contract_extensions',
      'contract_terminations',
      'income_expense_items',
      'income_expense_types',
      'salary_monthly',
      'profit_monthly',
      'profit_allocations',
      'shareholders',
      'zalo_conversations',
      'zalo_messages',
      'network_devices',
      'network_device_current',
      'network_incidents',
      'network_client_current',
    ]) {
      expect(source, table).not.toMatch(new RegExp(`\\.from\\('${table}'\\)`));
    }
  });
});

describe('danh_sach_kho_tai_san - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls the selected-organization warehouse RPC with a trimmed bounded query', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, kho: [] }, error: null });
    await tool('danh_sach_kho_tai_san').execute({ tu_khoa: '  Tầng hầm A  ', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_warehouse_directory_v1', {
      p_organization_id: ORG,
      p_query: 'Tầng hầm A',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats warehouse and authorized building facts without identifiers or creator details', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        kho: [
          {
            ma: 'KHO-A1B2C3D4',
            ten: 'Kho vật tư A',
            vi_tri: 'Tầng hầm B1',
            toa_nha: 'Toà A',
            user_id: 'creator-private-id',
            organization_id: 'foreign-org-id',
          },
        ],
      },
      error: null,
    });
    const result = await tool('danh_sach_kho_tai_san').execute({ so_luong: 20 }, ctx);
    expect(result).toContain('KHO-A1B2C3D4');
    expect(result).toContain('Kho vật tư A');
    expect(result).toContain('Tầng hầm B1');
    expect(result).toContain('Toà A');
    expect(result).toContain('/settings/categories/warehouses');
    expect(result).not.toContain('creator-private-id');
    expect(result).not.toContain('foreign-org-id');
  });

  it('keeps empty and RPC-error results explicit', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, kho: [] }, error: null });
    await expect(tool('danh_sach_kho_tai_san').execute({ so_luong: 20 }, ctx)).resolves.toMatch(/không có kho/i);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('danh_sach_kho_tai_san').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });

  it('uses the dedicated warehouse rollout key with warehouses.view permission', () => {
    expect(tool('danh_sach_kho_tai_san').rolloutKey).toBe(KHOA_ROLLOUT_KHO_TAI_SAN);
    expect(tool('danh_sach_kho_tai_san').requiredPermission).toEqual({ module: 'warehouses', action: 'view' });
    expect(COPILOT_ROLLOUT_CONTRACTS.some((entry) => entry.contractId === KHOA_ROLLOUT_KHO_TAI_SAN)).toBe(true);
  });
});

describe('danh_sach_nha_cung_cap - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls the selected-organization supplier RPC with a trimmed bounded query', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, nha_cung_cap: [] }, error: null });
    await tool('danh_sach_nha_cung_cap').execute({ tu_khoa: '  Điện nước An Phát  ', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_supplier_directory_v1', {
      p_organization_id: ORG,
      p_query: 'Điện nước An Phát',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats only the supplier alias and name, ignoring contact and ownership fields', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        nha_cung_cap: [{
          ma: 'NCC-A1B2C3D4',
          ten: 'Điện nước An Phát',
          phone: '0900000000',
          email: 'private@example.test',
          address: 'Địa chỉ riêng',
          user_id: 'creator-private-id',
          organization_id: 'foreign-org-id',
        }],
      },
      error: null,
    });
    const result = await tool('danh_sach_nha_cung_cap').execute({ so_luong: 20 }, ctx);
    expect(result).toContain('NCC-A1B2C3D4');
    expect(result).toContain('Điện nước An Phát');
    expect(result).toContain('/settings/categories/suppliers');
    for (const privateValue of ['0900000000', 'private@example.test', 'Địa chỉ riêng', 'creator-private-id', 'foreign-org-id']) {
      expect(result).not.toContain(privateValue);
    }
  });

  it('keeps empty and RPC-error results explicit', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, nha_cung_cap: [] }, error: null });
    await expect(tool('danh_sach_nha_cung_cap').execute({ so_luong: 20 }, ctx)).resolves.toMatch(/không có nhà cung cấp/i);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('danh_sach_nha_cung_cap').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });

  it('uses the dedicated supplier rollout key with suppliers.view permission', () => {
    expect(tool('danh_sach_nha_cung_cap').rolloutKey).toBe(KHOA_ROLLOUT_NHA_CUNG_CAP);
    expect(tool('danh_sach_nha_cung_cap').requiredPermission).toEqual({ module: 'suppliers', action: 'view' });
    expect(COPILOT_ROLLOUT_CONTRACTS.some((entry) => entry.contractId === KHOA_ROLLOUT_NHA_CUNG_CAP)).toBe(true);
  });
});

describe('danh_sach_loai_tai_san - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls the selected-organization asset-type RPC with a trimmed bounded query', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, loai_tai_san: [] }, error: null });
    await tool('danh_sach_loai_tai_san').execute({ tu_khoa: '  Thiết bị điện  ', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_asset_type_directory_v1', {
      p_organization_id: ORG,
      p_query: 'Thiết bị điện',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats only the derived type alias and name, ignoring descriptions and ownership fields', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        loai_tai_san: [{
          ma: 'LTS-A1B2C3D4',
          ten: 'Thiết bị điện',
          description: 'Ghi chú nội bộ',
          user_id: 'creator-private-id',
          organization_id: 'foreign-org-id',
        }],
      },
      error: null,
    });
    const result = await tool('danh_sach_loai_tai_san').execute({ so_luong: 20 }, ctx);
    expect(result).toContain('LTS-A1B2C3D4');
    expect(result).toContain('Thiết bị điện');
    expect(result).toContain('/settings/categories/asset-types');
    for (const privateValue of ['Ghi chú nội bộ', 'creator-private-id', 'foreign-org-id']) {
      expect(result).not.toContain(privateValue);
    }
  });

  it('keeps empty and RPC-error results explicit', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, loai_tai_san: [] }, error: null });
    await expect(tool('danh_sach_loai_tai_san').execute({ so_luong: 20 }, ctx)).resolves.toMatch(/không có loại tài sản/i);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('danh_sach_loai_tai_san').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });

  it('uses the dedicated asset-type rollout key with asset_types.view permission', () => {
    expect(tool('danh_sach_loai_tai_san').rolloutKey).toBe(KHOA_ROLLOUT_LOAI_TAI_SAN);
    expect(tool('danh_sach_loai_tai_san').requiredPermission).toEqual({ module: 'asset_types', action: 'view' });
    expect(COPILOT_ROLLOUT_CONTRACTS.some((entry) => entry.contractId === KHOA_ROLLOUT_LOAI_TAI_SAN)).toBe(true);
  });
});

describe('danh_sach_loai_cong_viec - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls the selected-organization job-type RPC with a trimmed bounded query', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, loai_cong_viec: [] }, error: null });
    await tool('danh_sach_loai_cong_viec').execute({ tu_khoa: '  Sửa điện  ', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_job_type_directory_v1', {
      p_organization_id: ORG,
      p_query: 'Sửa điện',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats visible configuration while ignoring private descriptions, automation and ownership fields', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        loai_cong_viec: [{
          ma: 'LCV-A1B2C3D4',
          ten: 'Sửa điện',
          bo_phan: 'Kỹ thuật',
          nhom: 'Bảo trì',
          han_lien_he_phut: 15,
          han_tiep_nhan_phut: 30,
          han_hoan_thanh_phut: 120,
          description: 'Ghi chú nội bộ',
          auto_assign: true,
          bonus_amount: 100000,
          user_id: 'creator-private-id',
          organization_id: 'foreign-org-id',
        }],
      },
      error: null,
    });
    const result = await tool('danh_sach_loai_cong_viec').execute({ so_luong: 20 }, ctx);
    for (const visible of ['LCV-A1B2C3D4', 'Sửa điện', 'Kỹ thuật', 'Bảo trì', '15 phút', '30 phút', '120 phút']) {
      expect(result).toContain(visible);
    }
    expect(result).toContain('/settings/categories/task-types');
    for (const privateValue of ['Ghi chú nội bộ', 'creator-private-id', 'foreign-org-id', '100000']) {
      expect(result).not.toContain(privateValue);
    }
  });

  it('keeps empty and RPC-error results explicit', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, loai_cong_viec: [] }, error: null });
    await expect(tool('danh_sach_loai_cong_viec').execute({ so_luong: 20 }, ctx)).resolves.toMatch(/không có loại công việc/i);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('danh_sach_loai_cong_viec').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });

  it('uses the dedicated job-type rollout key with task_types.view permission', () => {
    expect(tool('danh_sach_loai_cong_viec').rolloutKey).toBe(KHOA_ROLLOUT_LOAI_CONG_VIEC);
    expect(tool('danh_sach_loai_cong_viec').requiredPermission).toEqual({ module: 'task_types', action: 'view' });
    expect(COPILOT_ROLLOUT_CONTRACTS.some((entry) => entry.contractId === KHOA_ROLLOUT_LOAI_CONG_VIEC)).toBe(true);
  });
});

describe('danh_sach_tang - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls the selected-organization floor RPC with a trimmed bounded query', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, tang: [] }, error: null });
    await tool('danh_sach_tang').execute({ tu_khoa: '  Toà A  ', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_floor_directory_v1', {
      p_organization_id: ORG,
      p_query: 'Toà A',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats only floor number, name, state and authorized building', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        tang: [{
          ma: 'TANG-A1B2C3D4',
          so_tang: 3,
          ten: 'Tầng 3',
          trang_thai: 'active',
          toa_nha: 'Toà A',
          description: 'Ghi chú nội bộ',
          user_id: 'creator-private-id',
          organization_id: 'foreign-org-id',
        }],
      },
      error: null,
    });
    const result = await tool('danh_sach_tang').execute({ so_luong: 20 }, ctx);
    for (const visible of ['TANG-A1B2C3D4', 'Tầng 3', 'đang hoạt động', 'Toà A']) {
      expect(result).toContain(visible);
    }
    expect(result).toContain('/settings/categories/floors');
    for (const privateValue of ['Ghi chú nội bộ', 'creator-private-id', 'foreign-org-id']) {
      expect(result).not.toContain(privateValue);
    }
  });

  it('keeps empty and RPC-error results explicit', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, tang: [] }, error: null });
    await expect(tool('danh_sach_tang').execute({ so_luong: 20 }, ctx)).resolves.toMatch(/không có tầng/i);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('danh_sach_tang').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });

  it('uses the dedicated floor rollout key with categories.view permission', () => {
    expect(tool('danh_sach_tang').rolloutKey).toBe(KHOA_ROLLOUT_DANH_SACH_TANG);
    expect(tool('danh_sach_tang').requiredPermission).toEqual({ module: 'categories', action: 'view' });
    expect(COPILOT_ROLLOUT_CONTRACTS.some((entry) => entry.contractId === KHOA_ROLLOUT_DANH_SACH_TANG)).toBe(true);
  });
});

describe('danh_sach_hotline - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls the selected-organization hotline RPC with a trimmed bounded query', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, hotline: [] }, error: null });
    await tool('danh_sach_hotline').execute({ tu_khoa: '  CSKH Toà A  ', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_hotline_directory_v1', {
      p_organization_id: ORG,
      p_query: 'CSKH Toà A',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats only a public hotline name, phone and state without internal or ownership fields', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        hotline: [{
          ma: 'HOT-A1B2C3D4',
          ten: 'CSKH Toà A',
          so_dien_thoai: '0900000000',
          trang_thai: true,
          description: 'Ghi chú trực nội bộ',
          user_id: 'creator-private-id',
          organization_id: 'foreign-org-id',
        }],
      },
      error: null,
    });
    const result = await tool('danh_sach_hotline').execute({ so_luong: 20 }, ctx);
    for (const visible of ['HOT-A1B2C3D4', 'CSKH Toà A', '0900000000', 'đang hoạt động']) {
      expect(result).toContain(visible);
    }
    expect(result).toContain('/settings/categories/hotlines');
    for (const privateValue of ['Ghi chú trực nội bộ', 'creator-private-id', 'foreign-org-id']) {
      expect(result).not.toContain(privateValue);
    }
  });

  it('keeps empty and RPC-error results explicit', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, hotline: [] }, error: null });
    await expect(tool('danh_sach_hotline').execute({ so_luong: 20 }, ctx)).resolves.toMatch(/không có hotline/i);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('danh_sach_hotline').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });

  it('uses the dedicated hotline rollout key with hotline.view permission', () => {
    expect(tool('danh_sach_hotline').rolloutKey).toBe(KHOA_ROLLOUT_DANH_SACH_HOTLINE);
    expect(tool('danh_sach_hotline').requiredPermission).toEqual({ module: 'hotline', action: 'view' });
    expect(COPILOT_ROLLOUT_CONTRACTS.some((entry) => entry.contractId === KHOA_ROLLOUT_DANH_SACH_HOTLINE)).toBe(true);
  });
});

describe('danh_sach_dinh_muc_dich_vu - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls the selected-organization quota RPC with a trimmed bounded query', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, dinh_muc: [] }, error: null });
    await tool('danh_sach_dinh_muc_dich_vu').execute({ tu_khoa: '  Điện sinh hoạt  ', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_service_quota_directory_v1', {
      p_organization_id: ORG,
      p_query: 'Điện sinh hoạt',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats only quota names and tier price configuration', async () => {
    rpc.mockResolvedValue({
      data: { gioi_han: 20, so_luong: 1, dinh_muc: [{
        ma: 'DM-A1B2C3D4', ten: 'Điện sinh hoạt',
        bac: [{ so_bac: 1, tu: 0, den: 50, don_gia: 3000 }, { so_bac: 2, tu: 50, den: null, don_gia: 4000 }],
        description: 'Ghi chú nội bộ', user_id: 'creator-private-id', organization_id: 'foreign-org-id',
      }] },
      error: null,
    });
    const result = await tool('danh_sach_dinh_muc_dich_vu').execute({ so_luong: 20 }, ctx);
    for (const visible of ['DM-A1B2C3D4', 'Điện sinh hoạt', 'bậc 1', '0–50', '3.000', 'bậc 2', 'từ 50', '4.000']) expect(result).toContain(visible);
    expect(result).toContain('/settings/categories/service-quotas');
    for (const privateValue of ['Ghi chú nội bộ', 'creator-private-id', 'foreign-org-id']) expect(result).not.toContain(privateValue);
  });

  it('keeps empty and RPC-error results explicit', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, dinh_muc: [] }, error: null });
    await expect(tool('danh_sach_dinh_muc_dich_vu').execute({ so_luong: 20 }, ctx)).resolves.toMatch(/không có định mức/i);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('danh_sach_dinh_muc_dich_vu').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });

  it('uses the dedicated quota rollout key with service_quotas.view permission', () => {
    expect(tool('danh_sach_dinh_muc_dich_vu').rolloutKey).toBe(KHOA_ROLLOUT_DINH_MUC_DICH_VU);
    expect(tool('danh_sach_dinh_muc_dich_vu').requiredPermission).toEqual({ module: 'service_quotas', action: 'view' });
    expect(COPILOT_ROLLOUT_CONTRACTS.some((entry) => entry.contractId === KHOA_ROLLOUT_DINH_MUC_DICH_VU)).toBe(true);
  });
});

describe('danh_sach_bao_tri_tai_san - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls the selected-organization maintenance RPC with a trimmed bounded query', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, bao_tri: [] }, error: null });
    await tool('danh_sach_bao_tri_tai_san').execute({ tu_khoa: '  Máy bơm  ', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_asset_maintenance_directory_v1', {
      p_organization_id: ORG,
      p_query: 'Máy bơm',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats only asset, date and maintenance state', async () => {
    rpc.mockResolvedValue({
      data: { gioi_han: 20, so_luong: 1, bao_tri: [{
        ma: 'BT-A1B2C3D4', tai_san: 'Máy bơm tầng hầm', ngay: '2026-09-08', trang_thai: 'IN_PROGRESS',
        cost: 980000, notes: 'Số điện thoại thợ 0900000000', assigned_to: 'staff-private-id', user_id: 'creator-private-id',
      }] },
      error: null,
    });
    const result = await tool('danh_sach_bao_tri_tai_san').execute({ so_luong: 20 }, ctx);
    for (const visible of ['BT-A1B2C3D4', 'Máy bơm tầng hầm', '2026-09-08', 'đang xử lý']) expect(result).toContain(visible);
    expect(result).toContain('/assets');
    for (const privateValue of ['980000', 'Số điện thoại thợ', 'staff-private-id', 'creator-private-id']) expect(result).not.toContain(privateValue);
  });

  it('keeps empty and RPC-error results explicit', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, bao_tri: [] }, error: null });
    await expect(tool('danh_sach_bao_tri_tai_san').execute({ so_luong: 20 }, ctx)).resolves.toMatch(/không có lịch sử bảo trì/i);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('danh_sach_bao_tri_tai_san').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });

  it('uses the dedicated maintenance rollout key with assets.view permission', () => {
    expect(tool('danh_sach_bao_tri_tai_san').rolloutKey).toBe(KHOA_ROLLOUT_BAO_TRI_TAI_SAN);
    expect(tool('danh_sach_bao_tri_tai_san').requiredPermission).toEqual({ module: 'assets', action: 'view' });
    expect(COPILOT_ROLLOUT_CONTRACTS.some((entry) => entry.contractId === KHOA_ROLLOUT_BAO_TRI_TAI_SAN)).toBe(true);
  });
});

describe('danh_sach_toa_nha - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls the selected-organization building RPC with a trimmed bounded query', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, toa_nha: [] }, error: null });
    await tool('danh_sach_toa_nha').execute({ tu_khoa: '  Toà A  ', so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_building_directory_v1', {
      p_organization_id: ORG,
      p_query: 'Toà A',
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats only building identity, operational type, state and capacity', async () => {
    rpc.mockResolvedValue({
      data: { gioi_han: 20, so_luong: 1, toa_nha: [{
        ma: 'TOA-A1B2C3D4', ten: 'Toà A', loai: 'APARTMENT', trang_thai: 'ACTIVE', so_tang: 9, so_phong: 120,
        street_address: '12 Đường Riêng', public_contact_phone: '0900000000', latitude: 10.7,
        longitude: 106.7, description: 'Ghi chú nội bộ', user_id: 'creator-private-id', organization_id: 'foreign-org-id',
      }] },
      error: null,
    });
    const result = await tool('danh_sach_toa_nha').execute({ so_luong: 20 }, ctx);
    for (const visible of ['TOA-A1B2C3D4', 'Toà A', 'căn hộ', 'đang hoạt động', '9 tầng', '120 phòng']) expect(result).toContain(visible);
    expect(result).toContain('/buildings');
    for (const privateValue of ['12 Đường Riêng', '0900000000', '10.7', '106.7', 'Ghi chú nội bộ', 'creator-private-id', 'foreign-org-id']) expect(result).not.toContain(privateValue);
  });

  it('keeps empty and RPC-error results explicit', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, toa_nha: [] }, error: null });
    await expect(tool('danh_sach_toa_nha').execute({ so_luong: 20 }, ctx)).resolves.toMatch(/không có toà nhà/i);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('danh_sach_toa_nha').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });

  it('uses a dedicated building rollout key with buildings.view permission', () => {
    expect(tool('danh_sach_toa_nha').rolloutKey).toBe(KHOA_ROLLOUT_DANH_SACH_TOA_NHA);
    expect(tool('danh_sach_toa_nha').requiredPermission).toEqual({ module: 'buildings', action: 'view' });
    expect(COPILOT_ROLLOUT_CONTRACTS.some((entry) => entry.contractId === KHOA_ROLLOUT_DANH_SACH_TOA_NHA)).toBe(true);
  });
});

describe('trang_thai_gach_no_tu_dong - server RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('calls the selected-organization status RPC with its bounded limit', async () => {
    rpc.mockResolvedValue({ data: { gioi_han: 20, so_luong: 0, cau_hinh: [] }, error: null });
    await tool('trang_thai_gach_no_tu_dong').execute({ so_luong: 20 }, ctx);
    expect(rpc).toHaveBeenCalledWith('copilot_auto_debt_status_v1', {
      p_organization_id: ORG,
      p_limit: 20,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it('formats only configuration state without account numbers, matching rules, or identifiers', async () => {
    rpc.mockResolvedValue({
      data: {
        gioi_han: 20,
        so_luong: 1,
        cau_hinh: [{
          pham_vi: 'THEO_TOA_NHA', trang_thai: true, da_cau_hinh_tai_khoan: true, da_cau_hinh_quy_tac: false,
          bank_account: '123456789', matching_rules: { secret: true }, user_id: 'private-owner', id: 'private-id',
        }],
      },
      error: null,
    });
    const result = await tool('trang_thai_gach_no_tu_dong').execute({ so_luong: 20 }, ctx);
    for (const visible of ['theo toà nhà', 'đang bật', 'đã có tài khoản', 'chưa có quy tắc']) expect(result).toContain(visible);
    expect(result).toContain('/settings/categories/auto-debt');
    for (const privateValue of ['123456789', 'secret', 'private-owner', 'private-id']) expect(result).not.toContain(privateValue);
  });

  it('keeps empty and RPC-error results explicit', async () => {
    rpc.mockResolvedValueOnce({ data: { gioi_han: 20, so_luong: 0, cau_hinh: [] }, error: null });
    await expect(tool('trang_thai_gach_no_tu_dong').execute({ so_luong: 20 }, ctx)).resolves.toMatch(/không có cấu hình/i);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed' } });
    await expect(tool('trang_thai_gach_no_tu_dong').execute({ so_luong: 20 }, ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa .+Dữ liệu của yêu cầu này chưa tải được\.$/), cause: { message: 'rpc failed' } });
  });

  it('uses a dedicated rollout key with auto_debt.view permission', () => {
    expect(tool('trang_thai_gach_no_tu_dong').rolloutKey).toBe(KHOA_ROLLOUT_TRANG_THAI_GACH_NO_TU_DONG);
    expect(tool('trang_thai_gach_no_tu_dong').requiredPermission).toEqual({ module: 'auto_debt', action: 'view' });
    expect(COPILOT_ROLLOUT_CONTRACTS.some((entry) => entry.contractId === KHOA_ROLLOUT_TRANG_THAI_GACH_NO_TU_DONG)).toBe(true);
  });
});

describe('remaining G1 reports — selected organization, period and permission', () => {
  const reports = [
    ['bao_cao_khuyen_mai', 'promotions', 'reports_real_estate', 'promotions', '/reports/real-estate/promotions'],
    ['bao_cao_ban_giao', 'handover', 'reports_finance', 'handover_report', '/reports/finance/ban-giao'],
    ['bao_cao_chu_ky_thu', 'collection_cycle', 'reports_finance', 'collection_cycle', '/reports/finance/thu-ban-giao'],
  ] as const;
  beforeEach(() => rpc.mockReset());
  for (const [name, suffix, module, action, route] of reports) {
    it(`${name}: bounded RPC uses selected org and full month, including leap day`, async () => {
      const t = tool(name);
      expect(t.requiredPermission).toEqual({ module, action });
      rpc.mockResolvedValue({ data: { gioi_han: 2, tong_hop: {} }, error: null });
      const result = await t.execute(t.inputSchema.parse({ ky: '2028-02', so_luong: 2 }), ctx);
      expect(rpc).toHaveBeenCalledWith(`copilot_report_${suffix}_v1`, expect.objectContaining({
        p_organization_id: ORG, p_tu: '2028-02-01', p_den: '2028-02-29', p_limit: 2,
      }));
      expect(result).toContain(route);
      expect(result).toMatch(/không có|Không có/);
    });
    it(`${name}: errors remain errors and invalid limits are rejected`, async () => {
      const t = tool(name);
      expect(() => t.inputSchema.parse({ so_luong: 51 })).toThrow();
      rpc.mockResolvedValue({ data: null, error: { message: 'not_permitted' } });
      await expect(t.execute(t.inputSchema.parse({}), ctx)).rejects.toMatchObject({ message: expect.stringMatching(/^Chưa /), cause: { message: 'not_permitted' } });
    });
  }
});
