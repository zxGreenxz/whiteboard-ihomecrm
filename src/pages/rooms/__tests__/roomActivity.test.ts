import { expect, it } from 'vitest';
import { activityLabel, manualStatusAllowed } from '@/lib/roomActivity';
import { mobileRoomState } from '../roomMobileStatus';

it('chỉ cho bật tắt phòng trống hoặc tạm ngưng đúng quyền', () => {
  expect(activityLabel('AVAILABLE', false, true)).toBeNull();
  expect(activityLabel('UNAVAILABLE', false, true)).toBeNull();
  expect(activityLabel('AVAILABLE', true, true)).toBe('Đang thuê');
  expect(activityLabel('AVAILABLE', false, false)).toBe('Chỉ xem');
  expect(activityLabel('RESERVED', false, true)).toBe('Đang giữ chỗ');
  expect(activityLabel('MAINTENANCE', false, true)).toBe('Bảo trì');
  expect(manualStatusAllowed('MAINTENANCE', 'AVAILABLE')).toBe(true);
  expect(manualStatusAllowed('OCCUPIED', 'UNAVAILABLE')).toBe(false);
  expect(manualStatusAllowed('AVAILABLE', 'RESERVED')).toBe(false);
});
it('di động không hiển thị trống khi tắt hoặc người xem không thấy hợp đồng', () => {
  expect(mobileRoomState('OCCUPIED')).toBe('OCCUPIED');
  expect(mobileRoomState('UNAVAILABLE')).toBe('UNAVAILABLE');
  expect(mobileRoomState('MAINTENANCE')).toBe('MAINTENANCE');
  expect(mobileRoomState('AVAILABLE','2099-01-01')).toBe('OCCUPIED');
});
