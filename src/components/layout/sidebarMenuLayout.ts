/* =============================================================
   Cách từng người tự sắp xếp menu trái.

   Lưu ở `profiles.ui_preferences` (key bên dưới) qua useUiPreferences /
   useSetUiPreference ⇒ theo TỪNG TÀI KHOẢN, đồng bộ giữa các máy. `null` hoặc
   chưa từng lưu ⇒ menu mặc định khai trong Sidebar.tsx.

   File này chỉ có phép tính thuần: không đọc quyền, không gọi mạng, không React.
   Ai được thấy trang nào do nơi gọi quyết, truyền vào bằng `canShow`. Cấu hình đã
   lưu chỉ đổi CHỖ của trang, không bao giờ làm một trang thiếu quyền hiện ra.

   Ba luật giữ cho cấu hình cũ sống chung với menu mới:
   - Trang chưa có trong cấu hình (mới thêm vào menu sau lần lưu) tự hiện ở chỗ
     mặc định của nó.
   - Đường dẫn không còn trong menu thì không vẽ, nhưng vẫn được giữ khi ghi lại:
     máy còn chạy bản web cũ chưa biết trang mới, xoá theo hiểu biết của bản cũ là
     xoá lựa chọn người dùng vừa đặt trên máy khác.
   - Trang người dùng không được xem cũng được giữ nguyên chỗ, để khi có quyền lại
     thì nó về đúng nơi đã xếp.
   ============================================================= */

/** Key trong profiles.ui_preferences. */
export const SIDEBAR_MENU_PREF_KEY = 'sidebar_menu';

export const SECTION_TITLE_MAX = 40;
/** Trần số mục đọc từ máy chủ, để dữ liệu hỏng không làm phình menu. */
const MAX_NODES = 400;

// ---------------------------------------------------------------- menu mặc định

export interface MenuPageDef {
  href: string;
  title: string;
}
export interface MenuSectionDef<P extends MenuPageDef = MenuPageDef> {
  id: string;
  title: string;
  items: P[];
}
export interface MenuGroupDef<
  P extends MenuPageDef = MenuPageDef,
  S extends MenuSectionDef<P> = MenuSectionDef<P>,
> {
  id: string;
  label: string;
  items: (P | S)[];
}

// ------------------------------------------------------------ cách sắp xếp

/** Một mục chính mở ra được. `title` chỉ có khi người dùng tự đặt hoặc đổi tên. */
export interface LayoutSection {
  kind: 'section';
  id: string;
  title?: string;
  pages: string[];
}
export interface LayoutPage {
  kind: 'page';
  href: string;
}
export type LayoutEntry = LayoutSection | LayoutPage;

export interface LayoutGroup {
  id: string;
  entries: LayoutEntry[];
}

export interface MenuLayout {
  groups: LayoutGroup[];
  /** Trang người dùng cất khỏi menu. */
  hidden: string[];
  /** Mục chính mặc định đã bị bớt; ghi lại để không tự mọc lại. */
  removed: string[];
}

/** Chỗ đặt một trang: trong mục chính, đứng riêng trong nhóm, hoặc cất đi. */
export type PageContainer =
  | { in: 'section'; id: string }
  | { in: 'group'; id: string }
  | { in: 'hidden' };

/** Mục chính do người dùng tự thêm có id riêng, không bao giờ trùng id trong Sidebar.tsx. */
const CUSTOM_SECTION_PREFIX = 'c-';
export const newSectionId = (): string =>
  `${CUSTOM_SECTION_PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

const isSectionDef = <P extends MenuPageDef, S extends MenuSectionDef<P>>(entry: P | S): entry is S =>
  'items' in entry;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function cleanSectionTitle(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, SECTION_TITLE_MAX).trim();
}

// ---------------------------------------------------------------- đọc bản đã lưu

/**
 * Đọc giá trị đã lưu. `null` = chưa từng sắp xếp, đã về mặc định, hoặc dữ liệu
 * không đúng dạng ⇒ dùng menu mặc định. Phần hỏng lẻ thì bỏ riêng phần đó.
 */
export function parseSavedMenu(raw: unknown): MenuLayout | null {
  if (!isRecord(raw) || raw.v !== 1 || !Array.isArray(raw.groups)) return null;

  let budget = MAX_NODES;
  const seenPages = new Set<string>();
  const seenSections = new Set<string>();
  const seenGroups = new Set<string>();

  const takePages = (value: unknown): string[] => {
    if (!Array.isArray(value)) return [];
    const out: string[] = [];
    for (const href of value) {
      if (typeof href !== 'string' || !href || seenPages.has(href) || budget <= 0) continue;
      budget -= 1;
      seenPages.add(href);
      out.push(href);
    }
    return out;
  };

  const groups: LayoutGroup[] = [];
  for (const group of raw.groups) {
    if (!isRecord(group) || typeof group.id !== 'string' || !group.id || seenGroups.has(group.id)) continue;
    seenGroups.add(group.id);
    const entries: LayoutEntry[] = [];
    for (const item of Array.isArray(group.items) ? group.items : []) {
      if (typeof item === 'string') {
        entries.push(...takePages([item]).map((href): LayoutPage => ({ kind: 'page', href })));
        continue;
      }
      if (!isRecord(item) || typeof item.id !== 'string' || !item.id || seenSections.has(item.id)) continue;
      if (budget <= 0) continue;
      budget -= 1;
      seenSections.add(item.id);
      const title = typeof item.title === 'string' ? cleanSectionTitle(item.title) : '';
      entries.push({
        kind: 'section',
        id: item.id,
        ...(title ? { title } : {}),
        pages: takePages(item.pages),
      });
    }
    groups.push({ id: group.id, entries });
  }

  const removed = Array.isArray(raw.removed)
    ? [...new Set(raw.removed.filter((id): id is string => typeof id === 'string' && id !== ''))].slice(0, MAX_NODES)
    : [];
  return { groups, hidden: takePages(raw.hidden), removed };
}

/** Dạng ghi lên máy chủ. Nghịch đảo của parseSavedMenu. */
export function serializeMenu(layout: MenuLayout): Record<string, unknown> {
  return {
    v: 1,
    groups: layout.groups.map((group) => ({
      id: group.id,
      items: group.entries.map((entry) =>
        entry.kind === 'page'
          ? entry.href
          : { id: entry.id, ...(entry.title ? { title: entry.title } : {}), pages: [...entry.pages] },
      ),
    })),
    hidden: [...layout.hidden],
    removed: [...layout.removed],
  };
}

// ------------------------------------------------- gộp bản đã lưu với menu mặc định

function defaultLayout(defaults: readonly MenuGroupDef[]): MenuLayout {
  return {
    groups: defaults.map((group) => ({
      id: group.id,
      entries: group.items.map((entry): LayoutEntry =>
        isSectionDef(entry)
          ? { kind: 'section', id: entry.id, pages: entry.items.map((page) => page.href) }
          : { kind: 'page', href: entry.href },
      ),
    })),
    hidden: [],
    removed: [],
  };
}

const entryKey = (entry: LayoutEntry): string =>
  entry.kind === 'page' ? `p:${entry.href}` : `s:${entry.id}`;

/**
 * Chỗ chèn một phần tử mới theo thứ tự mặc định: ngay sau phần tử đứng gần nó nhất
 * phía trước mà vẫn còn trong danh sách; không có thì ngay trước phần tử gần nhất
 * phía sau; không có cả hai thì cuối danh sách.
 */
function defaultIndex(current: readonly string[], defaultOrder: readonly string[], key: string): number {
  const at = defaultOrder.indexOf(key);
  for (let i = at - 1; i >= 0; i -= 1) {
    const found = current.indexOf(defaultOrder[i] ?? '');
    if (found >= 0) return found + 1;
  }
  for (let i = at + 1; i < defaultOrder.length; i += 1) {
    const found = current.indexOf(defaultOrder[i] ?? '');
    if (found >= 0) return found;
  }
  return current.length;
}

/**
 * Cách sắp xếp đầy đủ: mọi trang của menu mặc định có mặt đúng MỘT lần (trong mục
 * chính, đứng riêng, hoặc đang ẩn), cộng những đường dẫn lạ được giữ nguyên chỗ.
 */
export function resolveMenuLayout(
  defaults: readonly MenuGroupDef[],
  saved: MenuLayout | null,
): MenuLayout {
  if (!saved) return defaultLayout(defaults);

  const defaultSectionIds = new Set(
    defaults.flatMap((group) => group.items.filter(isSectionDef).map((section) => section.id)),
  );
  const defaultGroupIds = new Set(defaults.map((group) => group.id));

  // Mục chính không có tên riêng và cũng không còn trong menu mặc định: không biết
  // gọi nó là gì. Bỏ vỏ, các trang bên trong rơi về chỗ mặc định ở bước dưới.
  const usable = (entry: LayoutEntry) =>
    entry.kind === 'page' || Boolean(entry.title) || defaultSectionIds.has(entry.id);
  const copy = (entry: LayoutEntry): LayoutEntry =>
    entry.kind === 'page' ? { ...entry } : { ...entry, pages: [...entry.pages] };

  const savedGroups = new Map(saved.groups.map((group) => [group.id, group]));
  // Nhãn nhóm giữ thứ tự của menu mặc định. Nhóm đã bỏ khỏi menu thì mục của nó
  // dồn về nhóm cuối, để không mục nào người dùng đã xếp bị rơi mất.
  const groups: LayoutGroup[] = defaults.map((group) => ({
    id: group.id,
    entries: (savedGroups.get(group.id)?.entries ?? []).filter(usable).map(copy),
  }));
  const orphans = saved.groups
    .filter((group) => !defaultGroupIds.has(group.id))
    .flatMap((group) => group.entries.filter(usable).map(copy));
  groups.at(-1)?.entries.push(...orphans);

  const layout: MenuLayout = { groups, hidden: [...saved.hidden], removed: [...saved.removed] };

  const placedSections = new Map<string, LayoutSection>();
  const placedPages = new Set(layout.hidden);
  for (const group of layout.groups) {
    for (const entry of group.entries) {
      if (entry.kind === 'page') placedPages.add(entry.href);
      else {
        placedSections.set(entry.id, entry);
        entry.pages.forEach((href) => placedPages.add(href));
      }
    }
  }

  defaults.forEach((groupDef, groupIndex) => {
    const group = layout.groups[groupIndex];
    if (!group) return;
    // Mục chính đã bị bớt thì các trang của nó đứng thay chỗ nó, vẫn theo thứ tự gốc.
    const groupOrder = groupDef.items.flatMap((entry) => {
      if (!isSectionDef(entry)) return [`p:${entry.href}`];
      const gone = !placedSections.has(entry.id) && layout.removed.includes(entry.id);
      return gone ? entry.items.map((page) => `p:${page.href}`) : [`s:${entry.id}`];
    });
    const insertEntry = (entry: LayoutEntry, key: string) => {
      group.entries.splice(defaultIndex(group.entries.map(entryKey), groupOrder, key), 0, entry);
    };

    for (const entryDef of groupDef.items) {
      if (!isSectionDef(entryDef)) {
        if (placedPages.has(entryDef.href)) continue;
        insertEntry({ kind: 'page', href: entryDef.href }, `p:${entryDef.href}`);
        placedPages.add(entryDef.href);
        continue;
      }

      const missing = entryDef.items.map((page) => page.href).filter((href) => !placedPages.has(href));
      let section = placedSections.get(entryDef.id);
      if (!section && !layout.removed.includes(entryDef.id)) {
        section = { kind: 'section', id: entryDef.id, pages: [] };
        insertEntry(section, `s:${entryDef.id}`);
        placedSections.set(entryDef.id, section);
      }
      if (section) {
        const sectionOrder = entryDef.items.map((page) => page.href);
        for (const href of missing) section.pages.splice(defaultIndex(section.pages, sectionOrder, href), 0, href);
      } else {
        // Mục chính mặc định đã bị người dùng bớt: trang chưa có chỗ đứng riêng ở nhóm
        // của nó thay vì dựng lại mục họ đã bỏ.
        for (const href of missing) insertEntry({ kind: 'page', href }, `p:${href}`);
      }
      missing.forEach((href) => placedPages.add(href));
    }
  });

  return layout;
}

/** Trùng menu mặc định thì ghi `null`, để về sau menu mặc định đổi là theo ngay. */
export function menuValueToSave(
  layout: MenuLayout,
  defaults: readonly MenuGroupDef[],
): Record<string, unknown> | null {
  const value = serializeMenu(layout);
  return JSON.stringify(value) === JSON.stringify(serializeMenu(defaultLayout(defaults))) ? null : value;
}

// ---------------------------------------------------------------- phần được vẽ

export interface ViewPage<P extends MenuPageDef> {
  kind: 'page';
  page: P;
}
export interface ViewSection<P extends MenuPageDef, S extends MenuSectionDef<P>> {
  kind: 'section';
  id: string;
  title: string;
  /**
   * Khai báo mặc định (icon…); mục do người dùng thêm thì không có. Cố ý KHÔNG kèm
   * `items`: danh sách gốc gồm cả trang ngoài quyền xem, chỉ `pages` là đã lọc.
   */
  def?: Omit<S, 'items'>;
  pages: P[];
}
export type ViewEntry<P extends MenuPageDef, S extends MenuSectionDef<P>> = ViewPage<P> | ViewSection<P, S>;
export interface ViewGroup<P extends MenuPageDef, S extends MenuSectionDef<P>> {
  id: string;
  label: string;
  entries: ViewEntry<P, S>[];
}
export interface MenuView<P extends MenuPageDef, S extends MenuSectionDef<P>> {
  groups: ViewGroup<P, S>[];
  hidden: P[];
}

function withoutItems<S extends MenuSectionDef>(def: S): Omit<S, 'items'> {
  const { items: _items, ...rest } = def;
  return rest;
}

function pagesByHref<P extends MenuPageDef, S extends MenuSectionDef<P>>(
  defaults: readonly MenuGroupDef<P, S>[],
): Map<string, P> {
  const pages = defaults.flatMap((group) =>
    group.items.flatMap((entry) => (isSectionDef<P, S>(entry) ? entry.items : [entry])),
  );
  return new Map(pages.map((page) => [page.href, page]));
}

/**
 * Chiếu cách sắp xếp lên những trang người dùng được xem. Mục chính và nhóm trống
 * vẫn có trong kết quả; menu thường tự lọc bỏ bằng `dropEmpty`.
 */
export function projectMenu<P extends MenuPageDef, S extends MenuSectionDef<P>>(
  layout: MenuLayout,
  defaults: readonly MenuGroupDef<P, S>[],
  canShow: (page: P) => boolean,
): MenuView<P, S> {
  const pages = pagesByHref(defaults);
  const labels = new Map(defaults.map((group) => [group.id, group.label]));
  const sections = new Map(
    defaults.flatMap((group) => group.items.filter(isSectionDef<P, S>).map((entry) => [entry.id, entry] as const)),
  );
  const visible = (hrefs: readonly string[]): P[] =>
    hrefs.flatMap((href) => {
      const page = pages.get(href);
      return page && canShow(page) ? [page] : [];
    });

  return {
    groups: layout.groups.map((group) => ({
      id: group.id,
      label: labels.get(group.id) ?? '',
      entries: group.entries.flatMap((entry): ViewEntry<P, S>[] => {
        if (entry.kind === 'page') return visible([entry.href]).map((page) => ({ kind: 'page', page }));
        const def = sections.get(entry.id);
        return [{
          kind: 'section',
          id: entry.id,
          title: entry.title ?? def?.title ?? '',
          ...(def ? { def: withoutItems(def) } : {}),
          pages: visible(entry.pages),
        }];
      }),
    })),
    hidden: visible(layout.hidden),
  };
}

/** Menu thường: bỏ mục chính không còn trang nào để hiện, rồi bỏ nhóm trống. */
export function dropEmpty<P extends MenuPageDef, S extends MenuSectionDef<P>>(
  groups: readonly ViewGroup<P, S>[],
): ViewGroup<P, S>[] {
  return groups
    .map((group) => ({
      ...group,
      entries: group.entries.filter((entry) => entry.kind === 'page' || entry.pages.length > 0),
    }))
    .filter((group) => group.entries.length > 0);
}

/**
 * Mục chính và nhóm (`group:<id>`) mà mọi trang bên trong đều ngoài quyền xem: chế độ
 * sắp xếp không nhắc tới chúng. Đường dẫn không còn trong menu không tính là ngoài
 * quyền: mục tự thêm chỉ còn trang đã bỏ là một mục trống, người dùng phải bớt được.
 */
export function concealedContainers<P extends MenuPageDef, S extends MenuSectionDef<P>>(
  layout: MenuLayout,
  defaults: readonly MenuGroupDef<P, S>[],
  canShow: (page: P) => boolean,
): ReadonlySet<string> {
  const pages = pagesByHref(defaults);
  const barred = (hrefs: readonly string[]) => {
    const known = hrefs.flatMap((href) => pages.get(href) ?? []);
    return known.length > 0 && !known.some(canShow);
  };
  const out = new Set<string>();
  for (const group of layout.groups) {
    const open = group.entries.filter((entry) => !barred(entry.kind === 'page' ? [entry.href] : entry.pages));
    for (const entry of group.entries) if (entry.kind === 'section' && !open.includes(entry)) out.add(entry.id);
    const shown = open.some((entry) => entry.kind === 'section' || pages.has(entry.href));
    if (!shown && open.length < group.entries.length) out.add(`group:${group.id}`);
  }
  return out;
}

// ---------------------------------------------------------------- thao tác sửa

const cloneLayout = (layout: MenuLayout): MenuLayout => ({
  groups: layout.groups.map((group) => ({
    ...group,
    entries: group.entries.map((entry) => (entry.kind === 'page' ? entry : { ...entry, pages: [...entry.pages] })),
  })),
  hidden: [...layout.hidden],
  removed: [...layout.removed],
});

function findSection(layout: MenuLayout, id: string): LayoutSection | undefined {
  for (const group of layout.groups) {
    for (const entry of group.entries) if (entry.kind === 'section' && entry.id === id) return entry;
  }
  return undefined;
}

/** Trang đang nằm ở đâu; `null` khi không có trong menu. */
export function locatePage(layout: MenuLayout, href: string): PageContainer | null {
  if (layout.hidden.includes(href)) return { in: 'hidden' };
  for (const group of layout.groups) {
    for (const entry of group.entries) {
      if (entry.kind === 'page' && entry.href === href) return { in: 'group', id: group.id };
      if (entry.kind === 'section' && entry.pages.includes(href)) return { in: 'section', id: entry.id };
    }
  }
  return null;
}

function detachPage(layout: MenuLayout, href: string): void {
  layout.hidden = layout.hidden.filter((item) => item !== href);
  for (const group of layout.groups) {
    group.entries = group.entries.filter((entry) => entry.kind !== 'page' || entry.href !== href);
    for (const entry of group.entries) {
      if (entry.kind === 'section') entry.pages = entry.pages.filter((item) => item !== href);
    }
  }
}

/** Vị trí so với một mục đang thấy. Bỏ trống `anchor` = cuối danh sách. */
export interface Placement {
  anchor?: string;
  side?: 'before' | 'after';
}

const placeIndex = (keys: readonly string[], place: Placement): number => {
  const at = place.anchor === undefined ? -1 : keys.indexOf(place.anchor);
  if (at < 0) return keys.length;
  return place.side === 'after' ? at + 1 : at;
};

/**
 * Chuyển một trang. `place.anchor` là đường dẫn trang (trong mục chính, chỗ ẩn) hoặc
 * khoá `p:<đường dẫn>` / `s:<id>` (đứng riêng trong nhóm). Đặt theo mốc nhìn thấy
 * nên các trang ngoài quyền xem nằm xen giữa vẫn giữ nguyên chỗ.
 */
export function movePage(layout: MenuLayout, href: string, to: PageContainer, place: Placement = {}): MenuLayout {
  if (place.anchor === href || place.anchor === `p:${href}`) return layout;
  const next = cloneLayout(layout);
  detachPage(next, href);
  if (to.in === 'hidden') {
    next.hidden.splice(placeIndex(next.hidden, place), 0, href);
    return next;
  }
  if (to.in === 'section') {
    const section = findSection(next, to.id);
    if (!section) return layout;
    section.pages.splice(placeIndex(section.pages, place), 0, href);
    return next;
  }
  const group = next.groups.find((item) => item.id === to.id);
  if (!group) return layout;
  group.entries.splice(placeIndex(group.entries.map(entryKey), place), 0, { kind: 'page', href });
  return next;
}

export function moveSection(layout: MenuLayout, id: string, groupId: string, place: Placement = {}): MenuLayout {
  if (place.anchor === `s:${id}`) return layout;
  const next = cloneLayout(layout);
  const section = findSection(next, id);
  const target = next.groups.find((group) => group.id === groupId);
  if (!section || !target) return layout;
  for (const group of next.groups) {
    group.entries = group.entries.filter((entry) => entry.kind !== 'section' || entry.id !== id);
  }
  target.entries.splice(placeIndex(target.entries.map(entryKey), place), 0, section);
  return next;
}

export function addSection(layout: MenuLayout, groupId: string, id: string, rawTitle: string): MenuLayout {
  const title = cleanSectionTitle(rawTitle);
  if (!title || findSection(layout, id)) return layout;
  const next = cloneLayout(layout);
  const group = next.groups.find((item) => item.id === groupId);
  if (!group) return layout;
  group.entries.unshift({ kind: 'section', id, title, pages: [] });
  return next;
}

/** Đặt lại đúng tên mặc định thì bỏ tên riêng, để tên mặc định đổi về sau vẫn theo. */
export function renameSection(
  layout: MenuLayout,
  id: string,
  rawTitle: string,
  defaultTitle?: string,
): MenuLayout {
  const title = cleanSectionTitle(rawTitle);
  if (!title) return layout;
  const next = cloneLayout(layout);
  const section = findSection(next, id);
  if (!section) return layout;
  if (title === defaultTitle) delete section.title;
  else section.title = title;
  return next;
}

/**
 * Bớt một mục chính. Trang đang thấy chuyển tới `to`. Trang ngoài quyền xem (và
 * đường dẫn lạ) không được nhắc tới trên màn hình nên cũng không bị đưa vào chỗ
 * người dùng chọn: bỏ khỏi cấu hình, khi có quyền chúng hiện ở chỗ mặc định.
 */
export function removeSection(
  layout: MenuLayout,
  id: string,
  to: PageContainer,
  isVisible: (href: string) => boolean,
): MenuLayout {
  if (to.in === 'section' && to.id === id) return layout;
  const next = cloneLayout(layout);
  const group = next.groups.find((item) =>
    item.entries.some((entry) => entry.kind === 'section' && entry.id === id),
  );
  const at = group?.entries.findIndex((entry) => entry.kind === 'section' && entry.id === id) ?? -1;
  const section = group?.entries[at];
  if (!group || section?.kind !== 'section') return layout;

  const pages = section.pages.filter(isVisible);
  if (to.in === 'section') {
    const target = findSection(next, to.id);
    if (!target) return layout;
    target.pages.push(...pages);
    group.entries.splice(at, 1);
  } else if (to.in === 'hidden') {
    next.hidden.push(...pages);
    group.entries.splice(at, 1);
  } else {
    // Đứng riêng: các trang thế đúng chỗ mục chính vừa bớt.
    group.entries.splice(at, 1, ...pages.map((href): LayoutPage => ({ kind: 'page', href })));
  }
  // Mục tự thêm thì bớt là hết; chỉ mục mặc định mới cần nhớ để không tự mọc lại.
  if (!id.startsWith(CUSTOM_SECTION_PREFIX) && !next.removed.includes(id)) next.removed.push(id);
  return next;
}

/** Đưa một trang đang ẩn về chỗ mặc định của nó. */
export function restorePage(
  layout: MenuLayout,
  href: string,
  defaults: readonly MenuGroupDef[],
): MenuLayout {
  if (!layout.hidden.includes(href)) return layout;
  const next = cloneLayout(layout);
  next.hidden = next.hidden.filter((item) => item !== href);
  return resolveMenuLayout(defaults, next);
}

// ---------------------------------------------- lên/xuống một bước (bàn phím, nút)

type Slot = { to: PageContainer; place: Placement };

/**
 * Chỗ kế tiếp của một trang khi đi lên (-1) hoặc xuống (1) MỘT bước theo đúng thứ
 * tự nhìn thấy: đi hết một mục chính thì ra ngoài, gặp mục chính thì vào trong,
 * hết nhóm thì sang nhóm bên cạnh. Nhờ vậy bàn phím tới được mọi chỗ mà kéo thả
 * tới được. `null` = đã ở mép.
 */
export function stepPage<P extends MenuPageDef, S extends MenuSectionDef<P>>(
  view: Pick<MenuView<P, S>, 'groups'>,
  href: string,
  step: -1 | 1,
): Slot | null {
  const side = step < 0 ? 'before' : 'after';
  for (const [groupIndex, group] of view.groups.entries()) {
    const keys = group.entries.map((entry) => (entry.kind === 'page' ? `p:${entry.page.href}` : `s:${entry.id}`));
    for (const [index, entry] of group.entries.entries()) {
      if (entry.kind === 'section') {
        const at = entry.pages.findIndex((page) => page.href === href);
        if (at < 0) continue;
        const sibling = entry.pages[at + step];
        return sibling
          ? { to: { in: 'section', id: entry.id }, place: { anchor: sibling.href, side } }
          : { to: { in: 'group', id: group.id }, place: { anchor: `s:${entry.id}`, side } };
      }
      if (entry.page.href !== href) continue;
      const neighbour = group.entries[index + step];
      if (neighbour?.kind === 'section') {
        const edge = step < 0 ? neighbour.pages.at(-1) : neighbour.pages[0];
        return {
          to: { in: 'section', id: neighbour.id },
          place: edge ? { anchor: edge.href, side: step < 0 ? 'after' : 'before' } : {},
        };
      }
      const neighbourKey = keys[index + step];
      if (neighbourKey) return { to: { in: 'group', id: group.id }, place: { anchor: neighbourKey, side } };
      return edgeOfNextGroup(view.groups[groupIndex + step], step);
    }
  }
  return null;
}

const edgeOfNextGroup = <P extends MenuPageDef, S extends MenuSectionDef<P>>(
  group: ViewGroup<P, S> | undefined,
  step: -1 | 1,
): { to: { in: 'group'; id: string }; place: Placement } | null => {
  if (!group) return null;
  const edge = step < 0 ? group.entries.at(-1) : group.entries[0];
  if (!edge) return { to: { in: 'group', id: group.id }, place: {} };
  return {
    to: { in: 'group', id: group.id },
    place: {
      anchor: edge.kind === 'page' ? `p:${edge.page.href}` : `s:${edge.id}`,
      side: step < 0 ? 'after' : 'before',
    },
  };
};

/** Như stepPage nhưng cho mục chính: chỉ đi giữa các mục cùng tầng, qua được nhóm khác. */
export function stepSection<P extends MenuPageDef, S extends MenuSectionDef<P>>(
  view: Pick<MenuView<P, S>, 'groups'>,
  id: string,
  step: -1 | 1,
): { groupId: string; place: Placement } | null {
  for (const [groupIndex, group] of view.groups.entries()) {
    const at = group.entries.findIndex((entry) => entry.kind === 'section' && entry.id === id);
    if (at < 0) continue;
    const neighbour = group.entries[at + step];
    if (neighbour) {
      return {
        groupId: group.id,
        place: {
          anchor: neighbour.kind === 'page' ? `p:${neighbour.page.href}` : `s:${neighbour.id}`,
          side: step < 0 ? 'before' : 'after',
        },
      };
    }
    const slot = edgeOfNextGroup(view.groups[groupIndex + step], step);
    return slot && { groupId: slot.to.id, place: slot.place };
  }
  return null;
}
