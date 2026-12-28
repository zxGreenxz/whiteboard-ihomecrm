// @vitest-environment jsdom
// Đợt 1b (06/12/2026): «Khu vực (quận cũ)» bắt buộc ở form tạo VÀ sửa toà, kể cả toà cũ đang trống `district` như 65NTG.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BuildingWithRelations } from '@/types/building';

const io = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn(), services: vi.fn(), save: vi.fn(), load: vi.fn() }));
const address = vi.hoisted(() => {
  const provinces = [{ code: 79, name: 'Thành phố Hồ Chí Minh' }, { code: 74, name: 'Tỉnh Bình Dương' }];
  const districts: Record<string, Array<{ code: number; name: string; province_code: number }>> = {
    '79': [{ code: 764, name: 'Quận Gò Vấp', province_code: 79 }, { code: 766, name: 'Quận Tân Bình', province_code: 79 }],
    '74': [{ code: 718, name: 'Thành phố Thủ Dầu Một', province_code: 74 }],
  };
  const wards: Record<string, Array<{ code: number; name: string; district_code: number }>> = {
    '764': [{ code: 26890, name: 'Phường 14', district_code: 764 }],
    '766': [{ code: 26965, name: 'Phường 15', district_code: 766 }],
  };
  const none: never[] = [];
  return { provinces, districts, wards, none };
});
vi.mock('@/hooks/useAddressData', () => ({
  useProvinces: () => ({ provinces: address.provinces, isLoading: false, error: null, retry: vi.fn() }),
  useDistricts: (code?: string | null) => ({ districts: (code && address.districts[code]) || address.none, isLoading: false, error: null, retry: vi.fn() }),
  useWards: (code?: string | null) => ({ wards: (code && address.wards[code]) || address.none, isLoading: false, error: null, retry: vi.fn() }),
}));
vi.mock('@/hooks/useBuildings', () => ({ useCreateBuilding: () => ({ mutateAsync: io.create, isPending: false }), useUpdateBuilding: () => ({ mutateAsync: io.update, isPending: false }) }));
vi.mock('@/hooks/useBuildingServices', () => ({ BuildingServicesPartialError: class extends Error {}, useBuildingServices: () => ({}), useUpsertBuildingServices: () => ({ mutateAsync: io.services, isPending: false }) }));
vi.mock('@/hooks/useServices', () => ({ useServices: () => ({}) }));
vi.mock('@/hooks/useDocumentTemplates', () => ({ useDocumentTemplatesByType: () => ({}) }));
vi.mock('../BuildingGeoSection', () => ({ default: () => null }));
vi.mock('../BuildingServicesSection', () => ({ default: () => null }));
vi.mock('@/components/residence/BuildingOwnershipDocs', () => ({ default: () => null }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org-a' }) }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'actor' }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => {
  const writer = { select: () => writer, in: () => writer, eq: () => writer, maybeSingle: async () => ({ data: { id: 'created-once', organization_id: 'org-a', deleted_at: null }, error: null }), is: async () => ({ data: [], error: null }) };
  return writer;
} } }));
vi.mock('@/lib/buildingLegalOwner', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/buildingLegalOwner')>(), loadBuildingLegalOwner: io.load, saveBuildingLegalOwner: io.save }));
import BuildingFormDialog from '../BuildingFormDialog';
import { EditBuildingDialog } from '../EditBuildingDialog';
import QuickCreateBuildingDialog from '@/components/rooms/QuickCreateBuildingDialog';
import { KHU_VUC_HINT, KHU_VUC_REQUIRED_MESSAGE } from '@/lib/buildingDistrict';

// Form toà đủ phần (chủ sở hữu, dịch vụ, Radix Select) chạy chậm khi cả bộ test chạy song song.
vi.setConfig({ testTimeout: 20_000 });
beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  HTMLElement.prototype.releasePointerCapture = vi.fn();
});
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('ihomecrm.selectedOrganizationId', 'org-a');
  io.load.mockResolvedValue(null);
  io.save.mockResolvedValue(undefined);
  io.services.mockResolvedValue(undefined);
  io.create.mockResolvedValue({ id: 'created-once' });
  io.update.mockImplementation(async ({ id }: { id: string }) => ({ id }));
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const KHU_VUC = /Khu vực \(quận cũ\)/;
const pick = (combobox: RegExp | string, option: string) => {
  fireEvent.keyDown(screen.getByRole('combobox', { name: combobox }), { key: 'ArrowDown' });
  fireEvent.keyDown(screen.getByRole('option', { name: option }), { key: 'Enter' });
};
const errorsShown = () => screen.queryAllByText(KHU_VUC_REQUIRED_MESSAGE);

const toa65: BuildingWithRelations = {
  id: 'toa-65', name: '65NTG', code: '65', type: 'APARTMENT', status: 'ACTIVE',
  province: 'Thành phố Hồ Chí Minh', district: '', ward: 'Phường An Hội Tây', street_address: '65 Nguyễn Tư Giản',
  total_floors: 1, description: null, has_elevator: false, contract_template_id: null, invoice_template_id: null,
  commission_tiers: [{ min_months: 5, max_months: 6, rate_percent: 50 }],
} as unknown as BuildingWithRelations;

describe('BuildingFormDialog — tạo toà', () => {
  it('chặn lưu khi chưa chọn Khu vực, chọn xong thì gửi đúng tên quận cũ', async () => {
    const close = vi.fn();
    render(<BuildingFormDialog open onOpenChange={close} />);
    expect(screen.getByText(`${KHU_VUC_HINT}.`)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Nhập tên toà nhà'), { target: { value: 'Toà mới' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(errorsShown()).toHaveLength(1));
    expect(io.create).not.toHaveBeenCalled();

    pick(/Tỉnh\/Thành phố/, 'Thành phố Hồ Chí Minh');
    // TP.HCM: danh sách quận cũ cố định (22 mục), không phải danh sách API.
    fireEvent.keyDown(screen.getByRole('combobox', { name: KHU_VUC }), { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')).toHaveLength(22);
    fireEvent.keyDown(screen.getByRole('option', { name: 'Quận Gò Vấp' }), { key: 'Enter' });
    await waitFor(() => expect(errorsShown()).toHaveLength(0));
    pick(/Xã\/Phường/, 'Phường 14');
    fireEvent.change(screen.getByPlaceholderText('Nhập địa chỉ chi tiết'), { target: { value: '1 Nguyễn Tư Giản' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(close).toHaveBeenCalledWith(false));
    expect(io.create).toHaveBeenCalledTimes(1);
    expect(io.create.mock.calls[0]![0]).toMatchObject({ province: 'Thành phố Hồ Chí Minh', district: 'Quận Gò Vấp', ward: 'Phường 14' });
  });

  it('tỉnh khác TP.HCM lấy quận từ API', async () => {
    render(<BuildingFormDialog open onOpenChange={vi.fn()} />);
    pick(/Tỉnh\/Thành phố/, 'Tỉnh Bình Dương');
    fireEvent.keyDown(screen.getByRole('combobox', { name: KHU_VUC }), { key: 'ArrowDown' });
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['Thành phố Thủ Dầu Một', 'Khác — nhập tay']);
  });
});

describe('BuildingFormDialog — sửa toà cũ đang trống Khu vực (65NTG)', () => {
  it('báo thiếu khu vực, chọn xong lưu được và giữ nguyên phường mới', async () => {
    const close = vi.fn();
    render(<BuildingFormDialog open onOpenChange={close} building={toa65} />);
    const luu = () => screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement;
    await waitFor(() => expect(luu().disabled).toBe(false));
    // Phường mới (sau 07/2025) không có trong danh sách phường cũ của API: vẫn hiện, không bị xoá.
    expect(screen.getByRole('combobox', { name: /Xã\/Phường/ }).textContent).toContain('Phường An Hội Tây (giá trị hiện tại)');
    fireEvent.click(luu());
    await waitFor(() => expect(errorsShown()).toHaveLength(1));
    expect(io.update).not.toHaveBeenCalled();

    pick(KHU_VUC, 'Quận Gò Vấp');
    expect(screen.getByRole('combobox', { name: /Xã\/Phường/ }).textContent).toContain('Phường An Hội Tây');
    fireEvent.click(luu());
    await waitFor(() => expect(close).toHaveBeenCalledWith(false));
    expect(io.update).toHaveBeenCalledTimes(1);
    expect(io.update.mock.calls[0]![0]).toMatchObject({ id: 'toa-65', updates: { district: 'Quận Gò Vấp', ward: 'Phường An Hội Tây', province: 'Thành phố Hồ Chí Minh' } });
  });
});

describe('EditBuildingDialog (trang chi tiết toà)', () => {
  it('toà trống Khu vực: Cập nhật bị chặn tới khi chọn khu vực', async () => {
    const close = vi.fn();
    render(<EditBuildingDialog open onOpenChange={close} building={toa65 as never} />);
    const submit = () => screen.getByRole('button', { name: 'Cập nhật' }) as HTMLButtonElement;
    await waitFor(() => expect(submit().disabled).toBe(false));
    expect(screen.getByText(`${KHU_VUC_HINT}.`)).toBeTruthy();
    fireEvent.click(submit());
    await waitFor(() => expect(errorsShown()).toHaveLength(1));
    expect(io.update).not.toHaveBeenCalled();
    pick(KHU_VUC, 'Quận Tân Bình');
    fireEvent.click(submit());
    await waitFor(() => expect(close).toHaveBeenCalledWith(false));
    expect(io.update.mock.calls[0]![0]).toMatchObject({ id: 'toa-65', updates: { district: 'Quận Tân Bình', ward: 'Phường An Hội Tây' } });
  });

  it('tỉnh khác (ô tỉnh gõ tay, không có API): nhập tay khu vực, chỉ khoảng trắng vẫn bị chặn', async () => {
    const close = vi.fn();
    render(<EditBuildingDialog open onOpenChange={close} building={{ ...toa65, province: 'Tỉnh Bình Dương' } as never} />);
    const submit = () => screen.getByRole('button', { name: 'Cập nhật' }) as HTMLButtonElement;
    await waitFor(() => expect(submit().disabled).toBe(false));
    const input = screen.getByRole('textbox', { name: KHU_VUC });
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.click(submit());
    await waitFor(() => expect(errorsShown()).toHaveLength(1));
    expect(io.update).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: ' Thành phố Dĩ An ' } });
    fireEvent.click(submit());
    await waitFor(() => expect(close).toHaveBeenCalledWith(false));
    expect(io.update.mock.calls[0]![0].updates.district).toBe('Thành phố Dĩ An');
  });
});

describe('QuickCreateBuildingDialog (tạo nhanh từ form căn hộ)', () => {
  it('không còn ghi district rỗng: bắt chọn khu vực rồi mới tạo', async () => {
    const created = vi.fn();
    render(<QuickCreateBuildingDialog open onOpenChange={vi.fn()} onCreated={created} />);
    fireEvent.change(screen.getByLabelText('Tên toà nhà *'), { target: { value: 'Toà nhanh' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo toà nhà' }));
    await waitFor(() => expect(errorsShown()).toHaveLength(1));
    expect(io.create).not.toHaveBeenCalled();
    pick(KHU_VUC, 'Quận 12');
    expect(errorsShown()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Tạo toà nhà' }));
    await waitFor(() => expect(created).toHaveBeenCalled());
    expect(io.create.mock.calls[0]![0]).toMatchObject({ name: 'Toà nhanh', district: 'Quận 12' });
  });

  it('chưa rõ tỉnh: cho chọn «Khác — nhập tay» và gửi đúng chữ đã nhập', async () => {
    render(<QuickCreateBuildingDialog open onOpenChange={vi.fn()} onCreated={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Tên toà nhà *'), { target: { value: 'Toà Dĩ An' } });
    pick(KHU_VUC, 'Khác — nhập tay');
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: KHU_VUC }), { target: { value: 'Thành phố Dĩ An' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo toà nhà' }));
    await waitFor(() => expect(io.create).toHaveBeenCalledTimes(1));
    expect(io.create.mock.calls[0]![0].district).toBe('Thành phố Dĩ An');
  });
});
