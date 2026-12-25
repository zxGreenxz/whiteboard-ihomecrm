import { bankSender, fold, reconciliationFields, summarizeBankPayload } from '../_shared/bank-events-parse.ts';
import { JsonObject, sha256 } from '../_shared/bank-events.ts';

function payer(description: string | null) {
  const value = fold(description ?? '').toUpperCase().replace(/\s+/g, ' ').trim()
    .replace(/^(?:CK|CHUYEN TIEN|CHUYEN KHOAN|TU) /, '')
    .replace(/ (?:CK|CHUYEN TIEN|CHUYEN KHOAN|THANH TOAN|DONG TIEN PHONG)$/, '');
  return value.length <= 100 && /^[A-Z]{2,}( [A-Z]+){1,6}$/.test(value) &&
      !/\b(?:BANK|TRANSFER|KHACH HANG|GIAO DICH|NOI DUNG|CHUYEN|TIEN PHONG|OTP|PROMPT|IGNORE|SYSTEM)\b/.test(value)
    ? value
    : null;
}

function senderOf(event: JsonObject, channel: string) {
  if (channel === 'sms') return fold(String(event.sender)).trim();
  if (channel === 'app') return String(event.packageName).toLowerCase().trim();
  return /^(?:[^@<>]*<)?[^@<>\s]+@([a-z0-9.-]+)>?$/i.exec(String(event.from).trim())?.[1].toLowerCase() ?? '';
}

type Result = { reason: string } | { observation: JsonObject; balance: number | null };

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
  const text = [event.title ?? event.subject, event.body].filter(Boolean).join('\n').normalize('NFC');
  const { plain, blocked, accounts, bankAt, seconds, balance, credit } = reconciliationFields(text);
  if (
    blocked ||
    /\b(?:that bai|khong thanh cong|dang (?:xu ly|cho)|cho (?:duyet|xu ly|xac nhan)|da huy|pending|failed|rejected|reversed|cancelled|usd|eur|jpy|gbp|aud|sgd|cny|krw|thb|hkd|cad|chf)\b|[$€£¥]/
      .test(plain)
  ) {
    return { reason: 'excluded' };
  }
  const summary = summarizeBankPayload(event);
  if (!summary?.direction || !summary.amount || !Number.isSafeInteger(summary.amount)) {
    return { reason: 'unparsed' };
  }
  if (summary.direction === 'out') return { reason: 'out' };
  if (
    /\b(?:bao no|ghi no|tien ra|debit|so du giam)\b/.test(plain) ||
    credit !== summary.amount || new Set(accounts).size > 1 || (summary.transactedAt && !bankAt)
  ) return { reason: 'ambiguous' };
  const token = accounts[0] ?? '';
  const tail4 = /(\d{4})$/.exec(token)?.[1] ?? null;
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
      payerName: payer(summary.description),
      refType,
      refCode: ref?.[2].toUpperCase() ?? null,
    },
    balance,
  };
}
