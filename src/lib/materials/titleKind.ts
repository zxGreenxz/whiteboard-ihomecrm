// Tên phiếu là món, là tiền công, hay chỉ là tên người / cửa hàng nhận tiền.
import { foldMaterialText } from './words';

export type TitleKind = 'items' | 'service' | 'payee';

const SERVICE_START = /^(?:tien cong|cong tho|phi|ship|van chuyen|tien van chuyen|tien cf|tien ca phe|ca phe|tien ship)(?:\s|$)/u;
const PAYEE_START = /^(?:cty|cong ty|cua hang|sieu thi|tiem|shop|store|official)(?:\s|$)/u;
const PAYEE_END = /(?:^|\s)(?:shop|store|official)$/u;
const SURNAMES = new Set('nguyen tran le pham huynh hoang phan vu vo dang bui do ngo duong ly truong mai cao lam'.split(' '));

/** Họ thường gặp, 2 đến 5 chữ, chữ nào cũng viết hoa: «NGUYEN VAN AN», «Hoàng Minh Châu». */
function looksLikePerson(title: string): boolean {
  const parts = title.trim().split(/\s+/u);
  if (parts.length < 2 || parts.length > 5 || !SURNAMES.has(foldMaterialText(parts[0]))) return false;
  return parts.every(part => part === part.toUpperCase() || /^\p{Lu}[\p{L}\p{M}'-]*$/u.test(part));
}

/** Phân loại tên phiếu trước khi dựng dòng vật tư. */
export function titleKind(title: string): TitleKind {
  const folded = foldMaterialText(title);
  if (SERVICE_START.test(folded)) return 'service';
  return PAYEE_START.test(folded) || PAYEE_END.test(folded) || looksLikePerson(title) ? 'payee' : 'items';
}
