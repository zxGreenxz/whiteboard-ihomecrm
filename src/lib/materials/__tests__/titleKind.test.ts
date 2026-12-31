import { describe, expect, it } from 'vitest';
import { titleKind } from '@/lib/materials/titleKind';

describe('phân loại tên phiếu', () => {
  it('nhận ra khoản dịch vụ bằng đầu câu', () => {
    expect(titleKind('tiền công thợ điện')).toBe('service');
    expect(titleKind('phí vận chuyển')).toBe('service');
  });

  it('nhận ra cửa hàng và tên người nhưng không nhầm shopee', () => {
    expect(titleKind('Cửa hàng điện nước Một Hai')).toBe('payee');
    expect(titleKind('NGUYEN VAN AN')).toBe('payee');
    expect(titleKind('mua shopee băng keo')).toBe('items');
  });

  it('chỉ coi họ viết hoa là tên người khi có từ hai đến năm chữ', () => {
    expect(titleKind('NGUYEN')).toBe('items');
    expect(titleKind('NGUYEN AN')).toBe('payee');
    expect(titleKind('NGUYEN VAN AN MOT HAI')).toBe('payee');
    expect(titleKind('NGUYEN VAN AN MOT HAI BA')).toBe('items');
  });
});
