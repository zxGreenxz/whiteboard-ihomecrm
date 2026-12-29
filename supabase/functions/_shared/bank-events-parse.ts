/**
 * Tách tóm tắt biến động số dư từ SMS / thông báo app / email của ngân hàng Việt Nam.
 *
 * Thuần hàm, không I/O, không thư viện ngoài. Bộ tách đi theo kiểu tổng quát "nhãn + số tiền"
 * thay vì khớp cứng mẫu từng ngân hàng, để tin lạ vẫn tách được.
 *
 * Mọi so khớp chạy trên bản "gấp" (chữ thường, bỏ dấu, đ→d) dài đúng bằng bản NFC gốc,
 * nên chỉ số tìm thấy trên bản gấp dùng thẳng để cắt nội dung (giữ dấu) từ bản gốc.
 */

export type BankDirection = 'in' | 'out';
export interface BankSummary {
  direction: BankDirection | null; // 'in' tiền vào (ghi có), 'out' tiền ra (ghi nợ)
  amount: number | null;           // số nguyên VND, luôn dương
  balance: number | null;          // số dư sau giao dịch nếu tin có, số nguyên VND (có thể âm)
  account: string | null;          // CHỈ 4 số cuối dạng '••5847'
  description: string | null;      // nội dung chuyển khoản, gọn khoảng trắng, tối đa 300 ký tự
  bank: string | null;             // tên ngắn của ngân hàng
  transactedAt: string | null;     // ISO 8601 với offset +07:00
}

// [tên ngắn, bí danh (đã gấp), tên miền email, package Android (khớp đúng hoặc làm tiền tố trước '.')]
type Bank = readonly [string, readonly string[], readonly string[], readonly string[]];
const BANKS: readonly Bank[] = [
  ['Vietcombank', ['vietcombank', 'vcb', 'vcb digibank'], ['vietcombank.com.vn', 'vcb.com.vn'], ['com.vcb']],
  ['Techcombank', ['techcombank', 'tcb'], ['techcombank.com.vn', 'techcombank.com'], ['vn.com.techcombank']],
  ['MB', ['mbbank', 'mb bank', 'mb'], ['mbbank.com.vn', 'mb.com.vn'], ['com.mbmobile', 'vn.com.mbbank']],
  ['ACB', ['acb'], ['acb.com.vn'], ['mobile.acb.com.vn', 'com.acb']],
  ['BIDV', ['bidv'], ['bidv.com.vn'], ['com.vnpay.bidv', 'com.bidv']],
  ['VietinBank', ['vietinbank', 'vietin bank'], ['vietinbank.vn', 'vietinbank.com.vn'], ['com.vietinbank']],
  ['TPBank', ['tpbank', 'tp bank', 'tpb'], ['tpb.vn', 'tpbank.com.vn', 'tpbank.vn'], ['com.tpb']],
  ['Agribank', ['agribank'], ['agribank.com.vn'], ['com.vnpay.agribank3g', 'com.vnpay.agribank']],
  ['VPBank', ['vpbank', 'vp bank', 'vpb', 'vpbank neo'], ['vpbank.com.vn'], ['com.vnpay.vpbankonline', 'com.vpbank']],
  ['Sacombank', ['sacombank'], ['sacombank.com', 'sacombank.com.vn'], ['com.sacombank']],
  ['VIB', ['vib', 'myvib'], ['vib.com.vn'], ['com.vib', 'vn.com.vib']],
  ['HDBank', ['hdbank'], ['hdbank.com.vn'], ['com.vnpay.hdbank', 'vn.hdbank', 'com.hdbank']],
  ['SHB', ['shb'], ['shb.com.vn'], ['vn.shb', 'com.shb']],
  ['MSB', ['msb', 'maritime bank'], ['msb.com.vn'], ['vn.com.msb', 'com.msb']],
  ['OCB', ['ocb', 'ocb omni'], ['ocb.com.vn'], ['vn.com.ocb', 'com.ocb']],
  ['SeABank', ['seabank'], ['seabank.com.vn'], ['vn.com.seabank', 'com.seabank']],
  ['Timo', ['timo'], ['timo.vn'], ['vn.timo', 'io.lifestyle.plus']],
  ['Cake', ['cake', 'cake by vpbank'], ['cake.vn'], ['xyz.be.cake']],
  ['Eximbank', ['eximbank'], ['eximbank.com.vn'], ['com.vnpay.eximbank', 'com.eximbank']],
  ['LPBank', ['lpbank', 'lienvietpostbank', 'lpb'], ['lpbank.com.vn', 'lienvietpostbank.com.vn'], ['com.lienviet', 'vn.lpbank', 'com.lpbank']],
  ['Nam A Bank', ['nam a bank', 'namabank'], ['namabank.com.vn'], ['com.namabank']],
  ['BAOVIET Bank', ['baoviet bank', 'baovietbank'], ['baovietbank.vn'], ['com.baovietbank']],
  ['PVcomBank', ['pvcombank'], ['pvcombank.com.vn'], ['com.pvcombank']],
  ['KienlongBank', ['kienlongbank', 'kienlong bank', 'klb'], ['kienlongbank.com', 'kienlongbank.com.vn'], ['com.kienlongbank']],
  ['ABBANK', ['abbank'], ['abbank.vn', 'abbank.com.vn'], ['com.abbank']],
  ['Bac A Bank', ['bac a bank', 'bacabank'], ['baca-bank.vn', 'bacabank.com.vn'], ['com.bacabank']],
  ['Viet Capital Bank', ['viet capital bank', 'vietcapitalbank', 'bvbank'], ['vietcapitalbank.com.vn', 'bvbank.net.vn'], ['com.vietcapital', 'com.bvbank']],
  ['Saigonbank', ['saigonbank'], ['saigonbank.com.vn'], ['com.saigonbank']],
  ['NCB', ['ncb'], ['ncb-bank.vn'], ['com.ncb']],
  ['VietABank', ['vietabank', 'viet a bank'], ['vietabank.com.vn'], ['com.vietabank']],
  ['PGBank', ['pgbank'], ['pgbank.com.vn'], ['com.pgbank']],
  ['GPBank', ['gpbank'], ['gpbank.com.vn'], ['com.gpbank']],
  ['Vikki', ['vikki', 'vikki bank', 'dong a bank', 'dongabank'], ['vikkibank.vn', 'dongabank.com.vn'], ['vn.vikki', 'com.vikki']],
  ['UOB', ['uob'], ['uob.com.vn'], ['com.uob']],
  ['Shinhan', ['shinhan', 'shinhan bank'], ['shinhan.com.vn'], ['com.shinhan']],
  ['Woori', ['woori', 'woori bank'], ['woori.com.vn', 'wooribank.com.vn'], ['com.woori']],
  ['Standard Chartered', ['standard chartered'], ['sc.com'], []],
  ['HSBC', ['hsbc'], ['hsbc.com.vn'], ['com.hsbc']],
  ['Public Bank', ['public bank', 'publicbank'], ['publicbank.com.vn'], ['com.publicbank']],
  ['CIMB', ['cimb'], ['cimb.com.vn'], ['com.cimb']],
];

const MAX_TEXT = 3000;  // tin biến động nằm ở đầu; phần sau (chân trang email) chỉ làm chậm
const MAX_LABELS = 20;  // số nhãn nội dung tối đa xét trong một tin
const LB = '(?<![a-z0-9])';
const rx = (source: string, flags = '') => new RegExp(source, flags);
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

const ALIASES = BANKS.flatMap(([name, aliases]) =>
  aliases.map((alias) => ({ name, length: alias.length, re: rx(`${LB}${alias.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}(?![a-z0-9])`) })));

// --- Nhãn đứng ngay trước một con số (bản gấp; neo ở cuối cửa sổ phía trước số) ---
const TAIL = '\\s*(?:\\(vnd\\))?\\s*[:=]?\\s*$';
const FOREIGN = 'usd|eur|jpy|gbp|aud|sgd|cny|krw|thb|hkd|cad|chf';
const NUMBER = /([+-]\s?)?(\d[\d.,]*\d|\d)/g;
const UNIT_AFTER = /^\s?(?:vnd|dong|d)(?![a-z0-9])/;
// “Giao dịch 15 triệu” là một ngưỡng, không thể đọc thành 15 đồng chỉ vì có nhãn.
// Không nối sang dòng nội dung tiếp theo (“LAN CHUYEN KHOAN”).
const OTHER_QUANTITY = /^[ \t]+(?:trieu|nghin|ngan(?! hang)|ty|luot|lan|co phieu|diem thuong)\b/;
const UNIT_BEFORE = /(?<![a-z])vnd\)?\s?:?\s?$/;
const FOREIGN_AFTER = rx(`^\\s?(?:${FOREIGN})(?![a-z])`);
const FOREIGN_BEFORE = rx(`(?:${LB}(?:${FOREIGN})|[$€£¥])\\s?$`);
const REF_LABEL = rx(`${LB}(?:so gd|ma gd|so giao dich|ma giao dich|so ct|so chung tu|(?:so|ma) tham chieu|so but toan|so lenh|ref|trace|ma kh|ma khach hang|hotline|sdt|(?:so )?dien thoai|tel|fax|otp|ma otp|ma xac (?:thuc|nhan))\\s*[:.#]?\\s*$`);
// “Biến động số dư” và “Thay đổi số dư” là tiêu đề. Số có dấu ở dòng sau là biến động.
const BALANCE_LABEL = rx(`${LB}(?<!(?:bien dong|thay doi|thong bao|bao) )(?:sdc|sdkd|sd|so du)(?:\\s+(?:cuoi(?: ky)?|hien tai|kha dung|moi|sau (?:gd|giao dich)))?${TAIL}|${LB}(?:available\\s+)?balance${TAIL}`);
const ACCOUNT_LABEL = rx(`${LB}(?:so tk|stk|tk|so tai khoan|tai khoan|account)\\s*[:.]?\\s*$`);
const AMOUNT_LABEL = rx(`${LB}(?:so tien(?:\\s+(?:gd|giao dich|thay doi|ghi co|ghi no|thanh toan|chuyen|nhan))?|ps|phat sinh|gd|giao dich|ghi co|ghi no|bao co|bao no|bien dong|amount|credit|debit|tien vao|tien ra)${TAIL}`);

// --- Tài khoản ---
// TK của bên kia ("TK nhận", "TK thụ hưởng", "đến TK"…) không phải tài khoản của chủ tin.
const ACCOUNT_AT = rx(`${LB}(?<!(?:den|toi|sang|cho) )(?:so tk|stk|tk|so tai khoan|tai khoan|account|acct)(?![a-z])(?!\\s+(?:nhan|thu huong|doi ung|ben nhan)(?![a-z]))`, 'g');
const ACCOUNT_TOKEN = /^[\s:.#]*(?:[a-z]{2,6}\s*:?\s*)?([0-9x*•][0-9x*•.]*[0-9x*•])(?![a-z0-9])/;
const MASKED_ACCOUNT = /(?<![a-z0-9])\d{0,12}[x*•]{2,}\d{4,}(?![a-z0-9])/g;
// Xác định tài khoản hiển thị riêng với nhận diện số tiền và đối soát.
const ACCOUNT_TAG = /\b(?:so )?(?:tk|stk|tai khoan|account|acct)$/;
const OTHER_BEFORE = /\b(?:doi ung|doi tac|ben kia|counterparty)$/;
const SENDER_BEFORE = /\b(?:tu|nguon|(?:(?:nguoi|ben) )?(?:gui|chuyen)(?: tien| khoan| di)?|from|sender)$/;
const PAYEE_BEFORE = /\b(?:den|toi|sang|cho|vao|(?<!giao )dich|(?:(?:nguoi|ben) )?(?:nhan(?: tien)?|thu huong|huong)|to|beneficiary)$/;
// Có thể có tên ngân hàng giữa vai trò và số, như "TK nguồn: ACB - xxx1234", "từ VCB TK".
const BANK_SUFFIX = rx(`(?:\\btai )?(?:\\b(?:ngan hang|nh) )?(?:${ALIASES.map(({ re }) => re.source).join('|')})(?= (?:so )?(?:tk|stk|tai khoan|account|acct)$|$)`);

// --- Nội dung ---
const DESC_LABEL = /(?<![a-z0-9])(noi dung(?: (?:giao dich|chuyen tien|chuyen khoan|ck))?|nd(?: (?:gd|ck|chuyen tien|chuyen khoan))?|dien giai|mo ta|description|remark|gd|ref)(?![a-z0-9])[ \t]*(:)?/g;
const NEED_COLON = new Set(['noi dung', 'nd', 'nd gd', 'nd ck', 'dien giai', 'mo ta', 'description', 'remark', 'gd']);
const DESC_STOP = /[\s.,;]\s{0,3}(?:so du|sd)[ \t]+(?:tai khoan|tk)(?=\s*[:=]|\s+[0-9x*•])|[\s.,;]\s{0,3}(?:sdc?|so du(?: (?:cuoi|hien tai|kha dung))?|balance)\s*[:.]?\s*[+-]?\s?\d|[\s.,;]\s{0,3}(?:vao )?luc\s*:?\s*\d|[\s.,;]\s{0,3}(?:thoi gian|ngay gd|ngay giao dich|ma gd|so gd|ma giao dich|so tham chieu|so but toan)\s*:|\s\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}[\s,;]+\d{1,2}[:h]\d{2}/;
const FIELD_START = /^(?:sdc?|so du|so tk|stk|tk|tai khoan|so tien|thoi gian|ngay|loai|ma|so gd|phi|vao luc|luc|time|date|balance|amount|ref|nd|noi dung|cam on|xin cam on|tran trong|kinh gui|quy khach|hotline|vui long|luu y|chi tiet|lien he|day la)(?![a-z])|^\d{1,2}[/.:h-]\d{1,2}|^[^:\n]{1,25}:\s/;

// --- Chiều, loại tin ---
// Từ khoá chiều ngay trước số tiền, chia hai bậc; "người nhận", "TK nhận"… là bên kia nên không tính.
const NOT_PAYEE = '(?<!(?:nguoi|khoan|tk|hang|vi|ben) )';
const IN_STRONG = rx(`${LB}(?:ghi co|bao co|credit|tien vao|so du tang|tang so du|${NOT_PAYEE}(?:da )?nhan(?: duoc)? (?:thanh toan|tien|chuyen khoan|ck))(?![a-z])`, 'g');
const OUT_STRONG = rx(`${LB}(?:ghi no|bao no|debit|tien ra|so du giam|giam so du)(?![a-z])`, 'g');
const IN_WEAK = rx(`${LB}(?:nhan duoc|da nhan|${NOT_PAYEE}nhan|cong(?! ty)|tang|hoan tien)(?![a-z])`, 'g');
const OUT_WEAK = rx(`${LB}(?:tru(?! so)|giam(?! doc)|(?<!dia )chi(?! (?:tiet|nhanh))|thanh toan|rut tien|chuyen di|da chuyen)(?![a-z])`, 'g');
// "NGUYEN VAN A đã chuyển 500.000đ cho bạn": người khác chuyển cho chủ tin ⇒ tiền vào.
const TO_YOU = /chuyen(?: tien| khoan)?[^\n]{0,80}?cho (?:ban(?! be)|quy khach|qk)(?![a-z])/;
const STRONG_IN = rx(`${LB}(?:ghi co|bao co|tien vao|so du tang|tang so du|da nhan|nhan duoc)(?![a-z])`);
const STRONG_OUT = rx(`${LB}(?:ghi no|bao no|tien ra|so du giam|giam so du|da tru|bi tru)(?![a-z])`);
const STRONG_TX = rx(`${LB}(?:bien dong so du|ghi co|ghi no|bao co|bao no|so du (?:tk|tai khoan)|thay doi so du|so du thay doi|tien vao|tien ra)(?![a-z])`);
// "pin" chỉ tính khi có mã số theo sau, để "MUA PIN DIEN THOAI" không bị coi là OTP.
const OTP_WORDS = 'otp|ma xac (?:thuc|nhan)|ma bao mat|mat khau|passcode|pin(?=[^\\d\\n]{0,10}\\d{4,8}(?!\\d))';
// Mã có thể đứng sau nhãn hoặc trước cụm "đây là mã OTP". Ưu tiên mã ngay sau nhãn.
// "Mua pin điện thoại" không phải nhãn mã PIN.
const PIN_VALUE = /(?:\bpin[\s.:=-]+\d(?:[ -]?\d){3,7}\b|\b\d(?:[ -]?\d){3,7}[\s.:=-]+pin\b)/;
const AUTH_OWNER = '(?: giao dich)?(?: cua (?:ban|quy khach|qk))?(?: la)?[ :=-]*';
const AUTH_VALUE = rx(`${LB}(?:${OTP_WORDS}|verification code)${AUTH_OWNER}(\\d{4,8})(?![a-z0-9]|[.,]\\d| (?:vnd|dong)\\b)` +
  `|${LB}(\\d{4,8})(?=[ .;,:-]+(?:(?:day )?la )?(?:ma )?(?:otp|xac thuc|xac nhan|bao mat|passcode)\\b(?!${AUTH_OWNER}\\d{4,8}\\b))`, 'g');
const PENDING_AUTH = /\b(?:cho (?:xac nhan|xac thuc|duyet)|hieu luc trong|chua (?:hoan tat|chuyen tien|xac nhan)|nhap (?:ma )?otp|de (?:xac (?:nhan|thuc) (?:giao dich|gd|ck|chuyen|thanh toan|ghi|lenh)|nhan|chuyen|thanh toan)|(?<!ma )xac nhan (?:chuyen|thanh toan|ghi (?:no|co))|(?:vui long|yeu cau|hay) xac (?:nhan|thuc))\b/;
const AUTH_NOTICE = /\b(?:thanh cong|da hoan tat|khong (?:can|yeu cau|bao gio) (?:nhap|cung cap|dung))\b/;
const OTP_RE = rx(`${LB}(?:${OTP_WORDS}|ma kich hoat|verification code|one[- ]time)(?![a-z])`);
const OTP_CODE = rx(`${LB}(?:${OTP_WORDS})[^\\d\\n]{0,30}(\\d{4,8})(?!\\d)|(?<!\\d)(\\d{4,8})\\s+(?:la\\s+)?(?:ma\\s+)?(?:otp|xac thuc|bao mat|passcode)`, 'g');
const OFFER_RE = /\b(?:khuyen mai|uu dai|giam gia|qua tang|voucher|dang ky ngay|quang cao|tri an|chuong trinh)\b/;
const PROMO_RE = rx(`${LB}(?:khuyen mai|uu dai|giam gia|qua tang|voucher|mien phi|dang ky ngay|quang cao|cashback|hoan tien|tri an|chuong trinh)(?![a-z])`);

// Chỉ xét trạng thái bên ngoài nội dung chuyển khoản, cùng các dấu hiệu loại trừ của worker.
const UNPOSTED = /\b(?:that bai|khong thanh cong|dang (?:xu ly|cho)|cho (?:duyet|xu ly|xac nhan)|da huy|pending|failed|rejected|reversed|cancelled)\b/;
// “Từ chối” chỉ là kết quả khi đi với nhãn trạng thái hoặc giao dịch.
const DECLINED = /\b(?:(?:trang thai|tinh trang)(?: (?:giao dich|gd))?|giao dich|gd)\b(?:\s*[:=-])?\s*(?:da )?(?:(?:bi )?tu choi|bi huy|chua thanh cong|khong duoc (?:chap nhan|phe duyet))\b/;
const AIRTIME_BALANCE = /\bso du (?:tai khoan )?thue bao\b/;
const AIRTIME_CREDIT = /\b(?:duoc|da|vua) cong(?:\s*[:=])?(?:\s*\+)?\s*\d[\d.,]*\s*(?:vnd|dong|d|₫)\s+vao (?:tai khoan|tk) (?:di dong|dien thoai|thue bao)\b/;
// Sau khi bỏ dấu, “tặng” và “tăng” đều thành “tang”. Chỉ chặn cụm mời nhận quà,
// không dựa riêng vào chữ “nhận”, “tặng” hoặc “cổ phiếu” trong lời nhắn.
const REWARD_OFFER = rx(
  '\\b(?:(?:tham gia|mo (?:tai khoan|tk)) ngay|(?:nhan|(?<!so du )tang)(?: (?:ban|them|ngay|toi da|(?:len )?(?:den|toi))){0,2} ' +
  '(?:(?:\\d[\\d.,]* )?(?:co phieu|luot quay|diem thuong|phan qua|qua (?:khi|tri gia)|thuong)' +
  '|\\d[\\d.,]* cp' +
  '|[+-]?\\d[\\d.,]* ?(?:vnd|dong|d|₫) (?:khi|cho(?: moi)?) (?:giao dich|mo (?:tai khoan|tk)|thanh toan|chi tieu|gioi thieu)))\\b',
);
const POSTED = /\b(?:bao co|bao no|ghi co|ghi no|so du tang|so du giam|tien vao|tien ra)\b/;

function rewardOffer(plain: string): boolean {
  const offer = REWARD_OFFER.exec(plain.replace(/\s+/g, ' '));
  if (!offer) return false;
  // Chân thư có thể mời nhận quà sau một giao dịch đã báo có hoặc báo nợ.
  const before = offer.input.slice(0, offer.index);
  const money = scanMoney(balanceText(before, 'money'));
  const posted = POSTED.test(before) || /\b(?:gd|giao dich) ?[:=] ?[+-] ?\d/.test(before);
  const account = hasAccountSignal(accountText(before) ?? '');
  const balance = money.some(m => m.balance);
  if (money.some(m => !m.balance && (posted || balance || (account && m.sign)))) return false;
  // Tiêu đề “Đã nhận thưởng” cũng có thể đi cùng bút toán thật ở phần thân.
  // Dấu + trong lời mời chưa đủ. Cần có số dư hoặc thông tin ghi có, ghi nợ.
  const after = offer.input.slice(offer.index + offer[0].length);
  const rest = scanMoney(balanceText(after, 'money'));
  return !((POSTED.test(after) || rest.some(m => m.balance)) && rest.some(m => !m.balance && m.sign));
}

function excludedTransfer(plain: string): boolean {
  return UNPOSTED.test(plain) || DECLINED.test(plain) || AIRTIME_BALANCE.test(plain) || AIRTIME_CREDIT.test(plain)
    || rewardOffer(plain);
}

// --- Thời gian ---
const DATE_TIME = /(?<![\d.,/])(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)[\s,;]+(?:(?:vao )?luc\s+)?(\d{1,2})[:h](\d{2})(?::(\d{2}))?(?!\d)/;
const TIME_DATE = /(?<![\d.,/:])(\d{1,2})[:h](\d{2})(?::(\d{2}))?p?[\s,;]+(?:ngay\s+)?(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/;
const ISO_DATE_TIME = /(?<!\d)(\d{4})-(\d{2})-(\d{2})[ t](\d{2}):(\d{2})(?::(\d{2}))?(?!\d)/;

interface Money {
  start: number; end: number; value: number; sign: string;
  unit: boolean; label: boolean; grouped: boolean; balance: boolean; weak: boolean;
}
type Region = readonly [number, number];

/** Chữ thường + bỏ dấu, giữ nguyên độ dài từng ký tự để chỉ số khớp với bản NFC. */
export function fold(text: string): string {
  let out = '';
  for (const ch of text.normalize('NFC')) {
    const cp = ch.codePointAt(0);
    const f = ch === 'đ' || ch === 'Đ' ? 'd'
      : cp === 0x2212 ? '-' // dấu trừ toán học
      : cp === 0xa0 ? ' '   // khoảng trắng không ngắt dòng
      : ch.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    out += f.length === ch.length ? f : ch;
  }
  return out;
}

function bankByAlias(text: string): string | null {
  const f = fold(text.slice(0, 200));
  let best: { at: number; length: number; name: string } | null = null;
  for (const { name, length, re } of ALIASES) {
    const at = re.exec(f)?.index;
    if (at !== undefined && (!best || at < best.at || (at === best.at && length > best.length))) best = { at, length, name };
  }
  return best?.name ?? null;
}

function bankByPackage(packageName: string): string | null {
  const p = packageName.trim().toLowerCase();
  if (!p) return null;
  for (const [name, , , packages] of BANKS) if (packages.some((q) => p === q || p.startsWith(`${q}.`))) return name;
  return bankByAlias(p.replace(/[._]/g, ' '));
}

function bankByDomain(from: string): string | null {
  const domain = /@([a-z0-9.-]+)/i.exec(from.slice(0, 320))?.[1].toLowerCase();
  if (!domain) return null;
  for (const [name, , domains] of BANKS) if (domains.some((d) => domain === d || domain.endsWith(`.${d}`))) return name;
  return null;
}

// Đối soát chỉ tin nguồn đã nhận diện theo kênh. Không suy từ tiêu đề/tên hiển thị.
export function bankSender(channel: string, sender: string): string | null {
  for (const [name, aliases, domains, packages] of BANKS) {
    if (channel === 'sms' && aliases.includes(sender)) return name;
    if (channel === 'app' && packages.some(p => sender === p || sender.startsWith(p + '.'))) return name;
    if (channel === 'email' && domains.some(d => sender === d || sender.endsWith('.' + d))) return name;
  }
  return null;
}

// “Số dư TK: 880.000 VND” chỉ có số dư. “Số dư TK 12345: 880.000 VND” có cả số TK.
// Đơn vị tiền phân biệt giá trị số dư với số TK, kể cả khi ngắt dòng hoặc không có dấu hai chấm.
// Chỉ giữ số TK xen giữa nhãn và giá trị khi có dấu phân cách sau số TK.
const ACCOUNT_BALANCE = /(?<![a-z0-9])(?<!(?:bien dong|thay doi|thong bao|bao) )(so du|sd)[ \t]+(?:tai khoan|tk)(?:[ \t]+([0-9x*•][0-9x*•.]{1,30}\d)(?=[ \t]*[:=]))?(?=(?:[ \t]*[:=])?\s*([+-]?)\s?\d[\d.,]{0,25}[ \t]?(?:vnd|dong|d|₫)(?![a-z0-9]))/g;
function balanceText(f: string, target: 'money' | 'account'): string {
  let lastBalance: number | undefined;
  return f.replace(ACCOUNT_BALANCE, (whole: string, label: string, account: string | undefined, sign: string, at: number) => {
    if (account && target === 'account') return whole;
    // “Số dư TK 12345: +120.000 VND. SD: 880.000 VND” có biến động và số dư riêng.
    // Bỏ nhãn cùng số TK khi đọc tiền, giữ nguyên vị trí để đối chiếu với chuỗi gốc.
    if (account && sign) {
      if (lastBalance === undefined) {
        const balances = f.replace(ACCOUNT_BALANCE, (s, name, token, marker) =>
          token && marker ? s : name.padStart(s.length));
        lastBalance = scanMoney(balances).filter(m => m.balance).at(-1)?.start ?? -1;
      }
      if (lastBalance > at) return ' '.repeat(whole.length);
    }
    return label.padStart(whole.length);
  });
}

// Sau khi bỏ các nhãn số dư rõ ràng, dãy số trần cuối trường có thể là số TK hoặc tiền.
// Giữ TK đứng trước biến động, ví dụ “SD TK 1234567890 +120.000 VND”.
// Không chọn đuôi, tạo dấu vết tài khoản hay ghi nhận tiền vào khi chưa phân biệt được.
function accountText(f: string): string | null {
  const text = balanceText(f, 'account');
  const unclear = /\b(?:so du|sd)[ \t]+(?:tai khoan|tk)(?:\s*[:=]\s*(?:vnd[ \t]*)?\d[\d.,]*(?![\d.,x*•])|\s+\d[\d.,]*(?=[ \t]*(?:$|[;|]|\n(?!\s*[+-]\s*\d))))/;
  if (!unclear.test(text)) return text;
  // “Biến động số dư TK 1234567890” là tiêu đề khi ngay dòng sau có giao dịch riêng.
  // Chỉ miễn đúng số liền mạch này, vẫn loại dãy tiền có phân cách hoặc nhãn mơ hồ khác.
  const withoutHeader = text.replace(
    /\b(?:bien dong|thay doi) (?:so du|sd)(?=[ \t]+(?:tai khoan|tk)[ \t]+\d{6,32}[ \t]*\r?\n[ \t]*(?:gd|giao dich|ghi co|ghi no|bao co|bao no)\b[ \t]*[:=]?[ \t]*[+-]?[ \t]*\d)/g,
    ' ',
  );
  return unclear.test(withoutHeader) ? null : text;
}

// Chỉ dùng trong bộ chuẩn hóa phía máy chủ, không đưa vào BankSummary.
export function reconciliationFields(text: string) {
  const t = clip(text.normalize('NFC'));
  const f = fold(t);
  const regions: Region[] = [];
  labelledDescription(t, f, otpCodes(f), regions);
  const plain = regions.reduce((s,[a,b]) => s.slice(0,a) + ' '.repeat(b-a) + s.slice(b), f);
  let senderAccount = false;
  const accountSource = accountText(plain);
  const excluded = excludedTransfer(plain);
  const accounts = [...(accountSource ?? '').matchAll(ACCOUNT_AT)].flatMap(m => {
    const start = m.index + m[0].length;
    if (/\b(?:tu|gui tu|nguoi gui|nguoi chuyen|from)\s*:?\s*$/.test(plain.slice(0,m.index))
      || /^\s+(?:gui|chuyen|nguon|doi ung)\b/.test(plain.slice(start))) {
      senderAccount = true;
      return [];
    }
    const token = ACCOUNT_TOKEN.exec(plain.slice(start, start + 40))?.[1];
    return token ? [token.replaceAll('.', '')] : [];
  });
  const moneyText = balanceText(plain, 'money');
  const amounts = scanMoney(moneyText);
  const transfers = amounts.filter(m => !m.balance);
  // Nhãn rõ sau giao dịch có ưu tiên. Tin có cả SD và SD khả dụng dùng SD nếu duy nhất.
  const balances = amounts.filter(m => m.balance).map(m => {
    const label = BALANCE_LABEL.exec(moneyText.slice(Math.max(0, m.start - 50), m.start))?.[0]
      .replace(/\s*(?:\(vnd\))?\s*[:=]?\s*$/, '').replace(/\s+/g, '_');
    return { ...m, label: label && /_sau_(gd|giao_dich)$/.test(label) ? 'after' : label };
  });
  const after = balances.filter(m => m.label === 'after');
  const regular = balances.filter(m => !/kha_dung|sdkd|available/.test(m.label ?? ''));
  const choices = after.length ? after : regular.length ? regular : balances;
  const b = choices.length === 1 ? choices[0] : null;
  const balanceLabel = b?.label ?? null;
  const time = [DATE_TIME.exec(plain),TIME_DATE.exec(plain),ISO_DATE_TIME.exec(plain)]
    .filter(m => m !== null).sort((a,b) => a.index-b.index)[0];
  let bankAt = timestamp(plain);
  const offset = time && /^([zZ]|[+-]\d\d:\d\d)/.exec(plain.slice(time.index + time[0].length));
  if (offset && bankAt) {
    const millis = Date.parse(bankAt.slice(0,19) + offset[0].toUpperCase());
    bankAt = Number.isFinite(millis) ? new Date(millis + 7 * 3600000).toISOString().slice(0,19) + '+07:00' : null;
  }
  return {
    plain, accounts, bankAt, seconds: time && /[:h]\d\d:\d\d/.test(time[0]),
    credit: !excluded && accountSource !== null && transfers.length === 1 && direction(plain, transfers[0]) === 'in' && !STRONG_OUT.test(plain)
      && !senderAccount && (!time || !!bankAt) ? transfers[0].value : null,
    blocked: excluded || OTP_RE.test(f) || PROMO_RE.test(plain),
    multipleTransfers: transfers.length > 1,
    hasMoney: amounts.length > 0 || /(?:\d\s*(?:vnd|dong|d)\b|\b(?:vnd|so tien|bao co|ghi co|credit)\s*[:=]?\s*[+-]?\s*\d|[+-]\s*\d{4,}|\b\d{1,3}(?:[.,]\d{3})+\b)/.test(f),
    balanceLabel,
    balance: b && balanceLabel ? b.value * (b.sign === '-' ? -1 : 1) : null,
  };
}

function parseNumber(raw: string): { value: number; grouped: boolean } | null {
  let m = /^(\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.exec(raw) ?? /^(\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.exec(raw);
  const grouped = m !== null;
  m ??= /^(\d+)(?:[.,]\d{1,2})?$/.exec(raw);
  if (!m) return null;
  const digits = m[1].replace(/[.,]/g, '');
  if (digits.length > 13) return null; // dài hơn thế là số tài khoản / tham chiếu, không phải tiền
  const value = Number(digits);
  return value > 0 ? { value, grouped } : null;
}

/** Mọi con số trông như tiền VND, kèm vai trò (số dư / số tiền) và bằng chứng. */
function scanMoney(f: string): Money[] {
  const found: Money[] = [];
  for (const m of f.matchAll(NUMBER)) {
    const start = m.index ?? 0, signText = m[1] ?? '', digits = m[2];
    let end = start + signText.length + digits.length;
    const prev = f[start - 1] ?? '', prev2 = f[start - 2] ?? '';
    // Số dính chữ/ký hiệu là một phần mã (FT…, MBVCB.…, xxxx5847) hoặc ngày giờ.
    if (/[a-z0-9_*•/@#%&]/.test(prev) || (prev === ':' && /\d/.test(prev2)) || (prev === '.' && /[a-z0-9]/.test(prev2))) continue;
    const after = f.slice(end, end + 8);
    if (/^[/:-]\d|^[*•_@]/.test(after) || FOREIGN_AFTER.test(after)) continue;
    const unitAfter = UNIT_AFTER.exec(after);
    if (!unitAfter && /^[a-z]/.test(after)) continue;
    const parsed = parseNumber(digits);
    if (!parsed) continue;
    const before = f.slice(Math.max(0, start - 50), start);
    if (FOREIGN_BEFORE.test(before) || REF_LABEL.test(before)) continue;
    const balance = BALANCE_LABEL.test(before);
    if (!balance && ACCOUNT_LABEL.test(before)) continue;
    const label = !balance && AMOUNT_LABEL.test(before);
    const unit = unitAfter !== null || UNIT_BEFORE.test(before);
    const sign = signText.trim();
    const strong = balance || label || (sign !== '' && (parsed.grouped || unit || digits.length >= 4));
    if (!strong && !unit) continue;
    if (unitAfter) end += unitAfter[0].length;
    // Một tin có thể kèm điều kiện nhận quà sau số tiền thật. Không để ngưỡng này
    // lấn át số tiền có dấu hoặc tạo thêm một giao dịch cho bộ đối soát.
    if (!sign && /\b(?:giao dich|chi tieu|thanh toan)(?: tu)?[ \t]+$/.test(before)) {
      const next = f.slice(end, end + 120).replace(/^[ \t]*(?:[,–—-][ \t]*)?(?:de )?/, '');
      if (REWARD_OFFER.exec(next)?.index === 0) continue;
    }
    found.push({ start, end, value: parsed.value, sign, unit, label, grouped: parsed.grouped, balance, weak: !strong });
  }
  // TRIEU, LAN, NGAN cũng là tên người. Khi có nhiều khoản, giữ nguyên
  // để đối chiếu, tránh bỏ khoản chính và biến tiền phí thành báo có.
  const transfers = found.filter(m => !m.balance);
  if (transfers.length === 1) {
    const [m] = transfers;
    if (m.label && !m.unit && !m.grouped && m.value < 1000 && OTHER_QUANTITY.test(f.slice(m.end, m.end + 32))
      && !(m.sign && (found.some(x => x.balance) || hasAccountSignal(f)))
      && /\b(?:gd|giao dich)\s*[:=]?\s*$/.test(f.slice(Math.max(0, m.start - 32), m.start))) return found.filter(m => m.balance);
  }
  return found;
}

const inside = (regions: readonly Region[], at: number) => regions.some(([a, b]) => at >= a && at < b);

function pickAmount(money: readonly Money[], regions: readonly Region[], context: boolean): Money | null {
  let best: Money | null = null, bestScore = -Infinity;
  for (const c of money) {
    // Số chỉ có đơn vị (không dấu, không nhãn) chỉ tính khi tin đã có dấu hiệu giao dịch khác.
    if (c.balance || (c.weak && !context)) continue;
    const score = (c.label ? 4 : 0) + (c.sign ? 3 : 0) + (c.unit ? 2 : 0) + (c.grouped ? 1 : 0) - (inside(regions, c.start) ? 5 : 0);
    if (score > bestScore) { best = c; bestScore = score; }
  }
  return best;
}

// Có dấu hiệu tài khoản vẫn có thể nhận diện được giao dịch dù chưa xác định chủ tài khoản.
// Giữ nguyên điều kiện nhận diện số tiền và tin quảng cáo khi đổi cách hiển thị bốn số cuối.
function hasAccountSignal(f: string): boolean {
  for (const m of f.matchAll(ACCOUNT_AT)) {
    const from = m.index + m[0].length;
    const token = ACCOUNT_TOKEN.exec(f.slice(from, from + 40))?.[1];
    if (token) return /\d{4,}$/.test(token);
  }
  for (const m of f.matchAll(MASKED_ACCOUNT)) {
    const before = f.slice(Math.max(0, m.index - 30), m.index);
    if (!/(?:nhan|thu huong|doi ung|den|toi|sang|cho)(?: (?:so tk|stk|tk|tai khoan))?\s*:?\s*$/.test(before)) return true;
  }
  return false;
}

function findAccount(f: string, flow: BankDirection | null, codes: ReadonlySet<string>, money: readonly Money[]): string | null {
  const labelled = new Set<string>(), masked = new Set<string>();
  // Chỉ xét phần ngoài nội dung chuyển khoản. Cùng một bộ lọc cho số có nhãn và số đã che.
  for (const m of f.matchAll(/[0-9x*•][0-9x*•.]*/g)) {
    const token = m[0].replace(/\.+$/, '');
    if (token.length < 4 || !/\d/.test(token) || /[a-z]/.test(f[m.index + token.length] ?? '')) continue;
    const context = f.slice(Math.max(0, m.index - 80), m.index);
    if (REF_LABEL.test(context) || /\b(?:ma bao mat|mat khau|passcode|pin)\s*:?\s*$/.test(context)) continue;
    const before = context.replace(/[\s:.#=()–—-]+/g, ' ').trimEnd()
      .replace(/ (?:so|vnd)$/, '').replace(BANK_SUFFIX, '').trimEnd().replace(/ (?:so|vnd)$/, '');
    const role = before.replace(ACCOUNT_TAG, '').trimEnd();
    const sender = SENDER_BEFORE.test(role), payee = PAYEE_BEFORE.test(role);
    if (OTHER_BEFORE.test(role) || (sender && flow !== 'out') || (payee && flow !== 'in')) continue;
    const label = role.replace(SENDER_BEFORE, '').replace(PAYEE_BEFORE, '').trimEnd();
    const explicit = ACCOUNT_TAG.test(before) || ACCOUNT_TAG.test(label);
    if (!explicit && (/[a-z0-9]/.test(f[m.index - 1] ?? '') || !/^\d{0,12}[x*•]{2,}\d{4,}$/.test(token))) continue;
    if (codes.has(token.replaceAll('.', '')) || money.some(c => m.index >= c.start && m.index < c.end)) continue;
    if (!/\d{4,}$/.test(token)) return null;
    (explicit ? labelled : masked).add(token.slice(-4));
  }
  const candidates = labelled.size ? labelled : masked;
  return candidates.size === 1 ? '••' + [...candidates][0] : null;
}

function confirmationCodes(text: string): { values: Set<string>; pending: boolean } {
  const line = text.replace(/\s+/g, ' ');
  const values = new Set<string>();
  let pending = false;
  for (const match of line.matchAll(AUTH_VALUE)) {
    // "TK 12345678. Mã OTP" không biến số tài khoản thành mã xác thực.
    const left = line.slice(Math.max(0, match.index - 90), match.index);
    if (match[2] && (ACCOUNT_LABEL.test(left) || REF_LABEL.test(left))) continue;
    values.add(match[1] ?? match[2]);
    const context = left + line.slice(match.index, match.index + match[0].length + 90);
    if (PENDING_AUTH.test(context) && !AUTH_NOTICE.test(context)) pending = true;
  }
  return { values, pending };
}

function otpCodes(f: string): Set<string> {
  return new Set([...f.matchAll(OTP_CODE)].map((m) => m[1] ?? m[2] ?? '').filter(Boolean));
}

/** Gọn khoảng trắng, tối đa 300 ký tự, bỏ phần OTP. */
function tidy(raw: string, codes: ReadonlySet<string>): string | null {
  // Cắt độ dài trước mọi regex khác để chi phí luôn bị chặn trên.
  let v = Array.from(raw.replace(/\s+/g, ' ').trim()).slice(0, 300).join('');
  const fv = fold(v);
  const hit = OTP_RE.exec(fv);
  if (hit) {
    // Cắt từ đầu câu chứa từ khoá OTP để mã không lọt vào nội dung.
    const cut = Math.max(...['.', ';', '!', '?', ','].map((p) => fv.lastIndexOf(p, hit.index)));
    v = cut > 0 ? v.slice(0, cut) : '';
  }
  v = v.replace(/^[\s:.,;|–-]+|[\s:.,;|–-]+$/g, '');
  if ((v.match(/\d+/g) ?? []).some((run) => codes.has(run))) return null;
  return /[\p{L}\p{N}]/u.test(v) ? v : null;
}

/** Cuối trường nội dung: xuống dòng, '|', hoặc nhãn trường kế (SD/Số dư/lúc/thời gian/ngày giờ…). */
function fieldEnd(f: string, from: number): number {
  let end = f.indexOf('\n', from);
  if (end < 0) end = f.length;
  const pipe = f.indexOf('|', from);
  if (pipe >= 0 && pipe < end) end = pipe;
  const stop = DESC_STOP.exec(f.slice(from, end));
  return stop ? from + stop.index : end;
}

function labelledDescription(t: string, f: string, codes: ReadonlySet<string>, regions: Region[], hiddenDetails?: Region[]): string | null {
  let best: { rank: number; value: string } | null = null, seen = 0;
  for (const m of f.matchAll(DESC_LABEL)) {
    if (++seen > MAX_LABELS) break; // chặn chi phí bậc hai khi tin lặp nhãn hàng nghìn lần
    const label = m[1], at = m.index ?? 0;
    let from = at + m[0].length;
    let lineEnd = f.indexOf('\n', from);
    if (lineEnd < 0) lineEnd = f.length;
    const rest = f.slice(from, lineEnd);
    // Bảng email chuyển sang văn bản: nhãn đứng một mình trên dòng hoặc cách giá trị bằng tab.
    const alone = rest.trim() === '' && f.slice(f.lastIndexOf('\n', at - 1) + 1, at).trim() === '';
    if (NEED_COLON.has(label) && !m[2] && !rest.startsWith('\t') && !alone) continue;
    if (label === 'gd' && /(?:ma|so|loai|ngay|tien|gian|phi)\s*$/.test(f.slice(Math.max(0, at - 8), at))) continue;
    if (rest.trim() === '') {
      if (lineEnd >= f.length) continue;
      from = lineEnd + 1;
    }
    const rank = label === 'ref' ? 2 : label === 'gd' ? 1 : 0;
    // Nhãn lặp trong cùng trường đã được che. Chỉ đọc tiếp nếu nhãn mới có ưu tiên cao hơn.
    const last = regions.at(-1);
    if (last && last[0] <= from && from < last[1] && best && best.rank <= rank) continue;
    const end = fieldEnd(f, from);
    // "GD: +1,000,000VND" (MB) là số tiền; "GD: NGUYEN VAN A…" (ACB) là nội dung.
    if (label === 'gd' && /^\s*(?:[+-]|\d[\d.,]*\s*(?:vnd|dong|d)?(?:[\s|;]|$))/.test(f.slice(from, end))) continue;
    // “GD: thất bại” là trạng thái của giao dịch, không phải lời nhắn đã chuyển.
    if (label === 'gd' && (UNPOSTED.exec(f.slice(from, end).trimStart())?.index === 0
      || DECLINED.exec(f.slice(at, end))?.index === 0)) continue;
    const value = tidy(t.slice(from, end), codes);
    if (!value) { hiddenDetails?.push([from, end]); continue; }
    regions.push([from, end]);
    if (!best || rank < best.rank) best = { rank, value };
  }
  return best?.value ?? null;
}

// Tin chứa mã xác thực không được lấy mô tả từ các dòng không có nhãn.
// Giữ tên đơn hàng có số nếu nhận diện được mã khác ở ngoài phần mô tả.
function safeDescription(value: string | null, verified: ReadonlySet<string>): string | null {
  if (!value || !/\p{L}/u.test(value) || PIN_VALUE.test(fold(value))) return null;
  for (const hit of value.matchAll(/\d(?:[ .-]?\d){3,}/g)) {
    const digits = hit[0].replace(/\D/g, '');
    if (!verified.size || verified.has(digits)) return null;
  }
  return value;
}

function fallbackDescription(t: string, f: string, amount: Money, balance: Money | undefined, codes: ReadonlySet<string>): string | null {
  // Nội dung trong ngoặc ngay sau số tiền (kiểu Agribank).
  const paren = /^\s*\(([^()\n]{2,})\)/.exec(f.slice(amount.end));
  if (paren && !/^\s*(?:vnd|usd)\s*$/.test(paren[1])) {
    const from = amount.end + paren[0].indexOf('(') + 1;
    const v = tidy(t.slice(from, from + paren[1].length), codes);
    if (v) return v;
  }
  // Dòng không nhãn đầu tiên sau dòng số tiền (kiểu email ACB): bỏ qua tối đa 2 dòng trường
  // (ngày giờ / số dư / nhãn khác), dừng ở dòng trống để không lấy nhầm chân trang.
  for (let n = 0, nl = f.indexOf('\n', amount.end); n < 3 && nl >= 0; n++) {
    const from = nl + 1;
    nl = f.indexOf('\n', from);
    if (f.slice(from, nl < 0 ? f.length : nl).trim() === '') break;
    const end = fieldEnd(f, from), line = f.slice(from, end).trim();
    if (!line || FIELD_START.test(line) || (balance && balance.start >= from && balance.start < end)) continue;
    const v = tidy(t.slice(from, end), codes);
    if (v) return v;
    break;
  }
  // Nội dung không nhãn nằm ngay sau số dư trên cùng dòng.
  if (balance) {
    const end = fieldEnd(f, balance.end);
    const rest = f.slice(balance.end, end).replace(/^[\s.,;:-]+/, '');
    if (/[a-z]{2}/.test(rest) && !FIELD_START.test(rest)) return tidy(t.slice(balance.end, end), codes);
  }
  return null;
}

/** Có khớp bắt đầu trong [from, to) không; chạy trên cả văn bản để lookbehind ("người nhận") thấy đủ ngữ cảnh. */
function hasMatch(re: RegExp, text: string, from: number, to: number): boolean {
  re.lastIndex = from;
  const m = re.exec(text);
  return m !== null && m.index < to;
}

function direction(plain: string, amount: Money): BankDirection | null {
  if (amount.sign === '+') return 'in';
  if (amount.sign === '-') return 'out';
  const from = Math.max(0, amount.start - 60), to = amount.start;
  // Mỗi bậc (mạnh rồi yếu): chỉ một phía có từ khoá thì theo phía đó; cả hai phía ⇒ không đoán.
  const tiers: [boolean, boolean][] = [
    [hasMatch(IN_STRONG, plain, from, to) || TO_YOU.test(plain.slice(from, amount.end + 40)), hasMatch(OUT_STRONG, plain, from, to)],
    [hasMatch(IN_WEAK, plain, from, to), hasMatch(OUT_WEAK, plain, from, to)],
  ];
  for (const [i, o] of tiers) {
    if (i !== o) return i ? 'in' : 'out';
    if (i) return null;
  }
  const si = STRONG_IN.test(plain), so = STRONG_OUT.test(plain);
  return si === so ? null : si ? 'in' : 'out';
}

function timestamp(f: string): string | null {
  const found: { at: number; parts: (string | undefined)[] }[] = [];
  const a = DATE_TIME.exec(f), b = TIME_DATE.exec(f), c = ISO_DATE_TIME.exec(f);
  if (a) found.push({ at: a.index, parts: [a[1], a[2], a[3], a[4], a[5], a[6]] });
  if (b) found.push({ at: b.index, parts: [b[4], b[5], b[6], b[1], b[2], b[3]] });
  if (c) found.push({ at: c.index, parts: [c[3], c[2], c[1], c[4], c[5], c[6]] });
  if (found.length === 0) return null;
  const first = found.reduce((best, x) => (x.at < best.at ? x : best));
  const [d, mo, y, h, mi, s] = first.parts.map((p) => Number(p ?? 0));
  const year = y < 100 ? 2000 + y : y;
  const lastDay = new Date(Date.UTC(year, mo, 0)).getUTCDate();
  if (year < 2000 || year > 2099 || mo < 1 || mo > 12 || d < 1 || d > lastDay || h > 23 || mi > 59 || s > 59) return null;
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${year}-${p2(mo)}-${p2(d)}T${p2(h)}:${p2(mi)}:${p2(s)}+07:00`;
}

/** Gọn khoảng trắng ngang và dòng trống liên tiếp, rồi giữ MAX_TEXT ký tự đầu (không cắt đôi cặp surrogate). */
function clip(text: string): string {
  const t = text.replace(/[^\S\n\t]+/g, ' ').replace(/\n\s*\n/g, '\n\n');
  if (t.length <= MAX_TEXT) return t;
  const c = t.charCodeAt(MAX_TEXT - 1);
  return t.slice(0, c >= 0xd800 && c <= 0xdbff ? MAX_TEXT - 1 : MAX_TEXT);
}

// MB gửi xác nhận tại quầy riêng với tin trừ tiền. Không đếm lại số tiền trên xác nhận.
function mbCounterNotice(title: string, body: string): boolean {
  if (title === 'den luot giao dich') return /^moi ban den quay giao dich \d{1,3} de duoc phuc vu[.!]?$/.test(body);
  if (title !== 'rut tien tai quay') return false;
  const notice = /^ban da nhan du (?:\d{1,3}(?:,\d{3})+|\d+) vnd tu tk \d{6,32} tai ([a-z0-9 .,/()-]{1,250}) luc \d{2}:\d{2}:\d{2} ngay \d{2}\/\d{2}\/\d{4}\.?$/.exec(body);
  return !!notice && !/\b(?:gd|ghi co|bao co|tien vao|ghi no|bao no|tien ra|giao dich|vnd)\b/.test(notice[1]);
}

// Cả hộp tin và đối soát đọc cùng phần thân. null là thông báo phục vụ tại quầy.
// Giữ nguyên tin gốc để kiểm tra lại. Chỉ tách số tài khoản của đối tác trong mẫu MB có đủ các trường.
export function bankMessage(payload: Record<string, unknown>): { body: string; transferFrom?: string } | null {
  const body = str(payload.body);
  if (payload.event !== 'notification.received' || str(payload.packageName).trim().toLowerCase() !== 'com.mbmobile'
    || body.length > MAX_TEXT) return { body };
  const title = fold(str(payload.title)).trim();
  const plain = fold(body).trim();
  if (mbCounterNotice(title, plain)) return null;
  if (title !== 'thong bao bien dong so du') return { body };
  const fields = plain.split('|', 6);
  if (fields.length !== 5 || !/^tk \d{1,12}[x*]{2,}\d{3,4}$/.test(fields[0]) || !/^nd:/.test(fields[4])) return { body };
  const change = /^gd: *([+-])(?:\d{1,3}(?:,\d{3})+|\d+)vnd \d\d\/\d\d\/\d\d \d\d:\d\d *$/.exec(fields[1]);
  if (!change || !timestamp(fields[1]) || !/^sd: *(?:\d{1,3}(?:,\d{3})+|\d+)vnd$/.test(fields[2])) return { body };

  // Khoản vào ghi “Từ: tên - số TK”. Mã của bên nhận trên báo nợ đôi khi có thêm một gạch.
  const party = change[1] === '+' ? /^tu: ([a-z. ]{3,100}) - \d{7,18}$/ : /^den: ([a-z. ]{3,100}) - -?\d{5,18}$/;
  const name = party.exec(fields[3])?.[1];
  // “Phi” và “Thanh Toàn” có thể là thành phần họ tên sau khi bỏ dấu.
  if (!name || !/^[a-z]+\.?(?: +[a-z]+\.?)+$/.test(name)
    || /^(?:phi|thanh toan)\b|\b(?:gd|giao dich|vnd|ghi no|bao no|tien ra|thu phi|phi dich vu|phi chuyen)\b/.test(name)) {
    return { body };
  }
  const original = body.split('|');
  if (!/ - -?\d+$/.test(original[3])) return { body };
  original[3] = original[3].replace(/ - -?\d+$/, '');
  const transferFrom = change[1] === '+' ? name.replace(/ +/g, ' ').toUpperCase() : undefined;
  return { body: original.join('|'), transferFrom };
}

/** payload là JSON đã giải mã của một sự kiện. Trả null nếu KHÔNG phải tin biến động số dư. */
export function summarizeBankPayload(payload: Record<string, unknown>): BankSummary | null {
  // Không bao giờ ném, kể cả với payload lạ (Proxy, getter…): lỗi coi như không phải tin biến động.
  try {
    return summarize(payload);
  } catch {
    return null;
  }
}

function summarize(payload: Record<string, unknown>): BankSummary | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const event = str(payload.event), message = bankMessage(payload);
  if (message === null) return null;
  const { body } = message;
  let parts: string[], findBank: () => string | null;
  if (event === 'sms.received') {
    parts = [body];
    findBank = () => bankByAlias(str(payload.sender)) ?? bankByAlias(body.slice(0, 80));
  } else if (event === 'notification.received') {
    parts = [str(payload.title), body];
    findBank = () => bankByPackage(str(payload.packageName)) ?? bankByAlias(str(payload.appName))
      ?? bankByAlias(str(payload.title)) ?? bankByAlias(body.slice(0, 80));
  } else if (event === 'email.received') {
    parts = [str(payload.subject), body];
    findBank = () => bankByDomain(str(payload.from)) ?? bankByAlias(str(payload.from))
      ?? bankByAlias(str(payload.subject)) ?? bankByAlias(body.slice(0, 200));
  } else return null; // gateway.test, heartbeat, sự kiện lạ

  const t = clip(parts.filter((p) => p.trim() !== '').join('\n').normalize('NFC'));
  const f = fold(t);
  const allCodes = confirmationCodes(f);
  const codes = new Set([...otpCodes(f), ...allCodes.values]);
  const regions: Region[] = [], hiddenDetails: Region[] = [];
  const labelled = labelledDescription(t, f, codes, regions, hiddenDetails);
  const hide = (s: string, [a, b]: Region) => s.slice(0, a) + ' '.repeat(b - a) + s.slice(b);
  const plain = regions.reduce(hide, f);
  // Nội dung có OTP có thể bị bỏ hẳn khi rút gọn. Vẫn phải che nó khi chọn đuôi TK.
  const outsideDetails = hiddenDetails.reduce(hide, plain);
  const auth = hiddenDetails.length || regions.length ? confirmationCodes(outsideDetails) : allCodes;
  if (auth.pending || excludedTransfer(outsideDetails)) return null;

  const money = scanMoney(balanceText(f, 'money'));
  const balance = money.find((c) => c.balance);
  const strongTx = STRONG_TX.test(plain);
  const context = balance !== undefined || strongTx || hasAccountSignal(accountText(f) ?? '');
  const amount = pickAmount(money, regions, context);
  if (!amount) return null;
  if (OTP_RE.test(f) && !amount.sign && !balance && !strongTx) return null;
  if (PROMO_RE.test(plain) && !context) return null;

  const accountSource = accountText(outsideDetails);
  // Tiêu đề chung "Biến động số dư" có thể đi cùng quảng cáo. Chỉ xét dấu hiệu ngoài lời nhắn.
  if (OFFER_RE.test(outsideDetails) && !balance && !hasAccountSignal(accountSource ?? '') &&
    !STRONG_IN.test(outsideDetails) && !STRONG_OUT.test(outsideDetails)) return null;
  const flow = direction(plain, amount);
  return {
    direction: flow,
    amount: amount.value,
    balance: balance ? (balance.sign === '-' ? -balance.value : balance.value) : null,
    account: accountSource === null ? null : findAccount(accountSource, flow, allCodes.values, money),
    description: OTP_RE.test(f) || PIN_VALUE.test(f)
      ? safeDescription(labelled, allCodes.values)
      : labelled ?? fallbackDescription(t, f, amount, balance, codes),
    bank: findBank(),
    transactedAt: timestamp(f),
  };
}
