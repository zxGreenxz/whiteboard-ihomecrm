// =============================================================================
// Tên file cho GET /file?key=…&dl=1&name=… — header Content-Disposition: attachment.
//
// Nút «Tải ảnh» của trang công khai trỏ thẳng tới Worker: thẻ <a download> bị trình duyệt bỏ qua khi khác origin, nên
// chỉ header attachment mới buộc tải về (thay vì mở ảnh). `name` là chữ do client gửi (thường là tên toà / phòng, có dấu
// tiếng Việt) ⇒ coi như dữ liệu không tin cậy: bỏ ký tự điều khiển và ký tự làm hỏng header / tên file, giới hạn độ dài,
// đuôi file theo Content-Type thật của object (không theo chữ client gửi).
//   filename="…"           bản ASCII cho trình duyệt cũ (bỏ dấu, ký tự lạ thành _);
//   filename*=UTF-8''…     bản đầy đủ có dấu (RFC 6266 / RFC 8187), trình duyệt hiện hành ưu tiên bản này.
// =============================================================================

/** Số ký tự tối đa của phần tên (chưa tính đuôi). */
export const MAX_DOWNLOAD_NAME_CHARS = 100;

const EXT_BY_TYPE: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
};
// Đuôi media client hay gửi kèm tên: bỏ để không ra «anh.jpg.png».
const MEDIA_EXT = /\.(?:jpe?g|png|webp|gif|mp4)$/i;

/** Bỏ ký tự điều khiển, / \ " ` và ký tự cấm trong tên file Windows; gộp khoảng trắng; bỏ dấu chấm/khoảng trắng hai đầu. */
function cleanName(raw: string): string {
  // U+2028/U+2029 thuộc \s nên bước gộp khoảng trắng bên dưới đã xử lý.
  return raw
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex -- cố ý bắt ký tự điều khiển (CR/LF/NUL…) để không chèn được header
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[/\\"`<>:*?|]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '');
}

/** Cắt theo code point (không cắt đôi cặp surrogate). */
function truncate(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length > max ? chars.slice(0, max).join('').replace(/[\s.]+$/g, '') : value;
}

/** Bản ASCII: bỏ dấu tiếng Việt (đ → d), ký tự ngoài [A-Za-z0-9 ._()-] thành _. */
function asciiFallback(value: string): string {
  const ascii = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^A-Za-z0-9 ._()-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[\s._]+|[\s._]+$/g, '');
  return ascii;
}

/** RFC 8187 value-chars: encodeURIComponent còn để lại ' ( ) * ! ⇒ mã hoá nốt. */
function encodeRfc8187(value: string): string {
  return encodeURIComponent(value).replace(/['()*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * Header Content-Disposition cho tải về. `name` rỗng/không còn ký tự hợp lệ ⇒ lấy tên object trong key (bỏ đuôi), rồi «anh».
 * Đuôi theo Content-Type; loại không biết ⇒ giữ đuôi của key nếu là đuôi media đã biết, không thì không thêm đuôi.
 */
export function attachmentDisposition(name: string | null | undefined, contentType: string, key: string): string {
  const type = contentType.split(';')[0].trim().toLowerCase();
  const keyBase = key.split('/').pop() ?? '';
  const keyExt = MEDIA_EXT.exec(keyBase)?.[0].slice(1).toLowerCase().replace('jpeg', 'jpg') ?? '';
  const ext = EXT_BY_TYPE[type] ?? keyExt;
  const fromName = truncate(cleanName(String(name ?? '')).replace(MEDIA_EXT, '').replace(/[\s.]+$/g, ''), MAX_DOWNLOAD_NAME_CHARS);
  const fromKey = truncate(cleanName(keyBase.replace(MEDIA_EXT, '')), MAX_DOWNLOAD_NAME_CHARS);
  const base = fromName || fromKey || 'anh';
  const withExt = (stem: string) => (ext ? `${stem}.${ext}` : stem);
  const ascii = asciiFallback(base) || 'anh';
  return `attachment; filename="${withExt(ascii)}"; filename*=UTF-8''${encodeRfc8187(withExt(base))}`;
}
