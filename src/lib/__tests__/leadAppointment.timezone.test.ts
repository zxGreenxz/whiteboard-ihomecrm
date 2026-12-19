import { expect, it } from 'vitest';
import { appointmentInput, appointmentInstant, appointmentLabel } from '../leadAppointment';
import { moveOutNoticeErrorMessage } from '../contractMoveOutNotice';

it('giờ Việt Nam nhất quán trên máy ở múi giờ khác', () => {
  expect(appointmentInstant('2027-01-12T09:30')).toBe('2027-01-12T02:30:00.000Z');
  expect(appointmentInput('2027-01-11T17:05:00Z')).toBe('2027-01-12T00:05');
  expect(appointmentLabel('2027-01-12T06:45:00Z')).toBe('12/01/2027 13:45');
  expect(appointmentInstant('')).toBeNull();
  expect(() => appointmentInstant('2027-02-29T10:00')).toThrow();
});
it('phân biệt xung đột cọc và phiên bản cũ', () => {
  expect(moveOutNoticeErrorMessage({code:'PT409',message:'[NOTICE_PAID_HOLD]'})).toContain('phiếu cọc');
  expect(moveOutNoticeErrorMessage({code:'PT409',message:'Notice snapshot changed'})).toContain('tải lại');
});
