import { BankError, type Match } from './service';

// Màn hình chỉ diễn đạt các mã đã biết, không hiện văn bản trả về từ máy chủ.
export const messages: Readonly<Record<string, string>> = {
  searching: 'Đang tìm tiền vào…',
  suggested: 'Gợi ý khớp',
  review: 'Có nhiều khoản giống nhau. Cần kiểm tra lại.',
  review_held: 'Dữ kiện đã đổi. Cần kiểm tra lại khoản đã ghép.',
  used: 'Khoản này đã ghép với phiếu khác. Kiểm tra trước khi thu.',
  claimed: 'Đã chọn khoản này cho phiếu khác trong cùng lần thu.',
  linked: 'Đã ghép',
  not_seen: 'Chưa thấy tiền vào. Tin ngân hàng có thể tới muộn.',
  unavailable: 'Chưa kiểm tra được. Không có nghĩa là khách chưa chuyển.',
  not_applicable: '',
  no_voucher: 'Chưa có phiếu thu.',
  room_unknown: 'Chưa xác định phòng.',
  may_settle_in_batch: 'Tiền quẹt máy có thể về gộp.',
  'bank:exact_unique': 'Đúng sổ, đúng tiền và chỉ có một cặp phù hợp.',
  'bank:amount_difference': 'Số tiền khác nhau.',
  'bank:payer': 'Chưa rõ người chuyển.',
  'receipt:image': 'Thiếu ảnh chứng từ.',
  'bank:conflict': 'Thông tin ngân hàng chưa nhất quán.',
  'crm:method_unspecified': 'Phiếu không ghi hình thức thu.',
  'crm:review_required': 'Cần kiểm tra thêm.',
  'crm:ambiguous': 'Có nhiều khoản giống nhau.',
  'crm:invalid_receipt': 'Cần kiểm tra lại phiếu.',
  no_mapping: 'Chưa gắn sổ nhận.',
  gap: 'Nguồn thiếu tin.',
  channel_off: 'Kênh nhận tin đang tắt hoặc thiếu quyền.',
  heartbeat_lost: 'Nguồn đã ngừng báo về.',
  schedule_lost: 'Lịch kiểm tra bị gián đoạn.',
  ambiguous_account: 'Trùng đuôi tài khoản. Kiểm tra lại nguồn.',
  no_tail: 'Tin thiếu đuôi tài khoản.',
  unmapped: 'Chưa gắn sổ',
  mapped: 'Đã gắn sổ',
  revoked: 'Đã ngừng gắn',
  closed: 'Đã đóng kỳ',
  disabled: 'Công ty chưa bật dò tiền vào.',
  mapping_changed: 'Sổ nhận đã thay đổi.',
  source_changed: 'Thiết bị đã thay đổi.',
  timeout: 'Quá thời gian chờ.',
  network: 'Kiểm tra kết nối rồi thử lại.',
  invalid: 'Chưa đọc được kết quả.',
  '42501': 'Không đủ quyền.',
  '22023': 'Kiểm tra lại thông tin đã chọn.',
  PT409: 'Dữ liệu vừa thay đổi, hãy xem lại',
  check: 'Cần kiểm tra',
  unseen: 'Chưa thấy tiền vào',
  unknown: 'Chưa kiểm tra được',
  'crm:confirmed_payer': 'Người này từng chuyển tiền cho phòng này.',
  'crm:name_and_due': 'Tên khách và số còn phải thu đều khớp.',
  'crm:room_and_due': 'Mã phòng và số còn phải thu đều khớp.',
  'crm:due_only': 'Chỉ trùng số còn phải thu. Hãy kiểm tra trước khi thu.',
  'crm:many_same_due': 'Có nhiều phòng cùng số còn phải thu.',
  verified_independently: 'Đã kiểm tra riêng với người chuyển',
  bank_reference: 'Đã đối chiếu mã giao dịch',
  receipt_checked: 'Đã kiểm tra ảnh bill',
  wrong_pair: 'Ghép nhầm phiếu',
  wrong_payer: 'Nhầm người chuyển',
  receipt_changed: 'Chứng từ đã thay đổi',
  duplicate: 'Tin báo trùng',
  privacy: 'Yêu cầu bảo mật thông tin',
  correction: 'Điều chỉnh lịch sử',
  PT429: 'Đã hết lượt dò trong giờ này.',
  saved: 'Đã lưu phiếu, chưa ghép',
};
export function errorMessage(error: unknown) {
  return (error instanceof BankError && messages[error.code]) || messages.network;
}
export const vnTime = (value: string) => new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).format(new Date(value));
export function vnDay(value: string) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(value));
}
export function paymentText(c: Match['candidates'][number], day?: string) {
  const when = vnDay(c.at);
  const date = when === day ? '' : ' ngày ' + when.slice(8) + '/' + when.slice(5, 7);
  return BigInt(c.amount).toLocaleString('vi-VN') + (c.basis === 'occurred' ? ' đ · nhận tin lúc ' : ' đ lúc ') + vnTime(c.at) + date + (c.payerName ? ' · ' + c.payerName : '');
}
export function matchText(m: Match, draft = false, day?: string) {
  if (draft && m.state === 'linked') return messages.used;
  if (m.state === 'suggested') {
    const [c] = m.candidates;
    return c ? 'Đã thấy tiền vào ' + paymentText(c, day) + '.' : messages.unavailable;
  }
  if (m.state === 'unavailable' || m.state === 'not_seen') {
    const reason = m.reasons.includes('may_settle_in_batch') ? 'may_settle_in_batch'
      : m.coverage?.mapped === false ? 'no_mapping' : m.coverage?.missing.length ? 'gap' : '';
    return [messages[m.state], messages[reason]].filter(Boolean).join(' ');
  }
  return messages[m.state];
}

export function stateLabel(state: Match['state']) {
  if (['review', 'review_held', 'used'].includes(state)) return messages.check;
  if (state === 'not_seen') return messages.unseen;
  if (state === 'unavailable') return messages.unknown;
  return messages[state];
}
export const moneyText = (amount: string) => BigInt(amount).toLocaleString('vi-VN') + ' đ';
export const dateText = (day: string) => day.split('-').reverse().join('/');

export function methodText(method?: string | null) {
  return method === 'TT' ? 'Thanh toán' : method === 'TK' ? 'Chuyển khoản' : '';
}
