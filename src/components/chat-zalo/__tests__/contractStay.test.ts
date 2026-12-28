import { expect, it } from 'vitest';
import { contractStay } from '../contractStay';

const TODAY = '2026-12-28';
const contract = { id: 'hop-dong', status: 'ACTIVE', start_date: '2026-07-01', end_date: '2027-06-30' };

it('đang ở: đếm ngày còn lại và phần thời hạn đã qua theo hôm nay', () => {
  expect(contractStay(contract, TODAY)).toEqual({ label: 'Đang ở', live: true, late: false, middle: 'Còn 184 ngày', percent: 49 });
  expect(contractStay({ ...contract, status: 'EXTENDED' }, TODAY).label).toBe('Đang ở');
});

it('chưa tới ngày nhận phòng: ghi ngày nhận, thanh tiến độ còn trống', () => {
  expect(contractStay({ ...contract, start_date: '2027-01-05' }, TODAY))
    .toEqual({ label: 'Sắp vào ở', live: true, middle: '8 ngày nữa', moveIn: '05/01/2027', percent: 0 });
  expect(contractStay({ ...contract, start_date: TODAY }, TODAY).label).toBe('Đang ở');
});

it('hết hạn hôm nay khác với quá hạn mà chưa thanh lý', () => {
  expect(contractStay({ ...contract, end_date: TODAY }, TODAY)).toMatchObject({ middle: 'Hết hạn hôm nay', late: false, percent: 100 });
  expect(contractStay({ ...contract, end_date: '2026-12-20' }, TODAY)).toMatchObject({ middle: 'Quá hạn 8 ngày', late: true, live: true, percent: 100 });
});

it.each([['TERMINATED', 'Đã thanh lý', 100], ['TRANSFERRED', 'Đã nhượng', 100], ['EXPIRED', 'Đã hết hạn', 100], ['DRAFT', 'Bản nháp', 0]])(
  'hợp đồng %s không còn đếm ngày', (status, label, percent) => {
    expect(contractStay({ ...contract, status }, TODAY)).toEqual({ label, live: false, percent });
  });

it('thiếu ngày hoặc gặp trạng thái lạ thì không bịa số ngày', () => {
  expect(contractStay({ ...contract, end_date: null }, TODAY)).toEqual({ label: 'Đang ở', live: true, percent: 0 });
  expect(contractStay({ ...contract, status: 'NEW_ONE' }, TODAY).label).toBe('Chưa rõ trạng thái');
  expect(contractStay({ id: 'hop-dong' }, TODAY).label).toBe('Chưa rõ trạng thái');
});
