// Tin «Chia sẻ» một phòng gửi khách (Zalo, tin nhắn). Ra NGOÀI công ty nên chỉ dùng dữ liệu công khai: dòng «Tình trạng»
// lấy saleFact.label (nhãn công khai — phòng giữ bằng cọc chỉ ghi «Đang giữ chỗ»), không bao giờ đọc depositHold (tên
// người cọc, mã phiếu), exitHold hay ghi chú nội bộ. Tách khỏi PhongTrongSheet.tsx (Sale đợt 3, 26/11/2026) để test được.
// Thưởng, hoa hồng gõ lẫn trong ô «Khuyến mãi» không vào tin (chủ chốt 06/12/2026: thưởng sale chỉ sale thấy). Ô được tách
// bằng `sale-link/saleNote.ts`, bộ tách tin chép của trang link đang dùng; khác trang link ở chỗ ô không có phần của sale
// thì giữ nguyên chữ đã gõ như trước. «Chính sách sale» của phòng khách pass (khách đang ở chia cho sale) cũng là phần của
// sale: chỉ hiện cho sale trên màn (danh sách, ngăn chi tiết), không vào tin, như `salePay` của trang link («Khách đang ở chia»).
// Ô đó (form ghi «Chính sách sale (của khách)», gợi ý «Giảm khách 500k tháng đầu hoặc thưởng sale 500k») có thể có ưu đãi
// của khách, nên có chữ của khách thì nhắc người gửi tự ghi thêm; không tách câu gửi đi vì ô vốn là phần của sale.
import { STATUS_META, fmtPrice, genInfoLines, type Building, type Room } from './sampleData';
import { readSaleNote } from './sale-link/saleNote';

/** Rút gọn địa chỉ gửi khách: số nhà "102/30…"/"331/70/101G…" -> giữ phần trước "/" đầu ("102","331");
 *  bỏ đuôi tỉnh/thành "… Hồ Chí Minh" / "TP.HCM" / "HCM". */
function shortAddr(addr: string): string {
  const s = addr.replace(/^(\d+)\/\S*/, "$1");
  const parts = s.split(",").map((p) => p.trim()).filter(Boolean);
  const isCity = (p: string) =>
    /^(thành phố\s+)?hồ chí minh$/i.test(p) || /^tp\.?\s*hcm$/i.test(p) || /^hcm$/i.test(p);
  while (parts.length && isCity(parts[parts.length - 1] ?? "")) parts.pop();
  return parts.join(", ");
}

/** Chữ dành cho khách: `FOR_CUSTOMER` của `sale-link/saleNote.ts` (trừ «hỗ trợ xăng», «hỗ trợ sale» là của sale), cộng
 *  dấu hiệu của giá («giá», «còn 3…», «3tr5»). Câu bị xếp vào phần của sale mà có chữ này («Giảm 200k suốt HĐ thưởng
 *  sale 500k» gõ liền một câu, «Big sale giảm 300k», «Sale 3tr5 cho HĐ tới 31/8») thì ưu đãi của khách rơi theo câu đó.
 *  Nhắc thừa («Thưởng sale 1tr5») chỉ làm người gửi xem lại ô, nhắc thiếu thì khách mất ưu đãi. */
const CUSTOMER_WORDS = /giảm|tặng|miễn\s*phí|free|ưu\s*đãi|khuyến\s*mãi|hỗ\s*trợ(?!\s*(?:tiền\s*)?xăng|\s*sale)|giá|còn\s*\d|\d\s*tr\s?\d/iu;

/** Dòng «Khuyến mãi» gửi khách. Ô `sale_note` hay gõ chung ưu đãi của khách với thưởng của sale («Flash Sale giảm còn
 *  3Tr8 cho HĐ tới 31/8 + Thưởng Sale 500K»). Ô có phần của sale (`bonus`, tách theo từng câu) thì chỉ gửi phần
 *  `toCustomer` như tin chép của trang link: giá ưu đãi đọc chắc được. Ô không có phần của sale giữ nguyên chữ đã gõ.
 *  `leftOut`: có chữ của khách không vào tin. Gồm điều kiện `offerLeftOut` của trang link, cộng câu nằm trong phần của
 *  sale mà có chữ dành cho khách (`offerLeftOut` không thấy ca này). */
function customerPromo(r: Room): { text: string; droppedBonus: boolean; leftOut: boolean } {
  const note = r.saleNote?.trim() ?? "";
  const { deal, promo, bonus, toCustomer } = readSaleNote(note, r.price);
  if (!bonus) return { text: note, droppedBonus: false, leftOut: false };
  const dealLine = toCustomer.deal ? `Hợp đồng tới ${toCustomer.deal.until} còn ${fmtPrice(toCustomer.deal.price)} triệu/tháng` : "";
  return {
    text: [dealLine, toCustomer.promo].filter(Boolean).join(", "),
    droppedBonus: true,
    leftOut: deal !== toCustomer.deal || promo !== toCustomer.promo || CUSTOMER_WORDS.test(bonus),
  };
}

/** Lời nhắc cho người gửi khi tin đã bỏ phần của sale (trong ô Khuyến mãi, hay «Chính sách sale» của phòng khách pass);
 *  rỗng khi tin không bỏ gì. */
export function promoNotice(r: Room): string {
  const { droppedBonus, leftOut } = customerPromo(r);
  const passPolicy = r.status === "pass" ? r.passSalePolicy?.normalize("NFC").trim() ?? "" : ""; // NFC như readSaleNote
  if (!droppedBonus && !passPolicy) return "";
  return leftOut || CUSTOMER_WORDS.test(passPolicy)
    ? "Tin gửi khách đã bỏ thưởng sale, ưu đãi còn thiếu bạn tự ghi thêm"
    : "Tin gửi khách đã bỏ thưởng sale";
}

export function buildShareText(r: Room, building?: Building): string {
  const isPass = r.status === "pass";
  const promo = customerPromo(r).text;
  return [
    `🏠 ${r.buildingName} — Phòng ${r.code}${r.type ? ` · ${r.type}` : ""}`,
    ...(r.price > 0 ? [`• Giá: ${fmtPrice(r.price)} triệu/tháng`] : []),
    isPass
      ? (r.passContactManager
          ? `• Tình trạng: Khách pass phòng — Liên hệ quản lý`
          : `• Tình trạng: Khách pass phòng${r.passContactPhone ? " — LH " + r.passContactPhone + (r.passContactName ? " (" + r.passContactName + ")" : "") : ""}`)
      : `• Tình trạng: ${r.saleFact?.label || STATUS_META[r.status].label}`,
    `• Nội thất: ${r.amenities.join(", ")}`,
    ...(isPass && r.passAvailDate ? [`• Dự kiến trống từ: ${r.passAvailDate}`] : []),
    ...(promo ? [`• Khuyến mãi: ${promo}`] : []),
    `• Địa chỉ: ${shortAddr(r.buildingAddr)}`,
    ...(genInfoLines(building).length ? ['', '📋 Thông tin chung:'] : []),
    ...genInfoLines(building).map((t) => `• ${t}`),
  ].join("\n");
}
