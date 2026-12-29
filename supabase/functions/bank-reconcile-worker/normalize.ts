import { bankMessage, bankSender, fold, reconciliationFields, summarizeBankPayload } from '../_shared/bank-events-parse.ts';
import { summarizeInbox } from '../bank-event-admin/inbox.ts';
import { JsonObject, sha256 } from '../_shared/bank-events.ts';

// Cùng quy tắc với bank_rec_payer_v1. Không lấy tên bên phải động từ (có thể là người nhận).
const family =
  /^(?:NGUYEN|TRAN|LE|PHAM|HOANG|HUYNH|PHAN|VU|VO|DANG|BUI|DO|HO|NGO|DUONG|LY|DINH|TRINH|MAI|TRUONG|CAO|LAM|LUU|LUONG|DOAN|DIEP|HA|TANG|THAI|TONG|PHUNG|CHAU|TA|LA|QUACH|TO|DAO|BACH|KIEU|TON|DONG|TRIEU|KHONG|VUONG|THACH|DAM|LAC|GIANG|KHUAT|HUA|LI|CHU|VAN|THIEU) /;
const given =
  /^(?:MINH|BAO|ANH|THU|THUY|NGOC|KIM|GIA|THANH|QUOC|TUAN|NHU|HAI|HONG|NHAT|KHANH|DUC|QUANG|PHUONG|TRUC|THIEN|MY|YEN|XUAN) (?:AN|ANH|BAO|BINH|CHAU|CHI|DUNG|DUC|HA|HAI|HAN|HANG|HANH|HIEU|HOA|HOANG|HUY|HUONG|HUNG|KHANG|KHOA|LAN|LINH|LONG|MAI|MINH|NAM|NGA|NGOC|NHI|NHUNG|PHONG|PHUC|PHUONG|QUAN|QUYNH|SON|TAM|THAO|THU|THUY|TIEN|TRANG|TRINH|TU|TUAN|VY|Y)$/;
export function payer(description: string | null) {
  const text = fold(description ?? '').toUpperCase().replace(/\s+/g, ' ').trim();
  if (
    /\b(?:IGNORE|PROMPT|SYSTEM|INSTRUCTIONS?|ASSISTANT|SELECT|DELETE|DROP|UPDATE|INSERT|OTP|BO QUA|LENH AI)\b/
      .test(text)
  ) return null;
  // TRA, DONG cũng là thành phần tên. Chỉ cắt khi có bổ ngữ thanh toán.
  const name = text.replace(/^(?:(?:(?:MBVCB|IBFT|FT|CT DEN)[ .:_/-]*\d+|\d+IBT[A-Z0-9]+|\d+)[ .:_/-]+)+/, '')
    .replace(/[ :-]+(?:P\d{2,3}|(?:DA )?(?:CK|CHUYEN|THANH TOAN|NOP PHI|(?:TRA|NOP|DONG|GUI|TT)[ :-]+(?:TIEN|PHONG|COC|THANG|HOA DON|DIEN|NUOC|SO|P?\d+)))\b.*$/, '');
  if (
    /^(?:DONG (?:TIEN|PHONG|COC|THANG|HOA DON|DIEN|NUOC|SO)|TRA|NOP|GUI|CHUYEN|CK|TT|THANH TOAN)\b/.test(name) ||
    name.length > 100 ||
    / (?:THI|VAN)$/.test(name) || !/^[A-Z]{2,}( [A-Z]+){1,6}$/.test(name) ||
    /\b(?:CUA HANG|SHOP|STORE|BANK|NGAN HANG|VIETCOMBANK|VCB|CONG TY|CTY|TNHH|DOANH NGHIEP|CO PHAN|DICH VU|NHA HANG|KHACH SAN|SIEU THI|QUAN AN|NGUOI THU|CHU NHA|KHACH HANG|NGUOI NHAN|THU HUONG|CHUYEN|GIAO DICH|NOI DUNG|THANG|CHO|TIEN THUE|DIEN NUOC|NAPAS|TRANSFER)\b/
      .test(name)
  ) return null;
  return family.test(name) || given.test(name) ? name : null;
}

export function roomCode(description: string | null) {
  const text = fold(description ?? '').toUpperCase()
    .replace(/\b(?:MBVCB|IBFT|FT|TRACE|MA GD|REF)[ .:_/-]*\d+\b/g, ' ');
  const codes = new Set<string>();
  for (
    const m of text.matchAll(
      /(?<![A-Z0-9/-])(?:(?:PHONG|P)\s*[:.]?\s*(\d{2,3})|([A-Z]-?\d{2,3})|(\d{3}))(?![A-Z0-9/-]|[.,]\d)/g,
    )
  ) {
    if (
      m[3] &&
      (/\d[.,]$/.test(text.slice(0, m.index)) || /^\s*(?:D|VND|K)\b/.test(text.slice(m.index + m[0].length)))
    ) continue;
    codes.add(m[1] ?? m[2] ?? m[3]);
  }
  return codes.size === 1 ? [...codes][0] : null;
}

function senderOf(event: JsonObject, channel: string) {
  if (channel === 'sms') return fold(String(event.sender)).trim();
  if (channel === 'app') return String(event.packageName).toLowerCase().trim();
  return /^(?:[^@<>]*<)?[^@<>\s]+@([a-z0-9.-]+)>?$/i.exec(String(event.from).trim())?.[1].toLowerCase() ?? '';
}

type Result = { reason: string; senderRule?: string } | { observation: JsonObject; balance: number | null };

// Gmail bọc chữ đậm bằng dấu *. ACB gửi phần tiếng Anh lặp lại cùng một
// giao dịch và ghi "Miễn phí" riêng ở dòng tổng đài. Chỉ nhận đúng mẫu này.
// Ngày "tính đến" của số dư và giờ trong lời nhắn không phải giờ ngân hàng.
async function acbEmail(event: JsonObject, senderRule: string): Promise<Result> {
  const skip = { reason: 'excluded' };
  // Cả hai bộ đọc chung chỉ kiểm tra 3.000 ký tự đầu. Không xử lý thư
  // dài hơn vì phần sau có thể chứa cảnh báo hủy hoặc giao dịch thứ hai.
  if (typeof event.body !== 'string' || typeof event.subject !== 'string' ||
      event.body.length + event.subject.length + 1 > 3000) return skip;
  const summary = summarizeInbox(event);
  if (!summary || summary.bank !== 'ACB' ||
      !/^(?:[^@<>]*<mailalert@acb\.com\.vn>|mailalert@acb\.com\.vn)$/i.test(String(event.from).trim())) return skip;
  const body = event.body.normalize('NFC').replaceAll('\r\n', '\n');
  // Đọc hai bản bằng nhãn độc lập. Không lấy số tài khoản trong lời nhắn,
  // số dư làm số tiền hay phần dịch làm giao dịch thứ hai.
  const account = /^ACB trân trọng thông báo tài khoản\s+\*(\d{6,32})\*\s+của Quý khách đã thay đổi số\s+dư như sau:[ \t]*$/gim;
  const english = /^ACB respectfully updates your\s+\*(\d{6,32})\*\s+account balance, as follows:[ \t]*$/gim;
  const change = /^Giao dịch mới nhất:\s*Ghi (có|nợ)\s*\*([+-])((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.00)?)\s+VND\*\.?[ \t]*$/gim;
  const repeat = /^Latest transaction:\s*(Credit|Debit)\s*\*([+-])((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.00)?)\s+VND\*\.?[ \t]*$/gim;
  const balance = /^Số dư mới của tài khoản trên là:\s*\*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.00)?)\s+VND\*\s+tính đến\s+\*(\d{2}\/\d{2}\/\d{4})\*\.?[ \t]*$/gim;
  const translated = /^Updated account balance:\s*\*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.00)?)\s+VND\*\s+up to\s+\*(\d{2}\/\d{2}\/\d{4})\*\.?[ \t]*$/gim;
  function one(pattern: RegExp) {
    const matches = [...body.matchAll(pattern)];
    return matches.length === 1 ? matches[0] : null;
  }
  const a = one(account), b = one(english), c = one(change), d = one(repeat), v = one(balance), w = one(translated);
  if (!a || !b || a[1] !== b[1] || !c || !d || c[2] !== d[2] || c[3] !== d[3] ||
      !v || !w || v[1] !== w[1] || v[2] !== w[2] || !(a.index < v.index && v.index < c.index &&
        c.index < b.index && b.index < w.index && w.index < d.index) ||
      (c[1].toLowerCase() === 'có') !== (c[2] === '+') || (d[1].toLowerCase() === 'credit') !== (d[2] === '+') ||
      Number(c[3].replaceAll(',', '')) !== summary.amount || Number(v[1].replaceAll(',', '')) !== summary.balance ||
      !Number.isSafeInteger(summary.amount) || !summary.amount || !Number.isSafeInteger(summary.balance) ||
      !summary.account?.endsWith(a[1].slice(-4))) return skip;
  const rest = body.replace(account, '').replace(english, '').replace(change, '').replace(repeat, '')
    .replace(balance, '').replace(translated, '')
    .replace(/^[ \t]*\d{4,12} \(Miễn phí - Dành cho KH ưu tiên\)[ \t]*$/gim, '');
  const fields = reconciliationFields(rest);
  if (fields.blocked || fields.multipleTransfers || fields.credit ||
      /(?:\b(?:ghi co|ghi no|debit|credit|tien vao|tien ra)\s*[:=]?\s*\*?[+-]?\s*\d|[+-]\s*\d[\d.,]*\s*vnd\b)/.test(fields.plain) ||
      /\b(?:giao dich moi nhat|latest transaction|updated account balance|so du moi cua tai khoan|acb respectfully updates|acb tran trong thong bao tai khoan|that bai|khong thanh cong|dang (?:xu ly|cho)|cho (?:duyet|xu ly|xac nhan)|da huy|pending|failed|rejected|reversed|cancelled|usd|eur|jpy|gbp|aud|sgd|cny|krw|thb|hkd|cad|chf)\b|[$€£¥]/.test(fields.plain)) return skip;
  if (summary.direction === 'out') return { reason: 'out' };
  if (summary.direction !== 'in' || c[2] !== '+') return skip;
  return {
    observation: {
      channel: 'email', senderRule, bankCode: 'ACB', tail4: a[1].slice(-4),
      accountTag: await sha256('ACB:' + a[1]), direction: 'in', amount: String(summary.amount),
      bankAt: null, precision: 'device', payerName: payer(summary.description),
      roomCode: roomCode(summary.description), balanceLabel: 'so_du_moi', refType: null, refCode: null,
    },
    balance: summary.balance,
  };
}

export async function normalize(event: JsonObject): Promise<Result> {
  const channel = event.event === 'sms.received'
    ? 'sms'
    : event.event === 'notification.received'
    ? 'app'
    : event.event === 'email.received'
    ? 'email'
    : null;
  if (!channel) return { reason: 'test' };
  const senderRule = senderOf(event, channel);
  const bankCode = bankSender(channel, senderRule);
  if (!bankCode || !/^[a-z0-9._ -]{1,128}$/.test(senderRule)) return { reason: 'sender' };
  if (channel === 'email' && bankCode === 'ACB' && /^ACB-Dich vu bao so du tu dong$/i.test(String(event.subject).trim())) {
    return acbEmail(event, senderRule);
  }
  const message = bankMessage(event);
  if (message === null) return { reason: 'excluded' };
  const text = [event.title ?? event.subject, message.body].filter(Boolean).join('\n').normalize('NFC');
  const { plain, blocked, accounts, bankAt, seconds, balance, balanceLabel, hasMoney, multipleTransfers, credit } =
    reconciliationFields(text);
  if (
    blocked ||
    /\b(?:that bai|khong thanh cong|dang (?:xu ly|cho)|cho (?:duyet|xu ly|xac nhan)|da huy|pending|failed|rejected|reversed|cancelled|usd|eur|jpy|gbp|aud|sgd|cny|krw|thb|hkd|cad|chf)\b|[$€£¥]/
      .test(plain)
  ) {
    return { reason: 'excluded' };
  }
  if (!hasMoney) return { reason: 'no_amount' };
  const summary = summarizeBankPayload(event);
  if (!summary?.direction || !summary.amount || !Number.isSafeInteger(summary.amount)) {
    return { reason: 'unparsed', senderRule };
  }
  if (multipleTransfers) return { reason: 'ambiguous', senderRule };
  if (summary.direction === 'out') return { reason: 'out' };
  if (
    /\b(?:bao no|ghi no|tien ra|debit|so du giam)\b/.test(plain) ||
    credit !== summary.amount || new Set(accounts).size > 1 || (summary.transactedAt && !bankAt)
  ) return { reason: 'ambiguous', senderRule };
  const token = accounts[0] ?? '';
  const tail4 = /(\d{3,4})$/.exec(token)?.[1] ?? null;
  // Bỏ tài khoản có thể thuộc bên chuyển trong phần nội dung.
  const accountTag = /^\d{6,32}$/.test(token) ? await sha256(bankCode + ':' + token) : null;
  const refs = [
    ...plain.matchAll(
      /\b(ma (?:gd|giao dich)|(?:so|ma) tham chieu|trace)\s*[:#]\s*([a-z0-9][a-z0-9._/-]{4,62}[a-z0-9])(?=\s|[.,;|]|$)/g,
    ),
  ];
  const ref = refs.length === 1 && /\d/.test(refs[0][2]) ? refs[0] : null;
  const refType = ref
    ? (ref[1].startsWith('ma g') ? 'transaction' : ref[1] === 'trace' ? 'trace' : 'reference')
    : null;
  // Khi chuyển hộ, tên chủ tài khoản có thể trỏ tới một hợp đồng khác.
  const sender = message.transferFrom;
  // Cho phép cụm chỉ khoản thu xen giữa động từ và "hộ", ví dụ "nộp tiền phòng hộ".
  const onBehalf = sender &&
    /\b(?:chuyen(?: khoan)?|ck|tra|nop|gui|dong|thanh toan|tt)(?: (?:tien|thue|phong|tro|nha|coc|dien|nuoc|phi|dich vu|hoa don)){0,5} (?:ho|thay|gium|dum|giup)\b/
      .test(fold(summary.description ?? '').replace(/[^a-z0-9]+/g, ' '));
  // Chỉ bổ sung tên nguyên vẹn đã qua kiểm tra, không suy ra từ một phần tên trên tài khoản.
  const payerName = onBehalf ? null : payer(summary.description) ?? (sender && payer(sender) === sender ? sender : null);
  return {
    observation: {
      channel,
      senderRule,
      bankCode,
      tail4,
      accountTag,
      direction: 'in',
      amount: String(summary.amount),
      bankAt,
      precision: bankAt ? (seconds ? 'second' : 'minute') : 'device',
      payerName,
      roomCode: roomCode(summary.description),
      balanceLabel,
      refType,
      refCode: ref?.[2].toUpperCase() ?? null,
    },
    balance,
  };
}
