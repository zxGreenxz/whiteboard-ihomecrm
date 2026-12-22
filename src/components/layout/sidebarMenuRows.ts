/* Chế độ «Sắp xếp menu»: danh sách hàng và luật thả. Thuần tính toán, không React.

   Mọi hàng (nhãn nhóm, mục chính, mục phụ, chỗ ẩn) nằm chung một danh sách phẳng.
   Nhờ vậy một hàng đổi chỗ vẫn là chính nó: không mất tiêu điểm bàn phím, và chỗ
   thả chỉ phụ thuộc «đang ở trên hàng nào, nửa trên hay nửa dưới». */
import type {
  MenuPageDef,
  MenuSectionDef,
  MenuView,
  PageContainer,
  Placement,
  ViewGroup,
  ViewSection,
} from './sidebarMenuLayout';

export type MenuRow<P extends MenuPageDef, S extends MenuSectionDef<P>> =
  | { kind: 'group'; key: string; group: ViewGroup<P, S> }
  /** Mép dưới của nhóm; nhóm trống thì là ô «kéo mục vào đây». */
  | { kind: 'group-end'; key: string; group: ViewGroup<P, S> }
  | { kind: 'section'; key: string; groupId: string; section: ViewSection<P, S>; open: boolean }
  | { kind: 'section-empty'; key: string; section: ViewSection<P, S> }
  | { kind: 'page'; key: string; page: P; at: PageContainer }
  | { kind: 'hidden'; key: string; count: number }
  | { kind: 'hidden-empty'; key: string };

export const pageKey = (href: string) => `p:${href}`;
export const sectionKey = (id: string) => `s:${id}`;

/** Bỏ mục chính và nhóm chỉ gồm trang ngoài quyền xem (xem concealedContainers). */
export function withoutConcealed<P extends MenuPageDef, S extends MenuSectionDef<P>>(
  view: MenuView<P, S>,
  concealed: ReadonlySet<string>,
): MenuView<P, S> {
  return {
    hidden: view.hidden,
    groups: view.groups
      .filter((group) => !concealed.has(`group:${group.id}`))
      .map((group) => ({
        ...group,
        entries: group.entries.filter((entry) => entry.kind === 'page' || !concealed.has(entry.id)),
      })),
  };
}

export function buildRows<P extends MenuPageDef, S extends MenuSectionDef<P>>(
  view: MenuView<P, S>,
  isOpen: (sectionId: string) => boolean,
): MenuRow<P, S>[] {
  const rows: MenuRow<P, S>[] = [];
  for (const group of view.groups) {
    rows.push({ kind: 'group', key: `g:${group.id}`, group });
    for (const entry of group.entries) {
      if (entry.kind === 'page') {
        rows.push({ kind: 'page', key: pageKey(entry.page.href), page: entry.page, at: { in: 'group', id: group.id } });
        continue;
      }
      const open = isOpen(entry.id);
      rows.push({ kind: 'section', key: sectionKey(entry.id), groupId: group.id, section: entry, open });
      if (!open) continue;
      if (entry.pages.length === 0) rows.push({ kind: 'section-empty', key: `se:${entry.id}`, section: entry });
      for (const page of entry.pages) {
        rows.push({ kind: 'page', key: pageKey(page.href), page, at: { in: 'section', id: entry.id } });
      }
    }
    rows.push({ kind: 'group-end', key: `ge:${group.id}`, group });
  }
  rows.push({ kind: 'hidden', key: 'hidden', count: view.hidden.length });
  if (view.hidden.length === 0) rows.push({ kind: 'hidden-empty', key: 'hidden-empty' });
  for (const page of view.hidden) {
    rows.push({ kind: 'page', key: pageKey(page.href), page, at: { in: 'hidden' } });
  }
  return rows;
}

/** Vạch báo chỗ sẽ thả. `child` = ngang hàng mục phụ (vạch thụt vào). */
export interface DropMark {
  key: string;
  mode: 'before' | 'after' | 'into';
  child: boolean;
}
export type DropPlan =
  | { move: 'page'; to: PageContainer; place: Placement; mark: DropMark }
  | { move: 'section'; groupId: string; place: Placement; mark: DropMark };

/** Phần trên của hàng mục chính dành cho «thả phía trên mục này»; còn lại là «thả vào trong». */
const SECTION_BEFORE_RATIO = 0.3;

const firstKey = <P extends MenuPageDef, S extends MenuSectionDef<P>>(group: ViewGroup<P, S>): Placement => {
  const first = group.entries[0];
  if (!first) return {};
  return { anchor: first.kind === 'page' ? pageKey(first.page.href) : sectionKey(first.id), side: 'before' };
};

/**
 * Thả `activeKey` lên hàng `overKey`, con trỏ ở độ cao `ratio` (0 = mép trên, 1 =
 * mép dưới) của hàng đó thì đi đâu. `null` = không thả được ở đây.
 */
export function planDrop<P extends MenuPageDef, S extends MenuSectionDef<P>>(
  rows: readonly MenuRow<P, S>[],
  activeKey: string,
  overKey: string,
  ratio: number,
): DropPlan | null {
  if (activeKey === overKey) return null;
  const over = rows.find((row) => row.key === overKey);
  const active = rows.find((row) => row.key === activeKey);
  if (!over || !active) return null;
  const half = ratio < 0.5 ? 'before' : 'after';

  if (active.kind === 'page') {
    const plan = (to: PageContainer, place: Placement, mark: DropMark): DropPlan => ({ move: 'page', to, place, mark });
    switch (over.kind) {
      case 'page':
        return plan(
          over.at,
          { anchor: over.at.in === 'group' ? over.key : over.page.href, side: half },
          { key: over.key, mode: half, child: over.at.in === 'section' },
        );
      case 'section': {
        if (ratio < SECTION_BEFORE_RATIO) {
          return plan({ in: 'group', id: over.groupId }, { anchor: over.key, side: 'before' }, { key: over.key, mode: 'before', child: false });
        }
        const first = over.open ? over.section.pages[0] : undefined;
        return plan(
          { in: 'section', id: over.section.id },
          first ? { anchor: first.href, side: 'before' } : {},
          { key: over.key, mode: 'into', child: true },
        );
      }
      case 'section-empty':
        return plan({ in: 'section', id: over.section.id }, {}, { key: over.key, mode: 'into', child: true });
      case 'group':
        return plan({ in: 'group', id: over.group.id }, firstKey(over.group), { key: over.key, mode: 'after', child: false });
      case 'group-end':
        return plan({ in: 'group', id: over.group.id }, {}, { key: over.key, mode: 'into', child: false });
      case 'hidden':
      case 'hidden-empty':
        return plan({ in: 'hidden' }, {}, { key: over.key, mode: 'into', child: false });
    }
  }

  if (active.kind !== 'section') return null;
  const plan = (groupId: string, place: Placement, mark: DropMark): DropPlan => ({ move: 'section', groupId, place, mark });
  /** Trước/sau cả một mục chính, tính cả các mục phụ đang mở bên dưới nó. */
  const around = (row: Extract<MenuRow<P, S>, { kind: 'section' }>, side: 'before' | 'after'): DropPlan | null => {
    if (row.key === activeKey) return null;
    const last = row.open ? row.section.pages.at(-1) : undefined;
    const lastKey = last ? pageKey(last.href) : row.open ? `se:${row.section.id}` : row.key;
    return plan(row.groupId, { anchor: row.key, side }, { key: side === 'before' ? row.key : lastKey, mode: side, child: false });
  };
  const owner = (sectionId: string) =>
    rows.find((row): row is Extract<MenuRow<P, S>, { kind: 'section' }> => row.kind === 'section' && row.section.id === sectionId);

  switch (over.kind) {
    case 'section':
      return around(over, over.open ? 'before' : half);
    case 'section-empty': {
      const row = owner(over.section.id);
      return row ? around(row, 'after') : null;
    }
    case 'page': {
      if (over.at.in === 'group') {
        return plan(over.at.id, { anchor: over.key, side: half }, { key: over.key, mode: half, child: false });
      }
      if (over.at.in === 'hidden') return null;
      const row = owner(over.at.id);
      if (!row) return null;
      const at = row.section.pages.findIndex((page) => page.href === over.page.href);
      return around(row, (at + ratio) * 2 < row.section.pages.length ? 'before' : 'after');
    }
    case 'group':
      return plan(over.group.id, firstKey(over.group), { key: over.key, mode: 'after', child: false });
    case 'group-end':
      return plan(over.group.id, {}, { key: over.key, mode: 'into', child: false });
    default:
      return null;
  }
}
