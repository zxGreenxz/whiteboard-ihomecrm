import { describe, expect, it } from 'vitest';
import {
  addSection,
  movePage,
  moveSection,
  projectMenu,
  resolveMenuLayout,
  type MenuGroupDef,
  type MenuLayout,
} from '../sidebarMenuLayout';
import { buildRows, planDrop, withoutConcealed } from '../sidebarMenuRows';

const page = (href: string) => ({ href, title: href });
const DEFAULTS: MenuGroupDef[] = [
  { id: 'a', label: 'A', items: [page('/tin')] },
  { id: 'trong', label: 'TRỐNG', items: [] },
  {
    id: 'b',
    label: 'B',
    items: [
      { id: 'khach', title: 'Khách', items: [page('/coc'), page('/khach')] },
      { id: 'tien', title: 'Tiền', items: [page('/thu')] },
      page('/mang'),
    ],
  },
];
const base = () => resolveMenuLayout(DEFAULTS, null);
const rowsOf = (layout: MenuLayout, open: string[]) =>
  buildRows(projectMenu(layout, DEFAULTS, () => true), (id) => open.includes(id));

/** Thả rồi viết gọn menu ra chữ. */
const dropped = (active: string, over: string, ratio: number, open: string[] = ['khach', 'tien'], layout = base()) => {
  const plan = planDrop(rowsOf(layout, open), active, over, ratio);
  if (!plan) return null;
  const next = plan.move === 'page'
    ? movePage(layout, active.slice(2), plan.to, plan.place)
    : moveSection(layout, active.slice(2), plan.groupId, plan.place);
  const text = next.groups
    .map((g) => `${g.id}: ${g.entries.map((e) => (e.kind === 'page' ? e.href : `${e.id}[${e.pages.join(' ')}]`)).join(' ')}`.trim())
    .join(' | ');
  return { menu: next.hidden.length ? `${text} | ẩn: ${next.hidden.join(' ')}` : text, mark: plan.mark };
};

describe('danh sách hàng', () => {
  it('mục chính đang gập thì không có hàng con; đang mở mà trống thì có ô mời thả', () => {
    const own = addSection(base(), 'b', 'c-1', 'Của tôi');
    expect(rowsOf(own, ['c-1', 'tien']).map((row) => row.key)).toEqual([
      'g:a', 'p:/tin', 'ge:a', 'g:trong', 'ge:trong',
      'g:b', 's:c-1', 'se:c-1', 's:khach', 's:tien', 'p:/thu', 'p:/mang', 'ge:b',
      'hidden', 'hidden-empty',
    ]);
  });

  it('mục và nhóm bị che không sinh hàng nào', () => {
    const view = withoutConcealed(projectMenu(base(), DEFAULTS, () => true), new Set(['tien', 'group:a']));
    const keys = buildRows(view, () => true).map((row) => row.key);
    expect(keys).not.toContain('s:tien');
    expect(keys).not.toContain('g:a');
    expect(keys).toContain('s:khach');
  });
});

describe('thả một trang', () => {
  it('nửa trên / nửa dưới của trang khác ⇒ trước / sau trang đó, trong đúng mục chính của nó', () => {
    expect(dropped('p:/mang', 'p:/khach', 0.2)).toEqual({
      menu: 'a: /tin | trong: | b: khach[/coc /mang /khach] tien[/thu]',
      mark: { key: 'p:/khach', mode: 'before', child: true },
    });
    expect(dropped('p:/mang', 'p:/khach', 0.8)?.menu).toBe('a: /tin | trong: | b: khach[/coc /khach /mang] tien[/thu]');
    expect(dropped('p:/coc', 'p:/tin', 0.8)?.menu).toBe('a: /tin /coc | trong: | b: khach[/khach] tien[/thu] /mang');
  });

  it('lên đầu hàng mục chính ⇒ đứng riêng phía trên nó; phần còn lại ⇒ vào trong', () => {
    expect(dropped('p:/mang', 's:tien', 0.1)).toMatchObject({
      menu: 'a: /tin | trong: | b: khach[/coc /khach] /mang tien[/thu]',
      mark: { mode: 'before', child: false },
    });
    // Đang gập: vào cuối. Đang mở: vào đầu, ngay dưới con trỏ.
    expect(dropped('p:/mang', 's:tien', 0.6, ['khach'])).toMatchObject({
      menu: 'a: /tin | trong: | b: khach[/coc /khach] tien[/thu /mang]',
      mark: { key: 's:tien', mode: 'into' },
    });
    expect(dropped('p:/mang', 's:khach', 0.6)?.menu).toBe('a: /tin | trong: | b: khach[/mang /coc /khach] tien[/thu]');
  });

  it('nhãn nhóm ⇒ đầu nhóm; mép dưới ⇒ cuối nhóm; nhóm trống nhận được', () => {
    expect(dropped('p:/thu', 'g:b', 0.5)?.menu).toBe('a: /tin | trong: | b: /thu khach[/coc /khach] tien[] /mang');
    expect(dropped('p:/thu', 'ge:b', 0.5)?.menu).toBe('a: /tin | trong: | b: khach[/coc /khach] tien[] /mang /thu');
    expect(dropped('p:/thu', 'ge:trong', 0.5)?.menu).toBe('a: /tin | trong: /thu | b: khach[/coc /khach] tien[] /mang');
  });

  it('vào chỗ «Đang ẩn» và kéo ngược ra', () => {
    expect(dropped('p:/thu', 'hidden-empty', 0.5)?.menu).toBe('a: /tin | trong: | b: khach[/coc /khach] tien[] /mang | ẩn: /thu');
    const hidden = movePage(base(), '/thu', { in: 'hidden' });
    expect(dropped('p:/thu', 'p:/coc', 0.9, ['khach'], hidden)?.menu).toBe('a: /tin | trong: | b: khach[/coc /thu /khach] tien[] /mang');
  });

  it('thả lên chính nó hoặc hàng không còn ⇒ không làm gì', () => {
    expect(dropped('p:/thu', 'p:/thu', 0.5, ['tien'])).toBeNull();
    expect(dropped('p:/thu', 'p:/khong-co', 0.5, ['tien'])).toBeNull();
  });
});

describe('thả một mục chính', () => {
  it('không bao giờ chui vào mục chính khác: nằm trước hoặc sau cả khối', () => {
    expect(dropped('s:tien', 's:khach', 0.9, [])?.menu).toBe('a: /tin | trong: | b: khach[/coc /khach] tien[/thu] /mang');
    expect(dropped('s:tien', 's:khach', 0.1, [])?.menu).toBe('a: /tin | trong: | b: tien[/thu] khach[/coc /khach] /mang');
    expect(dropped('s:tien', 'p:/coc', 0.2)?.menu).toBe('a: /tin | trong: | b: tien[/thu] khach[/coc /khach] /mang');
    // Vạch báo nằm dưới trang cuối của khối đang mở, đúng nơi nó sẽ đứng.
    expect(dropped('s:tien', 'p:/khach', 0.9)?.mark).toEqual({ key: 'p:/khach', mode: 'after', child: false });
  });

  it('sang nhóm khác, quanh trang đứng riêng; không vào chỗ «Đang ẩn»', () => {
    expect(dropped('s:tien', 'p:/tin', 0.1)?.menu).toBe('a: tien[/thu] /tin | trong: | b: khach[/coc /khach] /mang');
    expect(dropped('s:tien', 'ge:trong', 0.5)?.menu).toBe('a: /tin | trong: tien[/thu] | b: khach[/coc /khach] /mang');
    expect(dropped('s:tien', 'hidden', 0.5)).toBeNull();
    expect(dropped('s:tien', 'hidden-empty', 0.5)).toBeNull();
  });
});
