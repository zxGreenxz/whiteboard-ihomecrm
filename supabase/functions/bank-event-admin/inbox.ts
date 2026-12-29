import { summarizeBankPayload } from '../_shared/bank-events-parse.ts';

// getPlainBody đánh dấu chữ đậm bằng hai dấu * bao quanh giá trị. Chỉ chuẩn hóa
// mẫu email này khi xem hộp tin. Dấu * ở kênh khác có thể đang che số tài khoản.
const sender = /^(?:[^@<>]*<mailalert@acb\.com\.vn>|mailalert@acb\.com\.vn)$/i;
const balance = /^Số dư mới của tài khoản trên là:\s*\*([+-]?[\d,]+(?:\.00)?\s+VND)\*/im;
const change = /^Giao dịch mới nhất:\s*Ghi (có|nợ)\s*\*([+-])((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.00)?)\s+VND\*\.?\s*$/gim;
const memo = /^Nội dung giao dịch:\s*\*([^*]{1,1200})\*\.?[ \t]*$/im;

export function summarizeInbox(payload: Record<string, unknown>) {
  if (payload.event !== 'email.received' || typeof payload.body !== 'string'
    || !sender.test(String(payload.from).trim())
    || !/^ACB-Dich vu bao so du tu dong$/i.test(String(payload.subject).trim())) {
    return summarizeBankPayload(payload);
  }

  const body = payload.body.normalize('NFC');
  if (!balance.test(body) && !/^Giao dịch mới nhất:\s*Ghi (?:có|nợ)\s*\*/im.test(body)) {
    return summarizeBankPayload(payload);
  }
  // Không suy khoản giao dịch từ số dư, mã GD trong lời nhắn hay bản dịch lặp lại.
  const changes = [...body.matchAll(change)];
  if (changes.length !== 1) return null;
  const [, label, sign, digits] = changes[0];
  if ((label.toLowerCase() === 'có') !== (sign === '+')) return null;

  // ACB nối thông tin hai tài khoản sau CT TU. Nếu lời nhắn bị thiếu hoặc
  // không tách được, không dùng mô tả suy đoán từ các dòng khác trong thư.
  const message = memo.exec(body)?.[1].replace(/\s+/g, ' ').split(/\bCT TU\b/i, 1)[0].trim() ?? '';
  const normalized = body
    .replace(/(thông báo tài khoản)\s+\*(\d{6,32})\*/i, '$1 $2')
    .replace(/(OTP|PIN|mã xác nhận|mã xác thực|verification code)(\s*[:=-]?\s*)\*(\d{4,8})\*/gi, '$1$2$3')
    .replace(balance, 'Số dư: $1')
    .replace(change, 'Ghi $1 $2$3 VND')
    .replace(memo, () => 'Nội dung giao dịch: ' + message);
  const summary = summarizeBankPayload({ ...payload, body: normalized });
  if (summary?.amount !== Number(digits.replaceAll(',', '')) || summary.direction !== (sign === '+' ? 'in' : 'out')) return null;
  const description = summary.description && message.includes(summary.description) ? summary.description : null;
  return { ...summary, description };
}
