// Đợt 9: `createRecordOnce` — tạo bản ghi thiết lập bằng mã do trình duyệt sinh, nhớ mã theo tab theo `matchKeys`.
// Ba kịch bản của plan (lệnh không tới máy chủ; tới nhưng mất phản hồi; trùng với bản ghi khác) cộng hàng rào: mã đã có mà
// không đọc thấy, đọc lại hỏng, lần trước ghi với thông tin khác.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Mode = 'ok' | 'drop-before' | 'drop-after';
const io = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  ids: [] as string[],
  modes: [] as string[],
  readFails: 0,
  /** Chạy theo lượt, sau khi máy chủ đã đọc (hoặc trước khi ghi) mà câu trả lời chưa về tới máy. */
  afterRead: [] as (() => void | Promise<void>)[],
  beforeInsert: [] as (() => Promise<void>)[],
  /** Chỉ mục duy nhất khác khoá chính: cột → tên chỉ mục. */
  unique: null as null | { column: string; name: string },
  hidden: new Set<string>(),
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: (table: string) => {
      let payload: Record<string, unknown> | undefined;
      let wantedId: unknown;
      const query = {
        insert: (value: Record<string, unknown>) => { payload = value; return query; },
        select: () => query,
        eq: (_column: string, value: unknown) => { wantedId = value; return query; },
        single: async () => {
          io.ids.push(String(payload?.id));
          await io.beforeInsert.shift()?.();
          const mode = (io.modes.shift() ?? 'ok') as Mode;
          if (mode === 'drop-before') throw new TypeError('Failed to fetch');
          if (io.rows.some(row => row.id === payload?.id)) return { data: null, error: { code: '23505', message: `duplicate key value violates unique constraint "${table}_pkey"` } };
          if (io.unique && io.rows.some(row => row[io.unique!.column] === payload?.[io.unique!.column])) {
            return { data: null, error: { code: '23505', message: `duplicate key value violates unique constraint "${io.unique.name}"` } };
          }
          io.rows.push(payload!);
          if (mode === 'drop-after') throw new TypeError('Failed to fetch');
          return { data: payload, error: null };
        },
        maybeSingle: async () => {
          if (io.readFails > 0) { io.readFails--; throw new TypeError('Failed to fetch'); }
          const row = io.rows.find(item => item.id === wantedId && !io.hidden.has(String(item.id)));
          await io.afterRead.shift()?.();
          return { data: row ?? null, error: null };
        },
      };
      return query;
    },
  },
}));

import { createRecordOnce, forgetUnconfirmedCreates, markLost, otherUniqueConstraint, pickClientId, rememberUnconfirmed } from '../clientRecordCreate';
import { FinancialAlreadyRecordedError, FinancialWorkflowError } from '../financialWorkflowError';

const asset = (name: string, note = '') => ({
  table: 'assets' as const, userId: 'u1', organizationId: 'o1', matchKeys: [`n:${name.toLowerCase()}`],
  payload: { name, notes: note, organization_id: 'o1' },
  operation: 'tạo tài sản', sameAs: (row: Record<string, unknown>) => row.name === name && row.notes === note,
  describe: (row: Record<string, unknown>) => `Tài sản ${String(row.name)}`,
});

beforeEach(() => { io.rows = []; io.ids = []; io.modes = []; io.readFails = 0; io.afterRead = []; io.beforeInsert = []; io.unique = null; io.hidden = new Set(); forgetUnconfirmedCreates(); });

describe('createRecordOnce', () => {
  it('lệnh không tới máy chủ: báo chưa rõ, bấm lại gửi đúng mã đó và tạo đúng một bản ghi', async () => {
    io.modes = ['drop-before'];
    await expect(createRecordOnce(asset('Máy lạnh A'))).rejects.toMatchObject({ outcome: 'unknown' });
    expect(io.rows).toHaveLength(0);
    const second = await createRecordOnce(asset('Máy lạnh A'));
    expect(second.replayed).toBe(false);
    expect(io.ids[1]).toBe(io.ids[0]);
    expect(io.rows).toHaveLength(1);
    expect(second.row.id).toBe(io.ids[0]);
  });

  it('tới nhưng mất phản hồi, đọc lại được ngay: nhận đúng bản ghi đó, không báo lỗi', async () => {
    io.modes = ['drop-after'];
    await expect(createRecordOnce(asset('Máy lạnh A'))).resolves.toMatchObject({ replayed: true, clientId: io.ids[0] });
    expect(io.rows).toHaveLength(1);
  });

  it('tới nhưng mất phản hồi và đọc lại hỏng: bấm lại nhận ra bản ghi của lần trước, không tạo bản thứ hai', async () => {
    io.modes = ['drop-after'];
    io.readFails = 1;
    await expect(createRecordOnce(asset('Máy lạnh A'))).rejects.toMatchObject({ outcome: 'unknown' });
    expect(io.rows).toHaveLength(1);
    const second = await createRecordOnce(asset('Máy lạnh A'));
    expect(second).toMatchObject({ replayed: true, clientId: io.ids[0] });
    expect(io.rows).toHaveLength(1);
  });

  it('xong rồi thì quên mã: lần tạo sau cùng tên là một bản ghi mới', async () => {
    await createRecordOnce(asset('Máy lạnh A'));
    await createRecordOnce(asset('Máy lạnh A'));
    expect(io.ids[1]).not.toBe(io.ids[0]);
    expect(io.rows).toHaveLength(2);
  });

  it('lần trước đã ghi với thông tin khác: báo mã đã có, không ghi thêm; lần bấm sau là lượt mới', async () => {
    io.modes = ['drop-after'];
    io.readFails = 1;
    await expect(createRecordOnce(asset('Máy lạnh A', 'cũ'))).rejects.toMatchObject({ outcome: 'unknown' });
    const error = await createRecordOnce(asset('Máy lạnh A', 'mới')).catch(e => e);
    expect(error).toBeInstanceOf(FinancialAlreadyRecordedError);
    expect(error.message).toContain(io.ids[0]);
    expect(io.rows).toHaveLength(1);
    await createRecordOnce(asset('Máy lạnh A', 'mới'));
    expect(io.ids[2]).not.toBe(io.ids[0]);
    expect(io.rows).toHaveLength(2);
  });

  it('đọc lại hỏng sau khi mất phản hồi: vẫn chưa rõ (không coi là chưa ghi), lần sau gửi lại đúng mã', async () => {
    io.modes = ['drop-after'];
    io.readFails = 1;
    const error = await createRecordOnce(asset('Máy lạnh A')).catch(e => e);
    expect(error).toBeInstanceOf(FinancialWorkflowError);
    expect(error.outcome).toBe('unknown');
    const second = await createRecordOnce(asset('Máy lạnh A'));
    expect(second.replayed).toBe(true);
    expect(io.rows).toHaveLength(1);
  });

  it('trùng tên với một bản ghi KHÁC (chỉ mục duy nhất ngoài khoá chính): trả nguyên lời từ chối, không báo «mã đã có»', async () => {
    io.unique = { column: 'name', name: 'idx_rooms_unique_name_per_building' };
    io.rows.push({ id: 'r-cu', name: 'P101' });
    const error = await createRecordOnce({ ...asset('P101'), table: 'rooms', payload: { name: 'P101' } }).catch(e => e);
    expect(error).not.toBeInstanceOf(FinancialWorkflowError);
    expect(error).toMatchObject({ code: '23505' });
    expect(io.rows).toHaveLength(1);
    // Lời từ chối rõ của một mã mới: quên mã, lần sau mã mới.
    io.unique = null;
    await createRecordOnce({ ...asset('P101'), table: 'rooms', payload: { name: 'P101' } });
    expect(io.ids[1]).not.toBe(io.ids[0]);
  });

  it('khoá chính đã có mà không đọc thấy (RLS ẩn): báo «đã có trên máy chủ», không tạo', async () => {
    io.modes = ['drop-after'];
    io.readFails = 1;
    await expect(createRecordOnce(asset('Máy lạnh A'))).rejects.toMatchObject({ outcome: 'unknown' });
    io.hidden.add(io.ids[0]);
    await expect(createRecordOnce(asset('Máy lạnh A'))).rejects.toBeInstanceOf(FinancialAlreadyRecordedError);
    expect(io.rows).toHaveLength(1);
  });

  it('không có khoá nhận dạng: mỗi lần bấm một mã mới (không nhớ)', async () => {
    io.modes = ['drop-before'];
    await expect(createRecordOnce({ ...asset('X'), matchKeys: [] })).rejects.toMatchObject({ outcome: 'unknown' });
    await createRecordOnce({ ...asset('X'), matchKeys: [] });
    expect(io.ids[1]).not.toBe(io.ids[0]);
  });
});

// Codex soát lượt 3 (29/12/2026): mã giữ khoá của mọi lần sửa nên nhiều mã chưa rõ có thể cùng khớp. Chọn mã mới nhất là gửi mã chưa tới
// máy chủ trong khi mã cũ đã ghi, ra bản ghi thứ hai.
describe('nhiều lần gửi chưa rõ cùng khớp', () => {
  const pending = (id: string, ...matchKeys: string[]) => rememberUnconfirmed('assets', 'u1', 'o1', { id, matchKeys });
  const saved = (id: string, name: string, notes = '') => { io.rows.push({ id, name, notes, organization_id: 'o1' }); };
  const lost = (...ids: string[]) => { for (const id of ids) markLost('assets', 'u1', 'o1', id); };
  const later = (minutes: number) => { vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + minutes * 60_000 }); };
  afterEach(() => { vi.useRealTimers(); });
  beforeEach(() => { pending('cu', 'n:máy giặt'); pending('moi', 'n:quạt', 'n:máy giặt'); });

  it('mã cũ đã ghi đúng thứ này: nhận lại mã cũ dù mã khác mới hơn, không ra bản thứ hai', async () => {
    saved('cu', 'Máy giặt');
    await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ clientId: 'cu', replayed: true, prior: true });
    expect(io.rows).toHaveLength(1);
    expect(io.ids).toEqual(['cu']);
  });

  it('chưa đọc được một mã: chưa gửi gì, báo chưa rõ và bấm lại được', async () => {
    saved('cu', 'Máy giặt');
    io.readFails = 2;
    const error = await createRecordOnce(asset('Máy giặt')).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(FinancialWorkflowError);
    expect(error).toMatchObject({ outcome: 'unknown' });
    expect(io.ids).toEqual([]);
    await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ clientId: 'cu', replayed: true });
    expect(io.rows).toHaveLength(1);
  });

  it('một mã đọc hỏng nhưng mã kia đã ghi đúng thứ này: dùng luôn mã đó', async () => {
    saved('moi', 'Máy giặt');
    io.readFails = 1;
    pending('cu', 'n:máy giặt');
    await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ clientId: 'moi', replayed: true });
    expect(io.rows).toHaveLength(1);
  });

  it('mã đã ghi thứ KHÁC được báo trước, lần bấm sau mới tạo', async () => {
    saved('cu', 'Máy giặt', 'cửa trên');
    await expect(createRecordOnce(asset('Máy giặt', 'cửa trước'))).rejects.toMatchObject({ outcome: 'failure', recordIds: ['cu'] });
    expect(io.rows).toHaveLength(1);
    await expect(createRecordOnce(asset('Máy giặt', 'cửa trước'))).resolves.toMatchObject({ clientId: 'moi', replayed: false });
    expect(io.rows).toHaveLength(2);
  });

  it('chưa mã nào tới máy chủ và không lệnh nào còn trên đường: gửi đúng một mã trong số đó, không sinh mã mới', async () => {
    lost('cu', 'moi'); later(3);
    await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ clientId: 'moi', replayed: false });
    expect(io.ids).toEqual(['moi']);
  });

  // Codex soát lượt 4 (29/12/2026): đọc thấy chưa có rồi gửi bằng mã này, lệnh cũ mang mã kia mới tới: ra bản thứ hai.
  it.each([
    ['hai lệnh vừa đứt kết nối', () => lost('cu', 'moi')],
    ['hai lệnh còn đang gửi', () => {}],
    ['một lệnh còn đang gửi từ lâu, một lệnh vừa đứt', () => { later(30); lost('moi'); }],
  ])('%s: dừng và dặn đợi, chưa gửi gì; lệnh cũ tới trễ rồi bấm lại vẫn một bản', async (_name, arrange) => {
    arrange();
    const error = await createRecordOnce(asset('Máy giặt')).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ outcome: 'failure', message: expect.stringMatching(/Chưa gửi thêm gì.*Đợi khoảng 2 phút/) });
    expect(io.ids).toEqual([]);
    saved('cu', 'Máy giặt'); lost('cu', 'moi'); later(3);
    await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ clientId: 'cu', replayed: true });
    expect(io.rows).toHaveLength(1);
  });

  it.each(['cu', 'moi'])('chỉ còn lệnh mang mã «%s» có thể tới trễ: dùng lại đúng mã đó để khoá chính chặn bản thứ hai', async id => {
    lost('cu', 'moi'); later(3); lost(id);
    await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ clientId: id, replayed: false });
    expect(io.ids).toEqual([id]);
  });

  // Codex soát lượt 5 (29/12/2026): xét hạn 2 phút SAU khi đọc xong thì lệnh tới đúng lúc đang đọc bị coi là không tới nữa.
  it('lệnh cũ tới đúng lúc đang hỏi, hỏi xong thì nó vừa quá 2 phút: vẫn dùng mã của nó, không ra bản thứ hai', async () => {
    lost('cu', 'moi'); later(3); lost('cu'); later(119 / 60);
    io.afterRead = [() => {}, () => { saved('cu', 'Máy giặt'); later(2 / 60); }];
    await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ clientId: 'cu', replayed: true });
    expect(io.rows).toHaveLength(1);
  });

  describe('hai lần lưu chạy chồng nhau, giữa chừng thì một lệnh cũ quá 2 phút', () => {
    const gate = () => { let open = () => {}; const wait = new Promise<void>(resolve => { open = resolve; }); return { open, wait: () => wait }; };
    const washer = (draft: string) => ({ ...asset('Máy giặt'), matchKeys: ['n:máy giặt', draft] });
    /** «cu» đứt sau «moi» 15 giây. Lần lưu A hỏi ở giây 130 («cu» còn tới trễ được), lần lưu B hỏi ở giây 140 (không mã nào còn). */
    const overlap = () => {
      lost('moi'); later(15 / 60); lost('cu'); later(115 / 60);
      const [first, second] = [gate(), gate()];
      io.afterRead = [first.wait, first.wait, second.wait, second.wait];
      const a = createRecordOnce(washer('d:a'));
      later(10 / 60);
      const b = createRecordOnce(washer('d:b'));
      for (const run of [a, b]) run.catch(() => {});
      return { first, second, a, b };
    };
    it('A gửi xong rồi B mới hỏi xong: B nhận bản ghi của A', async () => {
      const { first, second, a, b } = overlap();
      first.open();
      await expect(a).resolves.toMatchObject({ clientId: 'cu', replayed: false });
      second.open();
      await expect(b).resolves.toMatchObject({ clientId: 'cu', replayed: true });
      expect(io.rows).toHaveLength(1);
    });
    it('A đang gửi thì B hỏi xong: B dùng đúng mã A đang gửi, và mã đó nhớ khoá của cả hai lần nhập', async () => {
      const { first, second, a, b } = overlap();
      const sending = gate();
      io.beforeInsert = [sending.wait];
      first.open();
      await vi.waitFor(() => expect(io.ids).toEqual(['cu']));
      io.modes = ['drop-before'];
      second.open();
      await expect(b).rejects.toMatchObject({ outcome: 'unknown' });
      expect(io.ids).toEqual(['cu', 'cu']);
      for (const draft of ['d:a', 'd:b']) expect(pickClientId('assets', 'u1', 'o1', [draft]).id).toBe('cu');
      sending.open();
      await expect(a).resolves.toMatchObject({ clientId: 'cu', replayed: false });
      expect(io.rows).toHaveLength(1);
    });
    it('hai lần cùng hỏi xong một lúc: vẫn chọn chung một mã', async () => {
      const { first, second, a, b } = overlap();
      first.open(); second.open();
      const [one, two] = await Promise.all([a, b]);
      expect([one.clientId, two.clientId]).toEqual(['cu', 'cu']);
      expect(io.rows).toHaveLength(1);
    });
    it('B chọn xong trước và chọn mã khác: A dừng, dặn đợi, không gửi thêm', async () => {
      const { first, second, a, b } = overlap();
      second.open();
      await expect(b).resolves.toMatchObject({ clientId: 'moi' });
      first.open();
      await expect(a).rejects.toMatchObject({ outcome: 'failure', message: expect.stringContaining('Đợi khoảng 2 phút') });
      expect(io.rows).toHaveLength(1);
    });
  });

  describe('mã của chính lần nhập này', () => {
    const own = (note = '') => ({ ...asset('Máy giặt', note), matchKeys: ['n:máy giặt', 'd:nhap'] });
    beforeEach(() => { pending('nhap', 'd:nhap', 'n:tủ lạnh'); });

    it('đã ghi thứ khác: báo nó trước, dù mã khác đã ghi đúng thứ này; bấm lại mới nhận mã kia', async () => {
      saved('nhap', 'Tủ lạnh'); saved('cu', 'Máy giặt');
      await expect(createRecordOnce(own())).rejects.toMatchObject({ outcome: 'failure', recordIds: ['nhap'] });
      await expect(createRecordOnce(own())).resolves.toMatchObject({ clientId: 'cu', replayed: true });
      expect(io.rows).toHaveLength(2);
    });

    it('chưa đọc được: dừng, không nhận vội bản ghi của lần khác', async () => {
      saved('cu', 'Máy giặt');
      io.readFails = 1;
      await expect(createRecordOnce(own())).rejects.toMatchObject({ outcome: 'unknown' });
      expect(io.ids).toEqual([]);
    });

    it('còn có thể tới trễ mà mã khác đã ghi đúng thứ này: dặn đợi; hết đường tới thì nhận mã kia', async () => {
      saved('cu', 'Máy giặt'); lost('nhap');
      await expect(createRecordOnce(own())).rejects.toMatchObject({ outcome: 'failure', message: expect.stringContaining('Đợi khoảng 2 phút') });
      later(3);
      await expect(createRecordOnce(own())).resolves.toMatchObject({ clientId: 'cu', replayed: true });
      expect(io.rows).toHaveLength(1);
    });
  });

  it('thứ tự mã: của chính form này, rồi trùng nhiều khoá hơn, rồi mới hơn', () => {
    forgetUnconfirmedCreates();
    pending('form', 'e:1', 'n:a'); pending('hai-khoa', 'n:a', 'p:1'); pending('sau-cung', 'n:a');
    const pick = (...matchKeys: string[]) => pickClientId('assets', 'u1', 'o1', matchKeys);
    expect(pick('e:1', 'n:a', 'p:1').id).toBe('form');
    expect(pick('n:a', 'p:1').id).toBe('hai-khoa');
    expect(pick('n:a').id).toBe('sau-cung');
    expect(pick('n:b').reused).toBe(false);
  });

  it('mã mới có phần đầu trên máy chủ thì ghi tiếp vào đó, không mở bản ghi khác', async () => {
    lost('cu', 'moi'); saved('cu', 'Máy giặt');
    await expect(createRecordOnce({ ...asset('Máy giặt'), isSaved: async () => 'part' })).resolves.toMatchObject({ clientId: 'cu', prior: true });
    expect(io.rows).toHaveLength(1);
  });
});

describe('otherUniqueConstraint', () => {
  it('chỉ nhận 23505 nêu tên chỉ mục khác khoá chính của đúng bảng', () => {
    expect(otherUniqueConstraint({ code: '23505', message: 'duplicate key value violates unique constraint "rooms_pkey"' }, 'rooms')).toBe(false);
    expect(otherUniqueConstraint({ code: '23505', message: 'duplicate key value violates unique constraint "idx_rooms_unique_name_per_building"' }, 'rooms')).toBe(true);
    expect(otherUniqueConstraint({ code: '23505', message: 'duplicate key' }, 'rooms')).toBe(false);
    expect(otherUniqueConstraint({ code: '23503', message: 'violates unique constraint "x"' }, 'rooms')).toBe(false);
  });
});
