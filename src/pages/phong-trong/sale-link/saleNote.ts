/**
 * Ô «Khuyến mãi» của phòng (rooms.sale_note) đang gõ chung một dòng cả ưu đãi của khách lẫn thưởng của sale, vd
 * «Flash Sale giảm còn 3Tr2 cho HĐ tới 30/6 + Thưởng Sale 200K». Tách ra để phần thưởng không lọt vào tin gửi khách.
 * Gõ tự do nên luật nghiêng về giữ lại: câu không chắc là của ai thì sale đọc trên trang rồi tự nhắn, tin chép sẵn không có.
 */
export interface SaleNote {
  /** Chỉ có khi cả câu đúng mẫu «giảm còn … cho hợp đồng tới …»; lệch mẫu thì để nguyên chữ ở `promo`. */
  deal: { price: number; until: string } | null;
  /** Chữ còn lại về ưu đãi và điều kiện của khách, đúng như đã gõ, để sale đọc trên trang. */
  promo: string;
  /** Phần của sale: không bao giờ đưa vào tin gửi khách. */
  bonus: string;
  /**
   * Ưu đãi được đưa vào tin gửi khách. Còn câu không rõ («cọc 2 tháng», «áp dụng HĐ 12 tháng») thì không đưa gì, để khỏi
   * hứa với khách mà thiếu điều kiện. Ô có nhắc phần của sale thì chỉ đưa `deal`.
   */
  toCustomer: { deal: SaleNote['deal']; promo: string };
}

// Dấu phẩy và dấu cộng đứng trước chữ số («1,5tr», «1+1») không ngăn ý, trừ dấu cộng trước một số tiền («+ 200K cho sale»).
// Không dùng lookbehind: iPhone cũ đọc là lỗi cú pháp.
const CLAUSE_END = /\r?\n|[;•|]|\s[-–—]\s|\.(?=\s|$)|,(?!\d)|\+(?!\s*\d)|\+(?=\s*\d[\d.,]*\s*(?:k|tr|triệu|nghìn|ngàn|đ)(?!\p{L}))/iu;
const FOR_SALE = /th[ưu][ởo]ng|hoa\s*h[ồo]ng|bonus|m[ôo]i\s*gi[ớo]i|c[ộo]ng\s*t[áa]c\s*vi[êe]n|dẫn\s*khách|người\s*dẫn|(?:tiền|hỗ\s*trợ)\s*xăng|xăng\s*xe|chia\s*(?:sale|\d+\s*[%/-])|(?:^|[^\p{L}])(?:hh|mg|hhmg|com|ctv|tip|sales?)(?!\p{L})/iu;
/** Trong ô «Khuyến mãi», mấy chữ này đi với số tiền là nói với sale; không có số tiền thì chưa rõ («chốt trước 31/12»). */
const FOR_SALE_IN_NOTE = /giới\s*thiệu|anh\s*em|chốt|(?:^|[^\p{L}])ace(?!\p{L})/iu;
/** «Flash Sale», «Sale sốc» là tên đợt giảm giá, không phải người bán. */
const PROMO_NAME = /flash\s*sale|sale\s*(?:off|sốc)/giu;
const FOR_CUSTOMER = /giảm|tặng|miễn\s*phí|free|ưu\s*đãi|khuyến\s*mãi|hỗ\s*trợ/iu;
const PRICE = String.raw`\d+(?:[.,]\d+)?\s*tr(?:iệu)?\s?\d{0,3}|\d{1,3}[.,]\d{3}[.,]\d{3}\s*đ?|\d{4,5}\s*k`;
const DEAL = new RegExp(
  String.raw`^(?:(?:flash\s*sale|khuyến\s*mãi|ưu\s*đãi|giảm|giá|chỉ|sale)[\s:]*)*còn\s+(${PRICE})(?:\s*/\s*tháng)?\s*(?:cho|với|khi\s+ký|nếu\s+ký)?\s*(?:hđ|hợp\s*đồng)\s*(?:tới|đến|hết)?\s*(\d{1,2}/\d{1,2}(?:/\d{2,4})?)$`,
  'iu',
);

/** Câu có nhắc thưởng, hoa hồng hoặc người bán. */
export const mentionsSalePay = (text: string): boolean => FOR_SALE.test(text.normalize('NFC').replace(PROMO_NAME, ' '));

const sentence = (clauses: string[]) => clauses.join(', ').replace(/:,\s/g, ': ');

/** «3Tr2», «3,2 triệu», «3.200.000đ», «3200k» → triệu đồng. */
function readPrice(text: string): number | null {
  const short = /^(\d+)(?:[.,](\d+))?\s*tr(?:iệu)?\s?(\d{1,3})?$/iu.exec(text);
  if (short) {
    const [, whole, decimal, tail] = short;
    if (decimal && tail) return null;
    return Number(`${whole}.${decimal ?? tail ?? 0}`);
  }
  const full = /^(\d{1,3})[.,](\d{3})[.,]\d{3}\s*đ?$/iu.exec(text);
  if (full) return Number(`${full[1]}.${full[2]}`);
  const thousands = /^(\d{4,5})\s*k$/i.exec(text);
  return thousands ? Number(thousands[1]) / 1000 : null;
}

function readDeal(clause: string, listed: number): SaleNote['deal'] {
  const found = DEAL.exec(clause);
  const price = found?.[1] ? readPrice(found[1].trim()) : null;
  // Giá đọc ra phải thấp hơn giá đăng và không vô lý; ngoài khoảng đó thì coi như chưa đọc được.
  if (!price || !found?.[2] || price >= listed || price < listed / 2) return null;
  return { price, until: found[2] };
}

const MONEY = /\d\s*(?:k|tr|triệu|nghìn|ngàn|đ|%)(?!\p{L})/iu;
/** Có số tiền nhưng là nói với khách. «Giảm còn 40%» là giảm hoa hồng. */
const ABOUT_CUSTOMER = /giảm(?!\s*còn\s*\d+\s*%)|cọc|(?:tặng|cho)\s+khách/iu;

/** `listed`: giá đang đăng của phòng, tính bằng triệu. */
export function readSaleNote(note: string | null | undefined, listed: number): SaleNote {
  const clauses = (note ?? '').normalize('NFC').split(CLAUSE_END).map((clause) => clause.replace(/^[-–—*+\s]+/, '').trim()).filter(Boolean);
  let deal: SaleNote['deal'] = null;
  let saleSoFar = false;
  const read = clauses.flatMap((clause) => {
    const found: SaleNote['deal'] = deal ? null : readDeal(clause, listed);
    if (found) { deal = found; return []; }
    // Sau chỗ nhắc phần của sale mà còn số tiền là nói tiếp phần đó: «Thưởng sale 200K HĐ 6 tháng, 500K HĐ 12 tháng».
    const forSale = mentionsSalePay(clause) || ((saleSoFar || FOR_SALE_IN_NOTE.test(clause)) && MONEY.test(clause) && !ABOUT_CUSTOMER.test(clause));
    saleSoFar ||= forSale;
    return [{ clause, forSale }];
  });
  const isOffer = (clause: string) => FOR_CUSTOMER.test(clause) && (!FOR_SALE_IN_NOTE.test(clause) || /giảm/iu.test(clause));
  // Cả ô không có gì cho khách thì chữ đứng trước cũng là của sale: «500K HĐ 12 tháng, 200K HĐ 6 tháng thưởng sale».
  const allForSale = saleSoFar && !deal && !read.some(({ clause, forSale }) => !forSale && isOffer(clause));
  const promo = read.filter(({ forSale }) => !forSale && !allForSale).map(({ clause }) => clause);
  const clear = promo.every(isOffer);
  return {
    deal, promo: sentence(promo), bonus: sentence(read.filter(({ forSale }) => forSale || allForSale).map(({ clause }) => clause)),
    toCustomer: { deal: clear ? deal : null, promo: clear && !saleSoFar ? sentence(promo) : '' },
  };
}

/** «Thưởng Sale 200K» → 200000; câu viết kiểu khác thì null, chỗ gọi in nguyên chữ. */
export function bonusAmount(bonus: string): number | null {
  const found = /^thưởng(?:\s+thêm)?(?:\s+cho)?(?:\s+sale)?\s*:?\s*(\d+(?:[.,]\d+)?)\s*(k|nghìn|ngàn|tr|triệu)$/iu.exec(bonus.normalize('NFC').trim());
  if (!found?.[1] || !found[2]) return null;
  return Math.round(Number(found[1].replace(',', '.')) * (/^tr/i.test(found[2]) ? 1_000_000 : 1_000));
}
