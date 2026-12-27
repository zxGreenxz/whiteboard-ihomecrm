import { expect, it } from 'vitest';
import { nguoiNhanPhieu, nguoiTaoPhieu } from '../tenNguoi';

it('người nhận: chữ ghi trên phiếu trước, trống thì lấy tên tra từ hồ sơ', () => {
  expect(nguoiNhanPhieu({ payer_name: 'Tên ghi tay', payee_name: 'Tên hồ sơ' })).toBe('Tên ghi tay');
  expect(nguoiNhanPhieu({ payer_name: '  ', payee_name: 'Tên hồ sơ' })).toBe('Tên hồ sơ');
  expect(nguoiNhanPhieu({ payer_name: null })).toBeNull();
});

it('người tạo: phiếu máy lập không có tên thì ghi «Máy lập», phiếu tay thì để trống', () => {
  expect(nguoiTaoPhieu({ creator_name: 'Người Lập', system_source: 'termination.refund' })).toBe('Người Lập');
  expect(nguoiTaoPhieu({ creator_name: null, system_source: 'termination.refund' })).toBe('Máy lập');
  expect(nguoiTaoPhieu({ creator_name: '', system_source: null, salary_staff_id: 'nv-1' })).toBe('Máy lập');
  expect(nguoiTaoPhieu({ creator_name: null, system_source: null })).toBeNull();
});
