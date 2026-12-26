import { expect, it } from 'vitest';
import { defaultRentDate, firstRentMonth, moveOutRent, renewalRentNote } from '../renewalRent';

const contract = { rent_price: 4700000, contract_extensions: [{
  id:'a', created_at:'2027-02-05T01:30:00Z', status:'COMPLETED', old_end_date:'2027-02-28', new_rent_price:4700000,
  old_rent_price:4500000, rent_effective_from:'2027-03-01', rent_effective_month:'2027-03',
}] };
it('áp từ ngày tiếp sau kỳ cũ và không gợi ý lùi về quá khứ', () => {
  expect(defaultRentDate('2027-02-28','2027-02-05')).toBe('2027-03-01');
  expect(defaultRentDate('2026-10-31','2027-02-05')).toBe('2027-02-05');
  expect(firstRentMonth('2027-03-06')).toBe('2027-03');
  expect(firstRentMonth('2027-03-07')).toBe('2027-04');
  expect(firstRentMonth('2027-12-15')).toBe('2028-01');
});
it('lần gia hạn sau áp sớm hơn thay lịch còn chờ cho cả ngày đi và ghi chú', () => {
  const first = { ...contract.contract_extensions[0], rent_effective_from:'2027-11-01', rent_effective_month:'2027-11' };
  const last = { ...first, id:'b', created_at:'2027-02-06T01:30:00Z', old_end_date:'2028-02-28',
    old_rent_price:4700000, new_rent_price:4600000, rent_effective_from:'2027-07-01', rent_effective_month:'2027-07' };
  const renewed = { rent_price:4600000, contract_extensions:[last, first] };
  expect(moveOutRent(renewed, '2027-06-30')).toBe(4500000);
  expect(moveOutRent(renewed, '2027-07-01')).toBe(4600000);
  expect(moveOutRent(renewed, '2027-10-31')).toBe(4600000);
  expect(renewalRentNote(renewed, '2027-06-01')).toBe('Giá 4.600.000đ tính từ hoá đơn tháng 7/2027. Trước đó 4.500.000đ.');
  expect(renewalRentNote(renewed, '2027-08-01')).toBeNull();
  expect(first.rent_effective_from).toBe('2027-11-01');
});

it('thanh lý xét đúng ngày, ghi chú chi tiết xét tháng và ẩn sau tháng có hiệu lực', () => {
  expect(moveOutRent(contract,'2027-02-20')).toBe(4500000);
  expect(moveOutRent(contract,'2027-03-01')).toBe(4700000);
  expect(renewalRentNote(contract,'2027-03-31')).toBe('Giá 4.700.000đ tính từ hoá đơn tháng 3/2027. Trước đó 4.500.000đ.');
  expect(renewalRentNote(contract,'2027-04-01')).toBeNull();
  expect(moveOutRent({rent_price:4600000},'2027-02-20')).toBe(4600000);
});
