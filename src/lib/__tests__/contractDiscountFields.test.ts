import { describe, expect, it } from 'vitest';
import { contractDiscountFields, contractDiscountUpdate } from '@/types/contract';

describe('contractDiscountFields', () => {
  it('reads numeric fields without casting legacy arrays or strings to amounts', () => {
    expect(contractDiscountFields([{ months: 12 }]).months).toBeUndefined();
    expect(contractDiscountFields(null).version).toBeUndefined();
    expect(contractDiscountFields({ months: 3, amount_per_month: 200000 })).toMatchObject({ months: 3, amount_per_month: 200000 });
    expect(contractDiscountFields({ version: 2, amount_per_month: '100000' })).toEqual({
      version: 2, amount_per_month: undefined, months: undefined,
    });
  });
});

describe('contractDiscountUpdate', () => {
  it('leaves unchanged data out of note-only edits', () => {
    expect(contractDiscountUpdate([{ months: 4 }], 0, 0)).toEqual({});
    expect(contractDiscountUpdate({ months: '2', amount_per_month: '50000' }, 0, 0)).toEqual({});
    expect(contractDiscountUpdate({ months: 2, amount_per_month: 50000, meta: true }, 2, 50000)).toEqual({});
    expect(contractDiscountUpdate({ version: 2 }, 2, 50000)).toEqual({});
    expect(contractDiscountUpdate({ months: 2, amount_per_month: 50000 })).toEqual({});
  });
  it('writes only deliberate changes and clears', () => {
    expect(contractDiscountUpdate(null, 2, 50000)).toEqual({ discounts: { months: 2, amount_per_month: 50000 } });
    expect(contractDiscountUpdate({ months: 2, amount_per_month: 50000 }, 0, 0)).toEqual({ discounts: null });
  });
});
