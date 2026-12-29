import type { OcrLine } from '@/lib/ocr/parser';

// Chỉ dùng biên lai có ngày GIỜ giao dịch. Một đồng hồ riêng lẻ ở thanh trạng thái,
// giờ tạo phiếu hay giờ thiết bị nhận tin đều không đủ chứng cứ.
export type BillStamp = {
  status: 'success';
  amount: string;
  at: string;
  account: string;
  payer: string;
};
export type BillReading = BillStamp | { status: 'unclear' | 'different' };

async function digest(data: ArrayBuffer | string) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const result = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(result), n => n.toString(16).padStart(2, '0')).join('');
}

export async function billEvidence(result: BillStamp, source: Blob) {
  // Không đưa ảnh, tên, số tài khoản đầy đủ hay văn bản OCR vào RPC/cache.
  const [accountTag, payerTag, photo] = await Promise.all([
    digest('MB:' + result.account), digest(result.payer), source.arrayBuffer().then(digest),
  ]);
  return { amount: result.amount, at: result.at, status: result.status, bank: 'MB',
    tail: result.account.slice(-4), accountTag, payerTag, photo };
}

const unclear = { status: 'unclear' } as const;
const different = { status: 'different' } as const;
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase()
  .replace(/Đ/g, 'D').replace(/[−–—‑‒]/g, '-').replace(/\s+/g, ' ').trim();

const datePattern = /\b(\d{1,2})[/.-](\d{1,2})[/.-](20\d\d)\b/g;
const timePattern = /\b([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?\b/g;
const completed = /^(?:(?:GIAO DICH|THANH TOAN|CHUYEN(?: TIEN| KHOAN)?) (?:DA )?)?THANH CONG[!.]?$/;
// Với giao dịch chuyển hộ, tên chủ tài khoản không chỉ ra người nộp cho phòng.
const onBehalf = /\b(?:CHUYEN(?: KHOAN)?|CK|TRA|NOP|GUI|DONG|THANH TOAN|TT)(?: (?:TIEN|THUE|PHONG|TRO|NHA|COC|DIEN|NUOC|PHI|DICH VU|HOA DON)){0,5} (?:HO|THAY|GIUM|DUM|GIUP|CHO)\b/;
const adverse = /\b(?:THAT BAI|KHONG THANH CONG|CHUA|DANG (?:XU LY|CHO|THUC HIEN|DUYET|CHUYEN TIEN)|CHO (?:XU LY|XAC NHAN|DUYET|THANH TOAN)|TU CHOI|DA HUY|HUY GIAO DICH|HOAN TIEN|HOAN TRA|PHONG TOA|HEN GIO|THEO LICH|DINH KY|TAO LENH|PENDING|FAILED|CANCELLED|UNSUCCESSFUL|OTP)\b/;
const vnd = /^(?:SO TIEN(?: (?:GIAO DICH|CHUYEN))?\s*:?\s*)?(\d{1,3}(?:([., ])\d{3})(?:\2\d{3})*|[1-9]\d{2,17})\s*(?:VND|D|₫)$/;
const confident = (l: OcrLine, min = 0.91) => !l.truncated && !l.reverse && l.confidence >= min;
const pad = (v: string) => v.padStart(2, '0');

export type BillClock = { day: string; time: string };

function stamp(line: string): BillClock | undefined {
  const dates = [...line.matchAll(datePattern)], times = [...line.matchAll(timePattern)];
  if (dates.length !== 1 || times.length !== 1) return;
  const [date] = dates, [time] = times;
  const rest = line.replace(datePattern, '').replace(timePattern, '').replace(/[\s,|:()-]/g, '');
  if (rest && !/^(?:THOIGIAN(?:GIAODICH|CHUYENTIEN)?|NGAYGIAODICH|LUC)$/.test(rest)) return;
  const day = date[3] + '-' + pad(date[2]) + '-' + pad(date[1]);
  const parsed = new Date(day);
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== day) return;
  return { day, time: pad(time[1]) + ':' + time[2] + (time[3] ? ':' + time[3] : '') };
}

// Chỉ dành cho giờ gợi ý trên phiếu. Bản xác nhận vẫn đọc nguyên văn
// bằng stamp() và không chấp nhận sửa ký tự hay bỏ mã tham chiếu.
function suggestedClock(text: string) {
  const line = text.replace(/\s*[-|•·]\s*(?:MA GIAO DICH:\s*#?\d{6,30}|FT[A-Z0-9]{6,30}|(?=[A-Z0-9]*\d)[A-Z0-9]{6,32})$/, '');
  const weekday = /\b(?:CHU NHAT|THU (?:HAI|BA|TU|NAM|SAU|BAY))\b/.exec(line)?.[0];
  const result = stamp(weekday ? line.replace(weekday, ' ') : line);
  if (!weekday || !result) return result;
  const names = ['CHU NHAT', 'THU HAI', 'THU BA', 'THU TU', 'THU NAM', 'THU SAU', 'THU BAY'];
  if (names[new Date(result.day + 'T00:00:00Z').getUTCDay()] === weekday) return result;
}

function hasReceiptAmount(body: OcrLine[], at: number, amount?: string) {
  if (!amount || !body.some(l => /\b(?:GIAO DICH|CHUYEN TIEN|CHUYEN KHOAN|NOI DUNG)\b/.test(l.text))) return false;
  if (body.some((l, i) => i !== at && ([...l.text.matchAll(datePattern)].length ||
    (i > at && [...l.text.matchAll(timePattern)].length) ||
    /\b(?:TU NGAY|DEN NGAY|NGAY TAO|THOI GIAN TAO|HET HAN|NGAY IN)\b/.test(l.text)))) return false;
  // Chỉ dùng để gợi ý khi mẫu bill không có tiêu đề quen thuộc. Không dùng
  // một dãy số trần (có thể là số tài khoản) làm căn cứ nhận diện số tiền.
  return body.some((l, i) => {
    if (Math.abs(i - at) > 5 || !confident(l, 0.97)) return false;
    const printed = vnd.exec(l.text)?.[1] ?? /^\d{1,3}(?:[., ]\d{3})+$/.exec(l.text)?.[0];
    return printed?.replace(/[., ]/g, '') === amount;
  });
}

// Gợi ý chỉ để người dùng so bằng mắt khi chưa đủ chứng cứ ghép. Chi tiết
// ngân hàng có thể chứa ngày lọc và một dòng "Thời gian" riêng. Không dùng
// giờ đứng một mình và không đưa gợi ý này vào yêu cầu xác nhận.
export function readBillClock(raw: OcrLine[], amount?: string): BillClock | undefined {
  const rows = raw.map(l => ({ ...l, text: fold(l.text) })).filter(l => l.text);
  const headers = rows.filter(l => completed.test(l.text));
  if (headers.length > 1 || adverse.test(rows.map(l => l.text).join(' '))) return;
  const start = headers.length ? rows.indexOf(headers[0]) + 1 : 0;
  const body = rows.slice(start).map(l => ({
    ...l,
    text: l.text
      .replace(/^(\d{1,2}) TH(?:G|ANG)?\s*(\d{1,2}),? (20\d\d) LUC (\d{1,2}:\d\d(?::\d\d)?)$/, '$1/$2/$3 $4')
      .replace(/\b(\d{1,2}[./-]\d{1,2}[./-]20\d\d)(?=(?:[01]\d|2[0-3]):[0-5]\d\b)/g, '$1 '),
  }));
  const lines = body.filter(l => [...l.text.matchAll(datePattern)].length && [...l.text.matchAll(timePattern)].length);
  if (lines.length !== 1 || !confident(lines[0])) return;
  const line = lines[0], at = body.indexOf(line);
  const labeled = [body[at - 1], body[at + 1]].some(l => l && confident(l) &&
    /^THOI GIAN(?: GIAO DICH| CHUYEN TIEN)?:?$/.test(l.text) && Math.abs(l.box[0][1] - line.box[0][1]) < 20);
  const success = headers.length && confident(headers[0]) &&
    !body.some(l => l !== line && [...l.text.matchAll(timePattern)].length);
  if (!labeled && !/^THOI GIAN\b/.test(line.text) && !success &&
      (headers.length || !hasReceiptAmount(body, at, amount))) return;
  return suggestedClock(line.text);
}

function recipient(lines: OcrLine[]) {
  const accounts = new Set<string>();
  for (const [i, line] of lines.entries()) {
    if (!confident(line, 0.97) || !/^\d{8,19}$/.test(line.text)) continue;
    const prev = lines[i - 1], next = lines[i + 1];
    const mb = /^(?:MBBANK(?: \(MB\))?|MB(?:\s*[-–]\s*NGAN HANG.*)?|NGAN HANG (?:TMCP )?QUAN DOI)$/;
    // MB hiển thị số tài khoản dưới tên ngân hàng. Agribank có thể tự xuống
    // dòng giữa số tài khoản sau dấu / của VietQR.
    if (prev && confident(prev) && mb.test(prev.text)) accounts.add(line.text);
    // Ô biểu tượng bên cạnh chữ MB đôi khi tạo ra một ký tự OCR nhiễu.
    const bankLine = lines[i - 2];
    if (bankLine && confident(bankLine) && /^MBBANK(?: \(MB\))?$/.test(bankLine.text) &&
        prev.text.length === 1 && prev.confidence < 0.8 && Math.abs(prev.box[0][1] - bankLine.box[0][1]) < 15) {
      accounts.add(line.text);
    }
    const prefix = prev?.text.match(/^VQR[A-Z0-9]+\/(\d{1,8})$/);
    if (prefix && confident(prev) && Math.abs(prev.box[0][0] - line.box[0][0]) < 15 &&
        lines.slice(i + 1, i + 4).some(l => confident(l) && mb.test(l.text))) {
      accounts.add(prefix[1] + line.text);
    } else if (next && lines.slice(Math.max(0, i - 2), i).some(l => /TAI KHOAN THU/.test(l.text)) &&
        lines.slice(i + 1, i + 4).some(l => confident(l) && mb.test(l.text))) {
      accounts.add(line.text);
    }
  }
  const [account] = accounts;
  return accounts.size === 1 && account.length <= 19 ? account : null;
}

function sender(lines: OcrLine[]) {
  const names = new Set<string>();
  for (const [i, l] of lines.entries()) {
    if (!confident(l, 0.94)) continue;
    const match = /^([A-Z]{2,}(?: [A-Z]+){1,6}) CHUYEN (?:KHOAN|TIEN)(?: |$)/.exec(l.text.replace(/^NOI DUNG:\s*/, ''));
    if (match) names.add(match[1]);
    else if (/^CHUYEN (TIEN|KHOAN)(?: |$)/.test(l.text) && i > 0) {
      const prev = lines[i - 1];
      if (confident(prev, 0.94) && /^[A-Z]{2,}(?: [A-Z]+){1,6}$/.test(prev.text) &&
        Math.abs(prev.box[0][0] - l.box[0][0]) < 20) names.add(prev.text);
    }
  }
  return names.size === 1 ? [...names][0] : null;
}

export function readBillTime(raw: OcrLine[], expected: { amount: string; day: string }): BillReading {
  const lines = raw.map(l => ({ ...l, text: fold(l.text) })).filter(l => l.text);
  const headings = lines.filter(l => completed.test(l.text));
  const words = lines.map(l => l.text).join(' ').replace(/[^A-Z0-9]+/g, ' ');
  if (headings.length !== 1 || !confident(headings[0]) || adverse.test(words) || onBehalf.test(words) ||
      lines.some(l => l.text === 'HUY')) return unclear;
  const body = lines.slice(lines.indexOf(headings[0]) + 1);
  const sums = body.filter(l => vnd.test(l.text));
  if (sums.length < 1 || sums.length > 2 || sums.some(l => !confident(l, 0.97))) return unclear;
  // Một số mẫu MB in lại đúng số tiền sau nhãn "Số tiền thanh toán".
  if (sums.length === 2) {
    const index = body.indexOf(sums[1]);
    const labeled = [body[index - 1], body[index + 1]].some(l =>
      l && confident(l) && l.text === 'SO TIEN THANH TOAN' && Math.abs(l.box[0][1] - sums[1].box[0][1]) < 15);
    if (!labeled || sums[0].text !== sums[1].text || !body.some(l => confident(l) && /^MBBANK(?: \(MB\))?$/.test(l.text))) return unclear;
  }
  if (lines.some(l => !sums.includes(l) && /[1-9][\d., ]*\s*(?:VND|D\b|₫|USD|EUR)/.test(l.text))) return unclear;
  const amount = vnd.exec(sums[0].text)?.[1].replace(/[., ]/g, '');
  if (!amount || amount !== expected.amount) return different;
  const dates = body.flatMap(l => Array.from(l.text.matchAll(datePattern), m => ({ l, m })));
  const times = body.flatMap(l => Array.from(l.text.matchAll(timePattern), m => ({ l, m })));
  if (dates.length !== 1 || times.length !== 1) return unclear;
  const timeLine = times[0].l;
  if (!confident(timeLine) || dates[0].l !== timeLine) return unclear;
  const clock = stamp(timeLine.text);
  if (!clock) return unclear;
  if (clock.day !== expected.day) return different;
  const account = recipient(body), payer = sender(body);
  if (!account || !payer) return unclear;
  return { status: 'success', amount, account, payer, at: clock.day + 'T' + clock.time };
}
