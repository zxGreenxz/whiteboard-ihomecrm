// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import {
  mergeSaleBonus, newQuickRoomDraft, promoMentionsSaleBonus, quickRoomChanges, quickRoomDraftDirty, quickRoomPriceWarning, readQuickRoomDrafts,
  roomSearchMatches, splitSaleBonusClauses,
} from '../quickRoomDraft';

const values = {
  rentPrice: 3_000_000, area: 24.5, roomType: 'Studio', amenities: ['Máy lạnh'],
  saleNote: 'Giảm tháng đầu', saleBonusNote: 'Nội bộ', description: 'Ban công', images: ['https://example.test/old.jpg'],
};
const perms = { edit: true, images: true };
afterEach(() => sessionStorage.clear());

it('sends only changed fields and distinguishes keeping from explicitly clearing nullable fields', () => {
  const draft = newQuickRoomDraft(values, 'a'.repeat(32));
  expect(quickRoomChanges(draft, perms)).toEqual({ patch: {}, errors: {} });
  draft.price = '3200000'; draft.area = ''; draft.saleNote = ''; draft.description = 'Ban công mới';
  expect(quickRoomChanges(draft, perms)).toEqual({
    patch: { rent_price: 3_200_000, area: null, sale_note: null, description: 'Ban công mới' }, errors: {},
  });
  expect(draft.original.images).toEqual(values.images);
});

it.each(['', '-1', '2.5', '4.25', '0.000', '04.250.000', '4.2500.000', '4,25tr', 'abc3000', '9007199254740992'])('retains invalid price %j as a draft and blocks validation', price => {
  const draft = newQuickRoomDraft(values, 'a'.repeat(32)); draft.price = price;
  expect(quickRoomDraftDirty(draft)).toBe(true);
  expect(quickRoomChanges(draft, perms).errors.price).toBeTruthy();
});

it.each(['-1', '1.234', '1000001', 'NaN'])('rejects invalid area %s', area => {
  const draft = newQuickRoomDraft(values, 'a'.repeat(32)); draft.area = area;
  expect(quickRoomChanges(draft, perms).errors.area).toBeTruthy();
});

it('normalizes a decimal comma and deduplicates amenities without touching unchanged image URLs', () => {
  const draft = newQuickRoomDraft(values, 'a'.repeat(32));
  draft.area = '25,75'; draft.amenities = ' Máy lạnh \nMáy lạnh\nTủ lạnh\n';
  expect(quickRoomChanges(draft, perms)).toEqual({ patch: { area: 25.75, amenities: ['Máy lạnh', 'Tủ lạnh'] }, errors: {} });
});

it('cannot mix room fields into an image-only write after a capability change', () => {
  const draft = newQuickRoomDraft(values, 'a'.repeat(32));
  draft.price = '4000000'; draft.saleBonusNote = 'Thưởng mới'; draft.images.push('room-sale-images/actor/new.jpg');
  expect(quickRoomChanges(draft, { edit: false, images: true })).toEqual({ patch: { images: draft.images }, errors: {} });
});

it('an image-only edit by a room editor preserves null legacy price and unchanged unnormalized fields', () => {
  const draft = newQuickRoomDraft({
    ...values, rentPrice: null, roomType: ' Studio ', saleNote: '  Chính sách cũ  ',
    saleBonusNote: ' x '.repeat(1000), description: ' Mô tả cũ ', amenities: [' Máy lạnh ', ' Máy lạnh '],
  }, 'a'.repeat(32));
  draft.images.push('room-sale-images/actor/new.jpg');
  expect(quickRoomChanges(draft, perms)).toEqual({ patch: { images: draft.images }, errors: {} });
});

it('a description-only edit does not create a zero price from an unchanged empty legacy price', () => {
  const draft = newQuickRoomDraft({ ...values, rentPrice: null }, 'a'.repeat(32));
  draft.description = 'Ban công mới';
  expect(quickRoomChanges(draft, perms)).toEqual({ patch: { description: 'Ban công mới' }, errors: {} });
  draft.price = '0';
  expect(quickRoomChanges(draft, perms).patch.rent_price).toBe(0);
});

it('rejects a price beyond the database numeric limit without rounding it', () => {
  const draft = newQuickRoomDraft(values, 'a'.repeat(32)); draft.price = '10000000000000';
  expect(quickRoomChanges(draft, perms).errors.price).toBeTruthy();
  draft.price = '9999999999999';
  expect(quickRoomChanges(draft, perms).errors).toEqual({});
});

it.each(['blob:test', 'data:image/png,test', 'http://example.test/a.jpg', 'javascript:alert(1)', '//example.test/a', '../private.jpg', 'https://user:secret@example.test/a'])('rejects an unsafe image reference %s', image => {
  const draft = newQuickRoomDraft(values, 'a'.repeat(32)); draft.images.push(image);
  expect(quickRoomChanges(draft, perms).errors.images).toBeTruthy();
});

it('reads only well-shaped scoped drafts and preserves a pending request identity', () => {
  const draft = newQuickRoomDraft(values, 'a'.repeat(32));
  draft.price = '3500000'; draft.request = { id: 'request-one', fingerprint: 'same', patch: { rent_price: 3500000 }, unknown: true };
  sessionStorage.setItem('actor-org', JSON.stringify({ one: draft, broken: { revision: 'x' } }));
  expect(readQuickRoomDrafts('actor-org')).toEqual({ one: draft });
  expect(readQuickRoomDrafts('different-actor')).toEqual({});
  sessionStorage.setItem('actor-org', '{broken');
  expect(readQuickRoomDrafts('actor-org')).toEqual({});
});

it.each([
  ['4.250.000', 4_250_000], ['4,250,000', 4_250_000], ['4 250 000', 4_250_000], ['4250000', 4_250_000], [' 3.200.000 ', 3_200_000],
])('accepts the grouped price %j the app itself displays', (typed, saved) => {
  const draft = newQuickRoomDraft(values, 'a'.repeat(32)); draft.price = typed;
  expect(quickRoomChanges(draft, perms)).toEqual({ patch: { rent_price: saved }, errors: {} });
});

it('re-typing the current price with separators is not a write and not a draft', () => {
  const draft = newQuickRoomDraft(values, 'a'.repeat(32));
  for (const typed of ['3.000.000', '3 000 000', ' 3000000 ']) {
    draft.price = typed;
    expect(quickRoomChanges(draft, perms)).toEqual({ patch: {}, errors: {} });
    expect(quickRoomDraftDirty(draft)).toBe(false);
  }
  draft.price = '3.000.001';
  expect(quickRoomDraftDirty(draft)).toBe(true);
  expect(quickRoomChanges(draft, perms).patch).toEqual({ rent_price: 3_000_001 });
});

it.each([
  ['0', /Giá 0 đ/], ['499.999', /dưới 500.000/], ['100.000.001', /trên 100.000.000/],
])('warns without blocking on an unusual price %j', (typed, warning) => {
  expect(quickRoomPriceWarning(typed)).toMatch(warning);
  const draft = newQuickRoomDraft(values, 'a'.repeat(32)); draft.price = typed;
  expect(quickRoomChanges(draft, perms).errors).toEqual({});
});

it.each(['', 'abc', '4.25', '500.000', '4.250.000', '100.000.000'])('stays quiet for %j (invalid input has its own error)', typed => {
  expect(quickRoomPriceWarning(typed)).toBeNull();
});

it('matches every typed word in any order, ignoring accents and display separators', () => {
  const label = 'Tòa Ánh Dương 101 P-101';
  for (const query of ['', '  ', ' · ', 'Tòa Ánh Dương · 101', '101 anh duong', 'ANH-DUONG (101)', 'p 101', 'duong, toa']) {
    expect(roomSearchMatches(label, query)).toBe(true);
  }
  for (const query of ['anh duong 102', 'binh', 'p101x']) expect(roomSearchMatches(label, query)).toBe(false);
});

// Ô Khuyến mãi được gửi cho khách: thưởng sale / hoa hồng gõ nhầm vào đây phải được cảnh báo và tách được
// đúng mệnh đề sang ô Thưởng sale (06/12/2026).
it('flags promo text that mentions a sale bonus, with or without accents, any case or Unicode form', () => {
  for (const text of ['Thưởng sale 500k', 'thuong sale 1tr', 'THƯỞNG SALE 300k', 'Hoa hồng 1 tháng', 'hoa hong 50%', 'Thưởng  sale', 'Thưởng sale'.normalize('NFD')]) {
    expect(promoMentionsSaleBonus(text), text).toBe(true);
  }
  for (const text of ['Giảm 200k tháng đầu', 'Tặng wifi', 'Sale off 10%', '', null, undefined]) {
    expect(promoMentionsSaleBonus(text), String(text)).toBe(false);
  }
});

it('moves only the sale-bonus clauses out of the promo field', () => {
  expect(splitSaleBonusClauses('Giảm 200k tháng đầu, thưởng sale 500k')).toEqual({ promo: 'Giảm 200k tháng đầu', bonus: 'thưởng sale 500k' });
  expect(splitSaleBonusClauses('Thưởng sale 500k. Giảm 200k tháng đầu.')).toEqual({ promo: 'Giảm 200k tháng đầu.', bonus: 'Thưởng sale 500k' });
  expect(splitSaleBonusClauses('Hoa hồng 1,5tr\nTặng 1 tháng wifi')).toEqual({ promo: 'Tặng 1 tháng wifi', bonus: 'Hoa hồng 1,5tr' });
  expect(splitSaleBonusClauses('Giảm 500.000đ - hoa hồng 300k; tặng xe đạp; thưởng sale thêm 200k')).toEqual({
    promo: 'Giảm 500.000đ - tặng xe đạp', bonus: 'hoa hồng 300k; thưởng sale thêm 200k',
  });
  expect(splitSaleBonusClauses('Tặng wifi, thưởng sale 500k, giảm 100k')).toEqual({ promo: 'Tặng wifi, giảm 100k', bonus: 'thưởng sale 500k' });
  expect(splitSaleBonusClauses('Thưởng sale 500k')).toEqual({ promo: '', bonus: 'Thưởng sale 500k' });
  expect(splitSaleBonusClauses('Giảm 200k tháng đầu')).toBeNull();
});

it('appends the moved clause to the sale-bonus field without duplicating it', () => {
  expect(mergeSaleBonus('', 'thưởng sale 500k')).toBe('thưởng sale 500k');
  expect(mergeSaleBonus('Thưởng 1 tháng', 'thưởng sale 500k')).toBe('Thưởng 1 tháng\nthưởng sale 500k');
  expect(mergeSaleBonus('Đã có: thưởng sale 500k', 'thưởng sale 500k')).toBe('Đã có: thưởng sale 500k');
});
