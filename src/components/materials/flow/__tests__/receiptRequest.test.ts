import { describe, expect, it, vi } from 'vitest';
import { onMaterialReceiptRequest, requestMaterialReceipt } from '@/lib/materials/receiptRequest';

describe('material receipt request bridge', () => {
  it('gửi một lượt, loại mã trùng và gỡ listener', () => {
    const listener = vi.fn();
    const off = onMaterialReceiptRequest(listener);
    requestMaterialReceipt({ voucherIds: ['a', 'a', '', 'b'] });
    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledWith({ voucherIds: ['a', 'b'] });
    off();
    requestMaterialReceipt({ voucherIds: ['c'] });
    expect(listener).toHaveBeenCalledOnce();
  });

  it('listener lỗi không làm lỗi lan ngược sang lưu phiếu', () => {
    const listener = vi.fn(() => { throw new Error('host unavailable'); });
    const off = onMaterialReceiptRequest(listener);
    expect(() => requestMaterialReceipt({ voucherIds: ['a'] })).not.toThrow();
    off();
  });
});
