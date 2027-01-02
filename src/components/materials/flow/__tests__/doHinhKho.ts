// Đo hình qua lớp CSS cho các bài nghiệm thu giao diện kho vật tư: jsdom không dàn trang nên chỉ xem được cách lồng thẻ và lớp.
import { within } from '@testing-library/react';

export const lop = (o: Element | null | undefined): string => ` ${o?.getAttribute('class') ?? ''} `;
export const coLop = (o: Element | null | undefined, mau: RegExp): boolean => mau.test(lop(o));
/** Chữ của một khối, gộp khoảng trắng. */
export const chu = (o: Element | null | undefined): string => (o?.textContent ?? '').replace(/\s+/g, ' ').trim();
export const soLan = (o: Element, mau: RegExp): number => (chu(o).match(new RegExp(mau, 'g')) ?? []).length;
export const nut = (khung: HTMLElement, ten: string | RegExp): HTMLButtonElement => within(khung).getByRole('button', { name: ten }) as HTMLButtonElement;
export const truoc = (a: Element, b: Element): boolean => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

/** Các thẻ cha của `o`, từ gần tới xa, dừng ở `toi` (gồm cả `toi`). */
export const cacCha = (o: Element, toi: Element): Element[] => {
  const cha: Element[] = [];
  for (let x = o.parentElement; x; x = x.parentElement) {
    cha.push(x);
    if (x === toi) return cha;
  }
  throw new Error('không nằm trong khung');
};
/** Thẻ nhỏ nhất chứa cả hai. */
export const chaChung = (a: Element, b: Element): Element => {
  for (let cha = a.parentElement; cha; cha = cha.parentElement) if (cha.contains(b)) return cha;
  throw new Error('không có cha chung');
};

const CAO_40 = /\s((min-)?h-(10|11|12|14|16|20)|size-(10|11|12|14|16)|(min-)?h-\[(4[0-9]|5[0-9]|6[0-9])px\])\s/;
/** Nút, ô nhập thấp hơn 40 px (ô tích nằm trong nhãn thì bỏ qua). */
export const oThap = (khung: HTMLElement): string[] => [...khung.querySelectorAll('button, input:not([type=hidden]), select')]
  .filter(o => o.getAttribute('aria-hidden') !== 'true' && o.getAttribute('role') !== 'checkbox' && !/^(Close|Đóng)$/.test(chu(o)) && !coLop(o, CAO_40))
  .map(o => `${o.tagName.toLowerCase()} «${o.getAttribute('aria-label') ?? chu(o)}»: ${lop(o).trim().slice(0, 90)}`);

/** Hàng ngang thật trên điện thoại: flex, không xếp dọc, không đảo. */
export const hangNgang = (o: Element): boolean => coLop(o, /\s(inline-)?flex\s/) && !coLop(o, /\sflex-col(-reverse)?\s/);
/** Ô nằm trong khung rộng cố định, không co. */
export const rongCoDinh = (o: Element, toi: Element): boolean => cacCha(o, toi).some(cha => coLop(cha, /\sw-(28|32|36|40)\s/) && coLop(cha, /\sshrink-0\s/));
