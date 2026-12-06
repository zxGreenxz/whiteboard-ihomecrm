import { describe, expect, it } from 'vitest';
import {
  BuildingDistrictMissingError,
  HCM_LEGACY_DISTRICTS,
  KHU_VUC_REQUIRED_MESSAGE,
  assertBuildingDistrict,
  buildingDistrictChoices,
  buildingsMissingDistrict,
  isHoChiMinhCity,
  sameProvinceName,
} from '@/lib/buildingDistrict';
import { buildingSchema } from '@/lib/buildingValidation';
import { FinancialWorkflowError } from '@/lib/financialWorkflowError';
import { recordWriteMessage } from '@/lib/recordWriteOutcome';

const validBuilding = {
  name: '65NTG',
  province: 'Thành phố Hồ Chí Minh',
  district: 'Quận Gò Vấp',
  ward: 'Phường An Hội Tây',
  street_address: '65 Nguyễn Tư Giản',
};

describe('danh sách Khu vực (quận cũ) TP.HCM', () => {
  it('viết đúng định dạng đang có trên production và đủ 22 quận/huyện cũ', () => {
    const values = HCM_LEGACY_DISTRICTS.map(item => item.value);
    expect(values).toHaveLength(22);
    expect(new Set(values).size).toBe(22);
    // Sáu giá trị production đang dùng (06/12/2026) phải chọn lại được nguyên chữ.
    for (const prod of ['Quận Gò Vấp', 'Quận Tân Bình', 'Quận Tân Phú', 'Quận 1', 'Quận 3', 'Quận 12']) expect(values).toContain(prod);
    expect(values).toContain('Thành phố Thủ Đức');
    expect(values).toContain('Huyện Cần Giờ');
    expect(values).not.toContain('Quận 2');
    expect(values).not.toContain('Quận 9');
    expect(HCM_LEGACY_DISTRICTS.find(item => item.value === 'Thành phố Thủ Đức')?.note).toContain('Quận 2');
  });

  it('nhận ba cách ghi TP.HCM trên production, không nhận tỉnh khác', () => {
    for (const province of ['Hồ Chí Minh', 'TP Hồ Chí Minh', 'Thành phố Hồ Chí Minh', 'TP.HCM', 'tp hcm']) expect(isHoChiMinhCity(province)).toBe(true);
    for (const province of ['Thành phố Hà Nội', 'Tỉnh Bình Dương', '', null, undefined]) expect(isHoChiMinhCity(province)).toBe(false);
  });

  it('so tên tỉnh bỏ tiền tố và dấu để form sửa nhận lại «Hồ Chí Minh» cũ', () => {
    expect(sameProvinceName('Thành phố Hồ Chí Minh', 'Hồ Chí Minh')).toBe(true);
    expect(sameProvinceName('Thành phố Hồ Chí Minh', 'TP Hồ Chí Minh')).toBe(true);
    expect(sameProvinceName('Tỉnh Bình Dương', 'Bình Dương')).toBe(true);
    expect(sameProvinceName('Thành phố Hà Nội', 'Hồ Chí Minh')).toBe(false);
    expect(sameProvinceName('', 'Hồ Chí Minh')).toBe(false);
  });
});

describe('lựa chọn cho ô Khu vực', () => {
  it('TP.HCM: chỉ danh sách cố định, không cần nhập tay', () => {
    const choices = buildingDistrictChoices({ province: 'Hồ Chí Minh', apiDistricts: ['Quận lạ từ API'], current: '' });
    expect(choices.mode).toBe('select');
    expect(choices.allowManual).toBe(false);
    expect(choices.options.map(option => option.value)).toEqual(HCM_LEGACY_DISTRICTS.map(item => item.value));
    expect(choices.options.find(option => option.value === 'Thành phố Thủ Đức')?.label).toBe('Thành phố Thủ Đức (gồm Quận 2, Quận 9, Quận Thủ Đức cũ)');
  });

  it('chưa chọn tỉnh (tạo nhanh): danh sách TP.HCM kèm nhập tay', () => {
    const choices = buildingDistrictChoices({ province: '' });
    expect(choices.mode).toBe('select');
    expect(choices.allowManual).toBe(true);
    expect(choices.options[0]?.value).toBe('Quận 1');
  });

  it('tỉnh khác: lấy quận từ API; API không có thì nhập tay', () => {
    const fromApi = buildingDistrictChoices({ province: 'Tỉnh Bình Dương', apiDistricts: ['Thành phố Thủ Dầu Một', ' Thành phố Thủ Dầu Một ', 'Thành phố Dĩ An'] });
    expect(fromApi.mode).toBe('select');
    expect(fromApi.options.map(option => option.value)).toEqual(['Thành phố Thủ Dầu Một', 'Thành phố Dĩ An']);
    expect(fromApi.allowManual).toBe(true);
    expect(buildingDistrictChoices({ province: 'Tỉnh Bình Dương', apiDistricts: [] }).mode).toBe('manual');
    expect(buildingDistrictChoices({ province: 'Tỉnh Bình Dương' }).mode).toBe('manual');
  });

  it('giá trị đang lưu không có trong danh sách vẫn được giữ làm một lựa chọn', () => {
    const choices = buildingDistrictChoices({ province: 'Hồ Chí Minh', current: 'Gò Vấp' });
    expect(choices.options[0]).toEqual({ value: 'Gò Vấp', label: 'Gò Vấp (giá trị hiện tại)' });
    expect(buildingDistrictChoices({ province: 'Hồ Chí Minh', current: 'Quận Gò Vấp' }).options).toHaveLength(22);
  });
});

describe('bắt buộc Khu vực khi tạo / sửa toà', () => {
  it('schema form toà từ chối khu vực rỗng hoặc chỉ khoảng trắng bằng câu rõ', () => {
    for (const district of ['', '   ']) {
      const result = buildingSchema.safeParse({ ...validBuilding, district });
      expect(result.success).toBe(false);
      expect(result.error?.issues.find(issue => issue.path[0] === 'district')?.message).toBe(KHU_VUC_REQUIRED_MESSAGE);
    }
  });

  it('schema nhận khu vực hợp lệ và gom khoảng trắng thừa', () => {
    const result = buildingSchema.safeParse({ ...validBuilding, district: '  Quận   Gò Vấp ' });
    expect(result.success).toBe(true);
    expect(result.data?.district).toBe('Quận Gò Vấp');
  });

  it('hàng rào lớp ghi trả lời từ chối rõ (failure), form hiện nguyên câu', () => {
    expect(assertBuildingDistrict(' Quận 12 ', 'tạo tòa nhà')).toBe('Quận 12');
    let caught: unknown;
    try { assertBuildingDistrict('  ', 'tạo tòa nhà'); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(BuildingDistrictMissingError);
    expect(caught).toBeInstanceOf(FinancialWorkflowError);
    expect((caught as FinancialWorkflowError).outcome).toBe('failure');
    expect(recordWriteMessage(caught, 'tạo tòa nhà')).toContain('thiếu Khu vực (quận cũ)');
    expect(() => assertBuildingDistrict(null, 'cập nhật tòa nhà')).toThrow(/Chưa cập nhật tòa nhà/);
  });

  it('liệt kê toà thật thiếu khu vực để báo lại, bỏ qua toà ảo', () => {
    const rows = [
      { id: '1', name: '65NTG', district: '' },
      { id: '2', name: '102LVT', district: 'Quận Gò Vấp' },
      { id: '3', name: 'Kho VP', district: '', is_virtual: true },
      { id: '4', name: 'Toà trắng', district: '  ' },
      { id: '5', name: 'Toà null', district: null },
    ];
    expect(buildingsMissingDistrict(rows).map(row => row.name)).toEqual(['65NTG', 'Toà trắng', 'Toà null']);
  });
});
