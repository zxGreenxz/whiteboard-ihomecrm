// Ô chọn loại việc tay sau migration loại việc hệ thống (20261218092556): công tắc đợt chưa bật thì danh sách y như trước.
import { describe, expect, it } from 'vitest';
import { isUnreleasedSystemJobType, selectableJobTypes } from '../jobTypeValidation';

const cu = { id: 'loai-cu', name: 'thay', is_active: true };
const cuDangTat = { id: 'loai-cu-tat', name: 'vệ', is_active: false };
const nhanLai = { id: 'loai-sua', name: 'sửa', is_active: true, system_key: 'sua_chua' };
const mayMoi = { id: 'loai-may', name: 'Kiểm tra nhà', is_active: false, system_key: 'kiem_tra_nha' };

describe('selectableJobTypes', () => {
  it('trước khi áp migration (dòng chưa có system_key): giữ nguyên danh sách', () => {
    const rows = [cu, cuDangTat, { id: 'loai-null', name: 'mua', is_active: null }];
    expect(selectableJobTypes(rows)).toEqual(rows);
  });

  it('sau khi áp: bỏ đúng loại máy tạo mới (system_key + đang tắt); loại nhận lại và loại cũ giữ nguyên thứ tự', () => {
    expect(selectableJobTypes([mayMoi, nhanLai, cu, cuDangTat]).map((t) => t.id)).toEqual(['loai-sua', 'loai-cu', 'loai-cu-tat']);
    expect([mayMoi, nhanLai, cu, cuDangTat].map(isUnreleasedSystemJobType)).toEqual([true, false, false, false]);
  });

  it('việc đang mang loại máy (sửa việc, ô lọc đang chọn): giữ loại đó để ô hiện đúng tên', () => {
    expect(selectableJobTypes([mayMoi, cu], 'loai-may').map((t) => t.id)).toEqual(['loai-may', 'loai-cu']);
    expect(selectableJobTypes([mayMoi, cu], null).map((t) => t.id)).toEqual(['loai-cu']);
  });

  it('system_key rỗng hoặc không phải chuỗi không tính là loại máy', () => {
    expect(isUnreleasedSystemJobType({ system_key: '', is_active: false })).toBe(false);
    expect(isUnreleasedSystemJobType({ system_key: 1, is_active: false })).toBe(false);
    expect(isUnreleasedSystemJobType({ system_key: 'decor', is_active: null })).toBe(false);
  });
});
