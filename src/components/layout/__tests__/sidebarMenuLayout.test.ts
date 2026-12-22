import { describe, expect, it } from 'vitest';
import {
  addSection,
  concealedContainers,
  dropEmpty,
  locatePage,
  menuValueToSave,
  movePage,
  moveSection,
  newSectionId,
  parseSavedMenu,
  projectMenu,
  removeSection,
  renameSection,
  resolveMenuLayout,
  restorePage,
  serializeMenu,
  stepPage,
  stepSection,
  type MenuGroupDef,
  type MenuLayout,
} from '../sidebarMenuLayout';

const page = (href: string) => ({ href, title: href.slice(1).toUpperCase() });

const DEFAULTS: MenuGroupDef[] = [
  { id: 'nhanh', label: 'NHANH', items: [page('/tin'), page('/nay')] },
  { id: 'chat', label: 'CHAT', items: [page('/zalo')] },
  {
    id: 'van-hanh',
    label: 'VẬN HÀNH',
    items: [
      { id: 'khach', title: 'Khách hàng', items: [page('/coc'), page('/hop-dong'), page('/khach')] },
      { id: 'tien', title: 'Tài chính', items: [page('/hoa-don'), page('/thu')] },
      page('/mang'),
    ],
  },
];
const ALL = ['/tin', '/nay', '/zalo', '/coc', '/hop-dong', '/khach', '/hoa-don', '/thu', '/mang'];

/** Viết gọn cách sắp xếp thành chữ để đọc được ngay chỗ lệch. */
const show = (layout: MenuLayout) =>
  Object.fromEntries([
    ...layout.groups.map((group) => [
      group.id,
      group.entries.map((entry) => (entry.kind === 'page' ? entry.href : `${entry.title ?? entry.id}[${entry.pages.join(' ')}]`)).join(' '),
    ]),
    ['hidden', layout.hidden.join(' ')],
  ]);
const base = () => resolveMenuLayout(DEFAULTS, null);
/** Đi trọn vòng lưu → đọc lại → gộp, đúng đường dữ liệu thật. */
const reload = (layout: MenuLayout, defaults = DEFAULTS) =>
  resolveMenuLayout(defaults, parseSavedMenu(JSON.parse(JSON.stringify(menuValueToSave(layout, defaults)))));
const everyPage = (layout: MenuLayout) => [
  ...layout.groups.flatMap((g) => g.entries.flatMap((e) => (e.kind === 'page' ? [e.href] : e.pages))),
  ...layout.hidden,
];
const all = () => true;

describe('đọc bản đã lưu', () => {
  it.each([undefined, null, [], 'x', 1, {}, { v: 2, groups: [] }, { v: 1 }, { v: 1, groups: 'x' }])(
    'giá trị %j không phải cách sắp xếp ⇒ menu mặc định',
    (raw) => {
      expect(parseSavedMenu(raw)).toBeNull();
      expect(show(resolveMenuLayout(DEFAULTS, parseSavedMenu(raw)))).toEqual(show(base()));
    },
  );

  it('phần hỏng lẻ bị bỏ riêng, trang trùng chỉ giữ chỗ đầu tiên', () => {
    const parsed = parseSavedMenu({
      v: 1,
      groups: [
        null,
        { id: '' },
        { id: 'nhanh', items: ['/nay', 7, '', '/nay', { id: 5 }, { id: 'khach', title: 9, pages: ['/nay', '/coc', null] }] },
        { id: 'nhanh', items: ['/tin'] },
      ],
      hidden: ['/coc', '/thu', {}],
      removed: ['tien', 'tien', 3],
    });
    expect(parsed).toEqual({
      groups: [{
        id: 'nhanh',
        entries: [{ kind: 'page', href: '/nay' }, { kind: 'section', id: 'khach', pages: ['/coc'] }],
      }],
      hidden: ['/thu'],
      removed: ['tien'],
    });
  });

  it('dữ liệu phình bất thường bị chặn trần', () => {
    const items = Array.from({ length: 5000 }, (_, i) => `/x${i}`);
    expect(parseSavedMenu({ v: 1, groups: [{ id: 'nhanh', items }] })?.groups[0]?.entries.length).toBeLessThanOrEqual(400);
  });

  it('ghi rồi đọc lại ra đúng bản cũ', () => {
    const layout = movePage(addSection(base(), 'van-hanh', 'c-1', '  Việc   của tôi '), '/zalo', { in: 'section', id: 'c-1' });
    expect(parseSavedMenu(JSON.parse(JSON.stringify(serializeMenu(layout))))).toEqual(layout);
  });
});

describe('gộp với menu mặc định', () => {
  it('chưa lưu gì thì đúng menu mặc định, và menu mặc định được ghi là null', () => {
    expect(show(base())).toEqual({
      nhanh: '/tin /nay',
      chat: '/zalo',
      'van-hanh': 'khach[/coc /hop-dong /khach] tien[/hoa-don /thu] /mang',
      hidden: '',
    });
    expect(menuValueToSave(base(), DEFAULTS)).toBeNull();
  });

  it('trang mới thêm vào menu sau lần lưu tự hiện ở chỗ mặc định', () => {
    const saved = movePage(base(), '/thu', { in: 'section', id: 'tien' }, { anchor: '/hoa-don', side: 'before' });
    const newer: MenuGroupDef[] = [
      { ...DEFAULTS[0]!, items: [page('/tin'), page('/ban-do'), page('/nay')] },
      DEFAULTS[1]!,
      {
        ...DEFAULTS[2]!,
        items: [
          { id: 'khach', title: 'Khách hàng', items: [page('/coc'), page('/hop-dong'), page('/xe'), page('/khach')] },
          { id: 'tien', title: 'Tài chính', items: [page('/so-quy'), page('/hoa-don'), page('/thu')] },
          { id: 'bao-cao', title: 'Báo cáo', items: [page('/lai')] },
          page('/mang'),
        ],
      },
    ];
    const merged = resolveMenuLayout(newer, parseSavedMenu(menuValueToSave(saved, DEFAULTS)));
    expect(show(merged)).toEqual({
      nhanh: '/tin /ban-do /nay',
      chat: '/zalo',
      'van-hanh': 'khach[/coc /hop-dong /xe /khach] tien[/thu /so-quy /hoa-don] bao-cao[/lai] /mang',
      hidden: '',
    });
  });

  it('trang mới của mục chính đã bị bớt thì đứng riêng, không dựng lại mục đó', () => {
    const saved = removeSection(base(), 'khach', { in: 'hidden' }, all);
    const newer = structuredClone(DEFAULTS);
    const khach = newer[2]!.items[0]!;
    if ('items' in khach) khach.items.push(page('/xe'));
    expect(show(resolveMenuLayout(newer, parseSavedMenu(menuValueToSave(saved, DEFAULTS))))).toEqual({
      nhanh: '/tin /nay',
      chat: '/zalo',
      'van-hanh': '/xe tien[/hoa-don /thu] /mang',
      hidden: '/coc /hop-dong /khach',
    });
  });

  it('đường dẫn của trang đã bỏ: không vẽ, không lỗi, và vẫn giữ khi ghi lại', () => {
    const saved = movePage(base(), '/coc', { in: 'group', id: 'nhanh' });
    const older = structuredClone(DEFAULTS);
    const khach = older[2]!.items[0]!;
    if ('items' in khach) khach.items = khach.items.filter((item) => item.href !== '/coc');
    const merged = resolveMenuLayout(older, parseSavedMenu(menuValueToSave(saved, DEFAULTS)));
    expect(JSON.stringify(projectMenu(merged, older, all))).not.toContain('/coc');
    expect(JSON.stringify(menuValueToSave(merged, older))).toContain('/coc');
  });

  it('mục chính mặc định bị bỏ khỏi mã nguồn: trang bên trong về chỗ mặc định mới; mục đã đổi tên thì còn', () => {
    const regrouped: MenuGroupDef[] = [DEFAULTS[0]!, DEFAULTS[1]!, { ...DEFAULTS[2]!, items: ALL.slice(3).map(page) }];
    const saved = renameSection(movePage(base(), '/zalo', { in: 'section', id: 'khach' }), 'tien', 'Tiền nong');
    const merged = resolveMenuLayout(regrouped, parseSavedMenu(menuValueToSave(saved, DEFAULTS)));
    expect(show(merged)['van-hanh']).toContain('Tiền nong[/hoa-don /thu]');
    expect(everyPage(merged).sort()).toEqual([...ALL].sort());
  });

  it('nhóm bị bỏ khỏi mã nguồn: mục đã xếp trong đó dồn về nhóm cuối, không mất', () => {
    const saved = addSection(base(), 'chat', 'c-1', 'Của tôi');
    const merged = resolveMenuLayout([DEFAULTS[0]!, DEFAULTS[2]!], parseSavedMenu(menuValueToSave(saved, DEFAULTS)));
    expect(show(merged)['van-hanh']).toContain('Của tôi[]');
  });

  it('sau chuỗi thao tác bất kỳ, mỗi trang vẫn có mặt đúng một lần', () => {
    let seed = 7;
    const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    let layout = addSection(base(), 'chat', 'c-1', 'Của tôi');
    for (let i = 0; i < 400; i += 1) {
      const href = ALL[rand(ALL.length)]!;
      const anchor = ALL[rand(ALL.length)]!;
      const side = rand(2) ? 'before' : 'after';
      const kind = rand(6);
      if (kind === 0) layout = movePage(layout, href, { in: 'hidden' });
      else if (kind === 1) layout = movePage(layout, href, { in: 'section', id: ['khach', 'tien', 'c-1'][rand(3)]! }, { anchor, side });
      else if (kind === 2) layout = movePage(layout, href, { in: 'group', id: ['nhanh', 'chat', 'van-hanh'][rand(3)]! }, { anchor: `p:${anchor}`, side });
      else if (kind === 3) layout = moveSection(layout, ['khach', 'tien', 'c-1'][rand(3)]!, ['nhanh', 'chat', 'van-hanh'][rand(3)]!);
      else if (kind === 4) layout = restorePage(layout, href, DEFAULTS);
      else layout = reload(layout);
      expect(everyPage(layout).sort()).toEqual([...ALL].sort());
    }
  });
});

describe('quyền xem', () => {
  const denied = new Set(['/hoa-don', '/thu', '/zalo', '/hop-dong']);
  const canShow = (item: { href: string }) => !denied.has(item.href);

  it('trang thiếu quyền không hiện dù cấu hình đặt nó ở đâu, kể cả trong «Đang ẩn»', () => {
    let layout = movePage(base(), '/thu', { in: 'group', id: 'nhanh' });
    layout = movePage(layout, '/hoa-don', { in: 'hidden' });
    layout = renameSection(layout, 'tien', 'Tiền nong');
    const view = projectMenu(layout, DEFAULTS, canShow);
    for (const href of denied) expect(JSON.stringify(view)).not.toContain(`"${href}"`);
    expect(dropEmpty(view.groups).map((g) => g.id)).toEqual(['nhanh', 'van-hanh']);
  });

  it('mục chính và nhóm chỉ gồm trang thiếu quyền không được nhắc tới khi sắp xếp', () => {
    expect([...concealedContainers(base(), DEFAULTS, canShow)].sort()).toEqual(['group:chat', 'tien']);
    const own = addSection(base(), 'chat', 'c-1', 'Của tôi');
    expect([...concealedContainers(own, DEFAULTS, canShow)]).toEqual(['tien']);
  });

  it('mục tự thêm chỉ còn trang đã bỏ khỏi menu là mục trống, không phải mục ngoài quyền: vẫn bớt được', () => {
    const saved = parseSavedMenu({ v: 1, groups: [{ id: 'chat', items: [{ id: 'c-1', title: 'Khách mới', pages: ['/trang-da-bo'] }] }] });
    expect(concealedContainers(resolveMenuLayout(DEFAULTS, saved), DEFAULTS, all).size).toBe(0);
  });

  it('kéo quanh một trang đang bị che thì trang đó vẫn đúng chỗ', () => {
    // khach = [/coc, (/hop-dong bị che), /khach]: đưa /khach lên trước /coc.
    const next = movePage(base(), '/khach', { in: 'section', id: 'khach' }, { anchor: '/coc', side: 'before' });
    expect(show(next)['van-hanh']).toContain('khach[/khach /coc /hop-dong]');
  });

  it('bớt mục chính có trang bị che: trang đó không vào chỗ người dùng chọn, về mặc định khi có quyền lại', () => {
    const removed = removeSection(base(), 'khach', { in: 'hidden' }, (href) => !denied.has(href));
    expect(removed.hidden).toEqual(['/coc', '/khach']);
    expect(locatePage(removed, '/hop-dong')).toBeNull();
    expect(show(reload(removed))['van-hanh']).toBe('/hop-dong tien[/hoa-don /thu] /mang');
  });

  it('có quyền lại nhiều trang của mục đã bớt: các trang đứng liền nhau, đúng thứ tự gốc', () => {
    const removed = removeSection(base(), 'tien', { in: 'hidden' }, () => false);
    expect(show(reload(removed))['van-hanh']).toBe('khach[/coc /hop-dong /khach] /hoa-don /thu /mang');
  });

  it('đưa lại lần lượt từng trang của mục đã bớt: bấm theo thứ tự nào cũng về đúng thứ tự gốc', () => {
    for (const order of [['/coc', '/hop-dong', '/khach'], ['/khach', '/hop-dong', '/coc'], ['/hop-dong', '/khach', '/coc']]) {
      let layout = removeSection(base(), 'khach', { in: 'hidden' }, all);
      for (const href of order) layout = restorePage(layout, href, DEFAULTS);
      expect(show(layout)['van-hanh']).toBe('/coc /hop-dong /khach tien[/hoa-don /thu] /mang');
    }
  });
});

describe('thêm, đổi tên, bớt mục chính', () => {
  it('mục mới đứng đầu nhóm, tên được dọn khoảng trắng và cắt ngắn; tên trống thì không thêm', () => {
    expect(show(addSection(base(), 'chat', 'c-1', '  Việc  gấp '))['chat']).toBe('Việc gấp[] /zalo');
    expect(addSection(base(), 'chat', 'c-1', '   ')).toEqual(base());
    const long = addSection(base(), 'chat', 'c-1', 'a'.repeat(90)).groups[1]!.entries[0]!;
    expect(long.kind === 'section' && long.title?.length).toBe(40);
  });

  it('id tự sinh không trùng nhau', () => {
    expect(new Set(Array.from({ length: 200 }, newSectionId)).size).toBe(200);
  });

  it('đổi về đúng tên mặc định thì bỏ tên riêng ⇒ lại trùng menu mặc định', () => {
    const renamed = renameSection(base(), 'tien', 'Tiền nong', 'Tài chính');
    expect(show(renamed)['van-hanh']).toContain('Tiền nong[');
    expect(menuValueToSave(renameSection(renamed, 'tien', 'Tài chính', 'Tài chính'), DEFAULTS)).toBeNull();
  });

  it('bớt mục: trang sang mục khác, đứng riêng đúng chỗ cũ, hoặc vào «Đang ẩn»; tải lại không mọc lại', () => {
    const toSection = removeSection(base(), 'khach', { in: 'section', id: 'tien' }, all);
    expect(show(reload(toSection))['van-hanh']).toBe('tien[/hoa-don /thu /coc /hop-dong /khach] /mang');
    const alone = removeSection(base(), 'tien', { in: 'group', id: 'van-hanh' }, all);
    expect(show(reload(alone))['van-hanh']).toBe('khach[/coc /hop-dong /khach] /hoa-don /thu /mang');
    const hidden = removeSection(base(), 'tien', { in: 'hidden' }, all);
    expect(show(reload(hidden))).toMatchObject({ hidden: '/hoa-don /thu' });
    expect(removeSection(base(), 'tien', { in: 'section', id: 'tien' }, all)).toEqual(base());
  });

  it('đưa trang đang ẩn lại: về mục mặc định, hoặc đứng riêng nếu mục đó đã bị bớt', () => {
    const hidden = movePage(base(), '/hop-dong', { in: 'hidden' });
    expect(show(restorePage(hidden, '/hop-dong', DEFAULTS))).toEqual(show(base()));
    const gone = removeSection(base(), 'tien', { in: 'hidden' }, all);
    expect(show(restorePage(gone, '/thu', DEFAULTS))).toMatchObject({
      'van-hanh': 'khach[/coc /hop-dong /khach] /thu /mang',
      hidden: '/hoa-don',
    });
  });

  it('mục tự thêm bị bớt thì không để lại dấu trong cấu hình', () => {
    const own = addSection(base(), 'chat', newSectionId(), 'Của tôi');
    const section = own.groups[1]!.entries[0]!;
    if (section.kind !== 'section') throw new Error('thiếu mục vừa thêm');
    expect(menuValueToSave(removeSection(own, section.id, { in: 'hidden' }, all), DEFAULTS)).toBeNull();
  });
});

describe('lên/xuống từng bước', () => {
  const view = (layout: MenuLayout) => projectMenu(layout, DEFAULTS, all);
  const walk = (href: string, step: -1 | 1) => {
    let layout = base();
    const seen = [locatePage(layout, href)];
    for (let i = 0; i < 40; i += 1) {
      const slot = stepPage(view(layout), href, step);
      if (!slot) return { seen, layout, steps: i };
      layout = movePage(layout, href, slot.to, slot.place);
      seen.push(locatePage(layout, href));
    }
    throw new Error('đi mãi không tới mép');
  };

  it('một trang đi được từ đầu tới cuối menu, vào và ra từng mục chính, rồi dừng ở mép', () => {
    const down = walk('/tin', 1);
    const places = down.seen.map((place) => (place && 'id' in place ? `${place.in}:${place.id}` : ''));
    expect([...new Set(places)]).toEqual([
      'group:nhanh', 'group:chat', 'group:van-hanh', 'section:khach', 'section:tien',
    ]);
    expect(show(down.layout)['van-hanh']).toBe('khach[/coc /hop-dong /khach] tien[/hoa-don /thu] /mang /tin');
  });

  it('đi xuống rồi đi lên đúng bấy nhiêu bước thì về chỗ cũ', () => {
    let layout = base();
    for (const step of [1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1, -1] as const) {
      const slot = stepPage(view(layout), '/nay', step)!;
      layout = movePage(layout, '/nay', slot.to, slot.place);
    }
    expect(show(layout)).toEqual(show(base()));
  });

  it('mục chính chỉ đi giữa các mục cùng tầng và sang được nhóm khác', () => {
    let layout = base();
    const go = (id: string, step: -1 | 1) => {
      const slot = stepSection(view(layout), id, step);
      if (slot) layout = moveSection(layout, id, slot.groupId, slot.place);
      return Boolean(slot);
    };
    expect(go('tien', -1)).toBe(true);
    expect(show(layout)['van-hanh']).toBe('tien[/hoa-don /thu] khach[/coc /hop-dong /khach] /mang');
    expect(go('tien', -1)).toBe(true);
    expect(show(layout)['chat']).toBe('/zalo tien[/hoa-don /thu]');
    while (go('tien', -1)) { /* tới mép trên */ }
    expect(show(layout)['nhanh']).toBe('tien[/hoa-don /thu] /tin /nay');
  });

  it('nhóm trống vẫn là một chỗ dừng', () => {
    const layout = movePage(base(), '/zalo', { in: 'hidden' });
    const slot = stepPage(view(layout), '/nay', 1);
    expect(slot).toEqual({ to: { in: 'group', id: 'chat' }, place: {} });
  });
});
