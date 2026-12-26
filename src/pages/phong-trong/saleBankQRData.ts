import { createOcrScanner } from '@/lib/ocr/client';
import { foldOcr, type OcrLine } from '@/lib/ocr/parser';
import { createQrScanner } from '@/lib/qr/client';
import { RECIPIENT_BANKS } from '@/lib/vietqrDeeplink';

export type BankQRData = { bank: string; account: string; holder?: string };

// VietQR NAPAS 247. Mỗi trường có ID và độ dài hai chữ số. Không nhận trường lặp.
function fields(text: string) {
  const result = new Map<string, string>();
  for (let i = 0; i < text.length;) {
    const header = text.slice(i, i + 4);
    if (!/^\d{4}$/.test(header)) return;
    const id = header.slice(0, 2);
    const length = Number(header.slice(2));
    i += 4;
    if (!length || i + length > text.length || result.has(id)) return;
    result.set(id, text.slice(i, i + length));
    i += length;
  }
  return result;
}

// CRC-16/CCITT-FALSE tính đến hết tiêu đề 6304, không gồm bốn chữ số hex cuối.
function validChecksum(text: string) {
  if (text.length > 2048 || !/6304[\da-f]{4}$/i.test(text)) return false;
  let crc = 0xffff;
  for (const byte of new TextEncoder().encode(text.slice(0, -4))) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ ((crc & 0x8000) ? 0x1021 : 0)) & 0xffff;
  }
  return crc === Number.parseInt(text.slice(-4), 16);
}

function cleanName(input: string) {
  const name = input.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (name.length > 100 || !/^\p{L}+(?:[ '-]\p{L}+)+$/u.test(name)) return;
  if (/BANK|VIETQR|NAPAS|TAI KHOAN|NGAN HANG|CHUYEN KHOAN|QUET MA|NGUOI NHAN/.test(foldOcr(name))) return;
  return name;
}

export function readVietQR(text: string): BankQRData | undefined {
  if (!text.startsWith('000201') || !validChecksum(text)) return;
  const root = fields(text);
  if (root?.get('58') !== 'VN' || root.get('53') !== '704' || root.get('63') !== text.slice(-4)) return;
  const payment = fields(root.get('38') ?? '');
  // Chỉ nhận chuyển đến tài khoản. Không điền số thẻ, số tiền hay nội dung chuyển khoản.
  if (payment?.get('00') !== 'A000000727' || payment.get('02') !== 'QRIBFTTA') return;
  const receiver = fields(payment.get('01') ?? '');
  const account = receiver?.get('01');
  const bank = RECIPIENT_BANKS.find(item => item.bin === receiver?.get('00'))?.shortName;
  if (!bank || !account || !/^\d{4,30}$/.test(account)) return;
  const holder = cleanName(root.get('59') ?? '');
  return holder ? { bank, account, holder } : { bank, account };
}

// Nhiều mã chỉ có ngân hàng và STK. Không đoán tên từ logo, nội dung CK hay một dòng in hoa.
export function printedHolder(lines: OcrLine[]) {
  const names = new Set<string>();
  for (const line of lines) {
    if (line.truncated || line.reverse || !(line.confidence >= 0.95)) continue;
    const text = line.text.normalize('NFC').trim();
    const prefix = /^(?:(?:TEN\s+)?(?:CHU TAI KHOAN|CHU TK|NGUOI NHAN|NGUOI THU HUONG)|TEN TAI KHOAN|ACCOUNT HOLDER|BENEFICIARY NAME)(?:\s*[:-]\s*|\s+)/.exec(foldOcr(text));
    if (!prefix) continue;
    const holder = cleanName(text.slice(prefix[0].length));
    if (holder) names.add(holder);
  }
  return names.size === 1 ? [...names][0] : undefined;
}

export async function scanBankQR(file: File, signal: AbortSignal, onName: () => void) {
  const qr = createQrScanner();
  let data: BankQRData | undefined;
  try {
    const scan = await qr.scan(file, { mode: 'image', budgetMs: 3500, signal });
    if (scan.status !== 'decoded' || scan.candidates.length !== 1) return;
    data = readVietQR(scan.candidates[0].text);
  } finally {
    qr.dispose();
  }
  if (!data || data.holder || signal.aborted) return data;
  onName();
  const ocr = createOcrScanner({ initTimeoutMs: 12000, processingTimeoutMs: 8000 });
  try {
    const result = await ocr.readText(file, { signal });
    const holder = result.status === 'lines' ? printedHolder(result.lines) : undefined;
    if (holder) data.holder = holder;
  } catch {
    // Máy không chạy được OCR vẫn giữ cặp ngân hàng và số tài khoản đọc trực tiếp từ QR.
    return data;
  } finally {
    ocr.dispose();
  }
  return data;
}
