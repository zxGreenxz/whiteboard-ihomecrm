import { describe, expect, it } from 'vitest';
import { buildReceiptDraft, toReceiveInput, validateReceiptDraft } from '../receiptDraft';
import type { ReceiptDraftLine } from '@/types/materialFlow';
import { duLieu, phieu } from './mauKhoVatTu';

const voucher = phieu();
const original = buildReceiptDraft(voucher, duLieu(), null);
const draftWith = (changes: Partial<ReceiptDraftLine>) => ({ ...original, lines: [{ ...original.lines[0]!, ...changes }] });
const send = (changes: Partial<ReceiptDraftLine>) =>
  toReceiveInput({ voucher, draft: draftWith(changes), requestId: 'yc-1', expectedPurchaseId: null });

describe('chặn lệnh nhập kho sai số lượng', () => {
  it('mua và dùng hết 0,29 vẫn hợp lệ', () => {
    const use = { target: 'PLACE' as const, quantity: 0.29 };
    expect(send({ quantity: 0.29, use }).lines[0]).toMatchObject({ quantity: 0.29, use });
  });

  it.each([null, 0, -1, NaN, Infinity, 1.234])('không gửi số mua %s', quantity => {
    expect(() => send({ quantity, use: null })).toThrow(/Số lượng/);
  });

  it.each([0, -1, 1.01, NaN, Infinity])('báo đúng lý do khi dùng ngay %s trên một món', quantity => {
    const use = { target: 'PLACE' as const, quantity };
    expect(validateReceiptDraft(draftWith({ use }), voucher.total_amount)).toEqual([
      { key: original.lines[0]!.key, field: 'use', message: 'Dùng ngay phải lớn hơn 0 và không quá số lượng mua.' },
    ]);
    expect(() => send({ use })).toThrow(/Dùng ngay/);
  });

  it('không gửi số dùng ngay có ba số lẻ', () => {
    expect(() => send({ use: { target: 'JOB', job_id: 'cv-1', quantity: 0.001 } })).toThrow(/Dùng ngay/);
  });
});
