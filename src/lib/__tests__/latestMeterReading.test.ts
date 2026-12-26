import { expect, it } from 'vitest';
import { pickLatestReading } from '../latestMeterReading';

const reading = (id: string, reading_date: string, created_at: string) => ({ id, reading_date, created_at });

it('giữ bản chốt mới nhất khi phòng không đổi khách, bỏ lần nhập bù tháng cũ', () => {
  const older = reading('a', '2026-11-30', '2026-10-31T02:00:00Z');
  const latest = reading('b', '2026-12-31', '2026-11-30T02:00:00Z');
  const backfill = reading('c', '2026-08-31', '2026-12-05T02:00:00Z');
  expect(pickLatestReading([older, backfill, latest])).toBe(latest);
  expect(pickLatestReading([])).toBeUndefined();
});

it('hai lần chốt cùng ngày Việt Nam: lấy lần tạo sau dù có ngày chỉ số thấp hơn', () => {
  const monthly = reading('a', '2026-12-31', '2026-11-30T02:00:00Z');
  const returned = reading('b', '2026-11-30', '2026-11-30T10:00:00Z');
  expect(pickLatestReading([monthly, returned])).toBe(returned);
});

it('0:30 sáng theo giờ Việt Nam đã là ngày sau so với UTC', () => {
  const older = reading('z', '2026-11-30', '2026-11-29T17:31:00Z');
  const latest = reading('a', '2026-12-31', '2026-11-30T17:30:00Z');
  expect(pickLatestReading([latest, older])).toBe(latest);
  expect(pickLatestReading([latest, reading('z', '2026-11-30', '2026-11-30T18:00:00Z')])).toBe(latest);
});

it('xét chính xác phần nhỏ hơn mili giây rồi dùng id để phá hoà', () => {
  const older = reading('z', '2026-11-30', '2026-11-30T10:00:00.123450Z');
  const latest = reading('b', '2026-11-30', '2026-11-30T10:00:00.123451Z');
  const sameTime = reading('a', '2026-12-31', '2026-11-30T17:00:00.123451+07:00');
  expect(pickLatestReading([older, latest, sameTime])).toBe(latest);
});
