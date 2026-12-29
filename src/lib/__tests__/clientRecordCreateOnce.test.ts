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

import { createRecordOnce, forgetUnconfirmed, forgetUnconfirmedCreates, otherUniqueConstraint, pickClientId, recordStep, rememberUnconfirmed } from '../clientRecordCreate';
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

  it('ba mươi món cùng mất phản hồi: bấm lại món nào cũng nhận đúng bản của món đó, không ra bản thứ hai', async () => {
    const names = Array.from({ length: 30 }, (_, index) => `Quạt ${index}`);
    io.modes = names.map(() => 'drop-after');
    for (const name of names) {
      io.readFails = 1;
      await expect(createRecordOnce(asset(name))).rejects.toMatchObject({ outcome: 'unknown' });
    }
    for (const name of names) await expect(createRecordOnce(asset(name))).resolves.toMatchObject({ replayed: true });
    expect(io.rows).toHaveLength(30);
  });

  it('tới nhưng mất phản hồi, đọc lại được ngay: nhận đúng bản ghi đó, không báo lỗi', async () => {
    io.modes = ['drop-after'];
    const created = await createRecordOnce(asset('Máy lạnh A'));
    expect(created).toMatchObject({ replayed: true, clientId: io.ids[0] });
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

  it('bản ghi của lần trước đã bị xoá, lần tạo lại cũng mất phản hồi: bấm nữa vẫn dùng mã của lần tạo lại, không ra bản thứ hai', async () => {
    io.modes = ['drop-after']; io.readFails = 1;
    await expect(createRecordOnce(asset('Máy lạnh A'))).rejects.toMatchObject({ outcome: 'unknown' });
    io.rows[0]!.deleted_at = '2026-12-29T01:00:00Z';
    io.modes = ['ok', 'drop-after']; io.afterRead = [() => { io.readFails = 1; }];
    await expect(createRecordOnce(asset('Máy lạnh A'))).rejects.toMatchObject({ outcome: 'unknown' });
    await createRecordOnce(asset('Máy lạnh A'));
    expect(io.rows.filter(row => !row.deleted_at)).toHaveLength(1);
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
  const lost = (...ids: string[]) => { for (const id of ids) recordStep('assets', 'u1', 'o1', { id, matchKeys: [] }, 'lost'); };
  const later = (minutes: number) => { vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + minutes * 60_000 }); };
  const gate = () => { let open = () => {}; const wait = new Promise<void>(resolve => { open = resolve; }); return { open, wait: () => wait }; };
  const washer = (draft: string) => ({ ...asset('Máy giặt'), matchKeys: ['n:máy giặt', draft] });
  const mustWait = { outcome: 'failure', message: expect.stringContaining('Đợi khoảng 2 phút') };
  afterEach(() => { vi.useRealTimers(); });
  beforeEach(() => { pending('cu', 'n:máy giặt'); pending('moi', 'n:quạt', 'n:máy giặt'); });

  it('mã cũ đã ghi đúng thứ này: nhận lại mã cũ dù mã khác mới hơn, không ra bản thứ hai', async () => {
    saved('cu', 'Máy giặt');
    await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ clientId: 'cu', replayed: true, prior: true });
    expect(io.rows).toHaveLength(1);
    expect(io.ids).toEqual([]);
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
    /**
     * «cu» đứt sau «moi» 15 giây. Lần lưu A hỏi ở giây 130 («cu» còn tới trễ được nên A dùng «cu»), lần lưu B hỏi ở giây 140 (không mã nào
     * còn nên B dùng «moi», mã trùng nhiều khoá hơn).
     */
    const overlap = () => {
      const sameSerial = (draft: string) => ({ ...asset('Máy giặt'), matchKeys: ['n:máy giặt', 's:z', draft] });
      recordStep('assets', 'u1', 'o1', { id: 'moi', matchKeys: ['s:z'] }, 'lost'); later(15 / 60); lost('cu'); later(115 / 60);
      const [first, second] = [gate(), gate()];
      io.afterRead = [first.wait, first.wait, second.wait, second.wait];
      const a = createRecordOnce(sameSerial('d:a'));
      later(10 / 60);
      const b = createRecordOnce(sameSerial('d:b'));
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
    // Codex soát lượt 6 (29/12/2026): dùng kết quả đọc cũ hơn lần lưu kia là ra bản thứ hai, có khi chỉ sau khi đợi 2 phút rồi bấm lại.
    it('B gửi xong trước bằng mã kia: A hỏi lại mã đó và nhận bản ghi của B, không bắt đợi', async () => {
      const { first, second, a, b } = overlap();
      second.open();
      await expect(b).resolves.toMatchObject({ clientId: 'moi', replayed: false });
      first.open();
      await expect(a).resolves.toMatchObject({ clientId: 'moi', replayed: true });
      expect(io.rows).toHaveLength(1);
    });
    it('A đã ghi mà chưa rõ kết quả, hơn 2 phút sau B mới nhận câu trả lời đọc từ trước đó: B hỏi lại, không ra bản thứ hai', async () => {
      const { first, second, a, b } = overlap();
      io.modes = ['drop-after'];
      io.readFails = 1;
      first.open();
      await expect(a).rejects.toMatchObject({ outcome: 'unknown' });
      later(125 / 60);
      second.open();
      await expect(b).resolves.toMatchObject({ clientId: 'cu', replayed: true });
      expect(io.rows).toHaveLength(1);
    });
    it('hai lần cùng hỏi xong, cùng chọn một mã rồi đều mất mạng: mã đó nhớ khoá của cả hai lần nhập', async () => {
      const { first, second, a, b } = overlap();
      io.modes = ['drop-before', 'drop-before'];
      io.readFails = 2;
      first.open(); second.open();
      for (const run of [a, b]) await expect(run).rejects.toMatchObject({ outcome: 'unknown' });
      for (const draft of ['d:a', 'd:b']) expect(pickClientId('assets', 'u1', 'o1', [draft]).id).toBe('cu');
    });
    it('hai mã cũ vừa có kết quả trong lúc A đang hỏi, C gửi cùng thứ bằng mã mới: A dùng chung mã mới đó', async () => {
      lost('cu', 'moi'); later(3);
      const [asked, sent] = [gate(), gate()];
      io.afterRead = [asked.wait, asked.wait];
      const a = createRecordOnce(washer('d:a'));
      for (const id of ['cu', 'moi']) forgetUnconfirmed('assets', 'u1', 'o1', id);
      io.beforeInsert = [sent.wait];
      const c = createRecordOnce(washer('d:c'));
      asked.open();
      await vi.waitFor(() => expect(io.ids).toHaveLength(2));
      sent.open();
      expect((await a).clientId).toBe((await c).clientId);
      expect(io.rows).toHaveLength(1);
    });
  });

  describe('hai lần gửi chung một mã', () => {
    /** Hai lần bấm liền nhau, lệnh nào cũng còn treo. */
    const together = async (first = asset('Máy giặt'), second = first) => {
      forgetUnconfirmedCreates();
      const [one, two] = [gate(), gate()];
      io.beforeInsert = [one.wait, two.wait];
      const a = createRecordOnce(first), b = createRecordOnce(second);
      for (const run of [a, b]) run.catch(() => {});
      await vi.waitFor(() => expect(io.ids).toHaveLength(2));
      return { one, two, a, b };
    };
    it('lần đầu xong, lần sau mất phản hồi: bấm lại vẫn gửi đúng mã đó, không ra bản thứ hai', async () => {
      const { one, two, a, b } = await together();
      one.open();
      await expect(a).resolves.toMatchObject({ replayed: false });
      io.modes = ['drop-before']; io.readFails = 1;
      two.open();
      await expect(b).rejects.toMatchObject({ outcome: 'unknown' });
      await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ replayed: true });
      expect(new Set(io.ids).size).toBe(1);
      expect(io.rows).toHaveLength(1);
    });
    it.each([
      ['form có dấu riêng', washer('d:a'), washer('d:b')],
      ['bảng không có dấu riêng', asset('Máy giặt'), asset('Máy giặt')],
    ])('lần khác ghi xong mà lần nhập này mất phản hồi, %s: bấm lại chỉ đọc một lượt là nhận ra bản đó, không gửi gì', async (_name, first, second) => {
      const { one, two, a, b } = await together(first, second);
      one.open(); await a;
      io.modes = ['drop-before']; io.readFails = 1;
      two.open();
      await expect(b).rejects.toMatchObject({ outcome: 'unknown' });
      const read = vi.fn();
      io.afterRead = [read, read];
      await expect(createRecordOnce(second)).resolves.toMatchObject({ replayed: true });
      expect(read).toHaveBeenCalledOnce();
      expect(io.ids).toHaveLength(2);
      expect(io.rows).toHaveLength(1);
    });
    // Mô phỏng ngẫu nhiên, 29/12/2026: dựng lại bằng mã cũ thì dòng hay phản hồi cũ của nó dính vào bản mới, có khi khác nội dung.
    it('bản lần khác ghi xong đã bị người dùng xoá: lệnh cũ còn có thể dựng nó lại thì dặn đợi, hết hạn thì tạo bằng mã mới', async () => {
      const { one, two, a, b } = await together(washer('d:a'), washer('d:b'));
      one.open(); await a;
      io.modes = ['drop-before']; io.readFails = 1;
      two.open();
      await expect(b).rejects.toMatchObject({ outcome: 'unknown' });
      io.rows = [];
      await expect(createRecordOnce(washer('d:b'))).rejects.toMatchObject(mustWait);
      later(3);
      const created = await createRecordOnce(washer('d:b'));
      expect(created.replayed).toBe(false);
      expect(io.ids.slice(0, 2)).not.toContain(created.clientId);
      expect(io.rows).toHaveLength(1);
    });
    it('bảng không có dấu riêng, một lần ghi xong, lần kia mất phản hồi rồi sửa nội dung: báo bản đã ghi, bấm lại nữa mới tạo', async () => {
      const { one, two, a, b } = await together();
      one.open();
      const { clientId } = await a;
      io.modes = ['drop-before']; io.readFails = 1;
      two.open();
      await expect(b).rejects.toMatchObject({ outcome: 'unknown' });
      const edited = { ...asset('Máy giặt'), sameAs: () => false };
      await expect(createRecordOnce(edited)).rejects.toMatchObject({ outcome: 'failure', recordIds: [clientId] });
      expect(io.rows).toHaveLength(1);
      await expect(createRecordOnce(edited)).resolves.toMatchObject({ replayed: false });
      expect(io.rows).toHaveLength(2);
    });
    it('một lần đứt từ lâu mà lần kia còn treo: mã đó vẫn có thể tới, mã khác vừa đứt thì phải đợi', async () => {
      io.modes = ['drop-before']; io.readFails = 1;
      const { one, two, a, b } = await together();
      one.open();
      await expect(a).rejects.toMatchObject({ outcome: 'unknown' });
      later(3);
      pending('khac', 'n:máy giặt', 'd:c'); lost('khac');
      await expect(createRecordOnce(washer('d:c'))).rejects.toMatchObject(mustWait);
      two.open();
      await b;
      later(3);
      await expect(createRecordOnce(washer('d:c'))).resolves.toMatchObject({ replayed: true });
      expect(io.rows).toHaveLength(1);
    });
  });

  it('lần bấm bị dừng giữ các mã đang xét cho đúng lần bấm lại, xong rồi thì thôi', async () => {
    await expect(createRecordOnce(asset('Máy giặt'))).rejects.toMatchObject(mustWait);
    lost('cu', 'moi'); later(3);
    await expect(createRecordOnce(washer('d:khac'))).resolves.toMatchObject({ clientId: 'moi', replayed: false });
    await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ clientId: 'moi', replayed: true });
    expect(io.rows).toHaveLength(1);
    // Lần sau nữa là một bản ghi mới cùng tên, không phải lần bấm lại.
    await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ clientId: 'cu', replayed: false });
    expect(io.rows).toHaveLength(2);
  });

  it('hai lần bấm cùng thứ này cùng đang hỏi: lần khác vừa lưu xong đúng thứ đó thì cả hai đều nhận bản ấy', async () => {
    lost('cu', 'moi'); later(3);
    const [one, two] = [gate(), gate()];
    io.afterRead = [one.wait, () => {}, two.wait, () => {}];
    const first = createRecordOnce(asset('Máy giặt'));
    await vi.waitFor(() => expect(io.afterRead).toHaveLength(2));
    const second = createRecordOnce(asset('Máy giặt'));
    await vi.waitFor(() => expect(io.afterRead).toHaveLength(0));
    saved('khac', 'Máy giặt'); pending('khac', 'n:máy giặt'); forgetUnconfirmed('assets', 'u1', 'o1', 'khac');
    one.open(); two.open();
    expect((await Promise.all([first, second])).map(item => item.clientId)).toEqual(['khac', 'khac']);
    expect(io.rows).toHaveLength(1);
  });

  it('thứ khác trùng tên vừa được lưu xong trong lúc đang hỏi: không báo nhầm bản đó, vẫn tạo đúng thứ đang nhập', async () => {
    lost('cu', 'moi'); later(3);
    io.afterRead = [() => { saved('khac', 'Máy giặt', 'cái khác'); pending('khac', 'n:máy giặt'); forgetUnconfirmed('assets', 'u1', 'o1', 'khac'); }];
    await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ clientId: 'moi', replayed: false });
    expect(io.rows).toHaveLength(2);
  });

  // Codex soát lượt 13 (29/12/2026): đọc thấy bản đó rồi còn phải đợi mã kia, trong lúc ấy người dùng mở danh sách sửa hay xoá đúng nó.
  describe('đọc thấy bản đã lưu rồi còn đợi mã khác trả lời, trong lúc đó người dùng đổi nó trong danh sách', () => {
    const press = (...during: (() => void)[]) => {
      lost('cu', 'moi'); later(3); saved('moi', 'Máy giặt');
      io.afterRead = [() => {}, ...during];
      return createRecordOnce(asset('Máy giặt'));
    };
    const edit = (fields: Record<string, unknown>) => () => { io.rows = io.rows.map(row => ({ ...row, ...fields })); };
    const again = () => { pending('cu', 'n:máy giặt'); recordStep('assets', 'u1', 'o1', { id: 'cu', matchKeys: [] }, 'refused'); };
    it.each([
      ['trong lượt hỏi đầu', [edit({ name: 'Tủ lạnh' })]],
      ['trong lượt chỉ hỏi lại mã kia', [again, edit({ name: 'Tủ lạnh' })]],
    ])('sửa thành thứ khác, %s: không báo là đã lưu, nêu mã để xem; bấm lại thì tạo', async (_name, during) => {
      await expect(press(...during)).rejects.toMatchObject({ outcome: 'failure', recordIds: ['moi'] });
      expect(io.ids).toEqual([]);
      await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ clientId: 'cu', replayed: false });
    });
    it('xoá: không báo là đã lưu, tạo lại bằng mã khác', async () => {
      await expect(press(edit({ deleted_at: '2026-12-29T07:00:00Z' }))).resolves.toMatchObject({ clientId: 'cu', replayed: false });
      expect(io.rows.filter(row => !row.deleted_at)).toEqual([expect.objectContaining({ id: 'cu', name: 'Máy giặt' })]);
    });
    it('hai bản giống hệt nhau cùng vừa được lưu xong: nhận một bản, không đọc lại bản này rồi bản kia mãi', async () => {
      const settle = () => { for (const id of ['mot', 'hai']) { saved(id, 'Máy giặt'); pending(id, 'n:máy giặt'); forgetUnconfirmed('assets', 'u1', 'o1', id); } };
      lost('cu', 'moi'); later(3);
      const spare = Array.from({ length: 9 }, () => () => {});
      // Hỏi quá nhiều thì cho mất mạng luôn, để vòng lặp không dừng thành phép thử đỏ chứ không treo máy.
      io.afterRead = [settle, ...spare, () => { io.readFails = Infinity; }];
      await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ replayed: true });
      // Hai mã đầu, hai mã vừa xuất hiện, rồi đọc lại đúng một bản.
      expect(io.afterRead).toHaveLength(6);
    });
    it('không đổi gì mà lần đọc sau cùng hỏng: chưa rõ, chưa gửi gì', async () => {
      await expect(press(() => { io.readFails = 1; })).rejects.toMatchObject({ outcome: 'unknown' });
      expect(io.ids).toEqual([]);
      await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ clientId: 'moi', replayed: true });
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

    it('chưa đọc được, nhưng trong lúc hỏi thì lần khác đã gửi lại đúng mã đó: dùng chung, không bắt bấm lại', async () => {
      lost('cu', 'moi', 'nhap'); later(3);
      io.readFails = 1;
      io.afterRead = [() => { pending('nhap', 'd:nhap'); }];
      await expect(createRecordOnce(own())).resolves.toMatchObject({ clientId: 'nhap', replayed: false });
      expect(io.rows).toHaveLength(1);
    });

    it('còn có thể tới trễ mà mã khác đã ghi đúng thứ này: dặn đợi; hết đường tới thì nhận mã kia', async () => {
      saved('cu', 'Máy giặt'); lost('nhap');
      await expect(createRecordOnce(own())).rejects.toMatchObject({ outcome: 'failure', message: expect.stringContaining('Đợi khoảng 2 phút') });
      later(3);
      await expect(createRecordOnce(own())).resolves.toMatchObject({ clientId: 'cu', replayed: true });
      expect(io.rows).toHaveLength(1);
    });

    // Mô phỏng ngẫu nhiên và Codex, 29/12/2026: bản đã đọc trước hay giữa lúc lần khác gỡ nó thì có thể đã biến mất.
    describe('trong khi đang hỏi, bản đó bị lần khác gỡ', () => {
      type Step = 'sent' | 'removing' | 'removed' | 'lost' | 'part' | 'known' | 'ba mươi lần khác' | 'ba phút';
      const run = (steps: readonly Step[]) => {
        for (const step of steps) {
          if (step === 'ba phút') later(3);
          else if (step !== 'ba mươi lần khác') recordStep('assets', 'u1', 'o1', { id: 'nhap', matchKeys: ['d:nhap'] }, step);
          else for (let index = 0; index < 30; index += 1) recordStep('assets', 'u1', 'o1', { id: `khac-${index}`, matchKeys: [`n:món ${index}`] }, 'lost');
        }
      };
      const press = (before: readonly Step[], during: readonly Step[]) => {
        lost('cu', 'moi'); later(3);
        saved('nhap', 'Tủ lạnh'); run(before);
        io.afterRead = [() => { run(during); io.rows = []; }];
        return createRecordOnce(own());
      };
      it.each([
        ['lệnh gỡ đang gửi', ['sent', 'lost'], ['sent', 'removing']],
        ['lệnh gỡ vừa đứt', ['sent', 'lost'], ['sent', 'removing', 'lost']],
        ['lệnh gỡ vừa đứt từ trước lúc hỏi', ['sent', 'removing', 'lost'], []],
        // Mã từng bị gỡ hụt một lần, rồi bộ nhớ chung quên nó giữa chừng.
        ['sau khi ba mươi lần lưu khác cùng mất mạng', ['removing', 'part'], ['ba mươi lần khác', 'sent', 'removing']],
        ['sau khi lần khác nữa đã ghi xong', ['removing', 'part'], ['sent', 'known', 'sent', 'removing']],
      ] as const)('%s: dặn đợi, không tin bản vừa đọc', async (_name, before, during) => {
        await expect(press(before, during)).rejects.toMatchObject(mustWait);
        expect(io.ids).toEqual([]);
      });
      // Có lần gửi lại được mã đó tức là đã đợi cho lệnh gỡ hết đường tới.
      it.each([
        ['lệnh gỡ đứt từ trước lúc hỏi', ['sent', 'removing', 'lost'], ['ba phút', 'sent']],
        ['lệnh gỡ gửi sau lúc hỏi', ['sent', 'lost'], ['sent', 'removing', 'lost', 'ba phút', 'sent']],
        ['sau khi ba mươi lần lưu khác cùng mất mạng', ['removing', 'part'], ['ba mươi lần khác', 'sent', 'removing', 'lost', 'ba phút', 'sent']],
      ] as const)('%s, đợi đủ rồi lần khác nữa đang gửi lại: dùng chung mã đó, không báo bản đã gỡ', async (_name, before, during) => {
        await expect(press(before, during)).resolves.toMatchObject({ clientId: 'nhap', replayed: false });
        expect(io.rows).toEqual([expect.objectContaining({ id: 'nhap', name: 'Máy giặt' })]);
      });
      it('lần khác đã gỡ xong: bỏ hẳn mã đó, kẻo dòng cũ của nó tới trễ dính vào bản mới', async () => {
        const { clientId } = await press(['lost'], ['sent', 'removing', 'removed']);
        expect(clientId).not.toBe('nhap');
        expect(io.rows).toEqual([expect.objectContaining({ id: clientId, name: 'Máy giặt' })]);
      });
    });

    // Mô phỏng ngẫu nhiên, 29/12/2026: đọc thấy rồi mà vẫn gửi lại, đúng lúc người dùng vừa xoá nó, thì thành bản thứ hai của mã «cu».
    it('đọc thấy mã đó đã ghi thứ khác, người dùng xoá ngay sau lần đọc cuối: chỉ báo, không dựng nó dậy; bấm lại nhận bản đúng', async () => {
      saved('nhap', 'Tủ lạnh'); saved('cu', 'Máy giặt');
      io.afterRead = [() => {}, () => {}, () => {}, () => { io.rows = io.rows.filter(row => row.id !== 'nhap'); }];
      await expect(createRecordOnce(own())).rejects.toMatchObject({ outcome: 'failure', recordIds: ['nhap'] });
      await expect(createRecordOnce(own())).resolves.toMatchObject({ clientId: 'cu', replayed: true });
      expect(io.ids).toEqual([]);
      expect(io.rows).toHaveLength(1);
    });

    // Codex soát lượt 12 (29/12/2026): mã đã rõ kết quả thì bộ nhớ chung quên nó, nên lúc hỏi và lúc xét đều «không có gì», trông như chưa đổi.
    it.each([
      ['ghi luôn được', ['sent', 'known']],
      ['ghi dòng bị từ chối, gỡ không được, rồi ghi được', ['sent', 'removing', 'part', 'sent', 'known']],
    ] as const)('mã kia đã rõ rồi có người xoá; trong khi đang hỏi lại, lần khác gửi đúng mã đó, %s: nhận bản ấy, không ra bản thứ hai', async (_name, steps) => {
      lost('cu', 'moi', 'nhap'); later(3);
      const step = (name: (typeof steps)[number]) => recordStep('assets', 'u1', 'o1', { id: 'cu', matchKeys: ['n:máy giặt'] }, name);
      io.afterRead = [() => { step('known'); }, () => {}, () => {}, () => { steps.forEach(step); saved('cu', 'Máy giặt'); }];
      await expect(createRecordOnce(own())).resolves.toMatchObject({ clientId: 'cu', replayed: true });
      expect(io.rows).toHaveLength(1);
    });

    it('lần khác đang dùng tiếp bản đã ghi xong thì người dùng xoá nó: hỏi lại rồi dặn đợi, không gửi chung lệnh tạo bằng mã đó', async () => {
      lost('cu', 'moi', 'nhap'); later(3);
      saved('cu', 'Máy giặt');
      io.afterRead = [() => { forgetUnconfirmed('assets', 'u1', 'o1', 'cu'); }, () => {}, () => {},
        () => { rememberUnconfirmed('assets', 'u1', 'o1', { id: 'cu', matchKeys: ['n:máy giặt'], written: true }); io.rows = []; }];
      await expect(createRecordOnce(own())).rejects.toMatchObject(mustWait);
      expect(io.ids).toEqual([]);
    });

    it('nhận bản lần khác vừa ghi xong, ghi tiếp phần con thì mất mạng, rồi bản đó bị xoá: bấm lại không dựng nó dậy', async () => {
      const voucher = { ...own(), isSaved: async () => true };
      lost('cu', 'moi', 'nhap'); later(3);
      io.afterRead = [() => { saved('cu', 'Máy giặt'); forgetUnconfirmed('assets', 'u1', 'o1', 'cu'); }];
      await expect(createRecordOnce(voucher)).resolves.toMatchObject({ clientId: 'cu', replayed: true });
      recordStep('assets', 'u1', 'o1', { id: 'cu', matchKeys: voucher.matchKeys }, 'lost');
      io.rows = []; later(3);
      expect((await createRecordOnce(voucher)).clientId).not.toBe('cu');
      expect(io.rows).toHaveLength(1);
    });

    it('phải đợi, trong lúc đó lần lưu khác nhận xong bản ghi kia và quên mã: bấm lại vẫn nhận ra nó, không ra bản thứ hai', async () => {
      saved('cu', 'Máy giặt'); lost('nhap');
      await expect(createRecordOnce(own())).rejects.toMatchObject(mustWait);
      await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ clientId: 'cu', replayed: true });
      lost('moi'); later(3);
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

  it('để quá một ngày thì quên mã: món cùng tên là một lượt tạo mới', () => {
    const reused = () => pickClientId('assets', 'u1', 'o1', ['n:máy giặt']).reused;
    later(23 * 60);
    expect(reused()).toBe(true);
    later(2 * 60);
    expect(reused()).toBe(false);
  });
  it('một ngày đó tính từ lúc lần gửi dừng, không phải lúc bắt đầu gửi', () => {
    later(23 * 60);
    lost('cu');
    later(2 * 60);
    expect(pickClientId('assets', 'u1', 'o1', ['n:máy giặt'])).toEqual({ id: 'cu', reused: true });
  });

  // Codex soát lượt 14 (29/12/2026): tab mở suốt một ngày, bấm lưu ngay trước mốc 24 giờ mà câu trả lời về sau mốc: máy quên đúng mã vừa đọc
  // thấy rồi tạo bản thứ hai.
  describe('mã tròn một ngày trong lúc lần bấm này đang hỏi', () => {
    const answers = (...late: (() => void)[]) => { lost('cu', 'moi'); saved('moi', 'Máy giặt'); later(24 * 60 - 1); io.afterRead = [() => {}, () => {}, ...late]; };
    const dropped = () => { later(2); throw new TypeError('Failed to fetch'); };
    it('đọc lại được: vẫn nhận bản đã lưu, không tạo thêm', async () => {
      answers(() => later(2));
      await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ clientId: 'moi', replayed: true });
      expect(io.ids).toEqual([]);
    });
    it('đọc lại hỏng: chưa rõ, chưa gửi gì; bấm lại vẫn nhận bản đó', async () => {
      answers(dropped);
      await expect(createRecordOnce(asset('Máy giặt'))).rejects.toMatchObject({ outcome: 'unknown' });
      await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ clientId: 'moi', replayed: true });
      expect(io.ids).toEqual([]);
    });
    it('đọc lại hỏng; form khác nhập đúng thứ đó: cũng còn nhận ra', async () => {
      answers(dropped);
      await expect(createRecordOnce(asset('Máy giặt'))).rejects.toMatchObject({ outcome: 'unknown' });
      await expect(createRecordOnce({ ...asset('Máy giặt'), matchKeys: ['n:máy giặt', 'e:form-khac'] })).resolves.toMatchObject({ clientId: 'moi', replayed: true });
      expect(io.ids).toEqual([]);
    });
    it('form khác bấm sau mốc, trong lúc lần này còn đang hỏi: cũng còn nhận ra', async () => {
      const other: Promise<unknown>[] = [];
      answers(() => { later(2); other.push(createRecordOnce({ ...asset('Máy giặt'), matchKeys: ['n:máy giặt', 'e:form-khac'] })); });
      await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ clientId: 'moi', replayed: true });
      await expect(other[0]).resolves.toMatchObject({ clientId: 'moi', replayed: true });
      expect(io.ids).toEqual([]);
    });
    it('máy ngủ hai ngày đúng lúc đang hỏi, mở lại thì câu trả lời hỏng: bấm lại vẫn nhận bản đó', async () => {
      answers(() => { later(2 * 24 * 60); throw new TypeError('Failed to fetch'); });
      await expect(createRecordOnce(asset('Máy giặt'))).rejects.toMatchObject({ outcome: 'unknown' });
      await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ clientId: 'moi', replayed: true });
      expect(io.ids).toEqual([]);
    });
    it('đọc lại hỏng rồi để quá một ngày nữa mới bấm lại: quên, là một lượt tạo mới', async () => {
      answers(dropped);
      await expect(createRecordOnce(asset('Máy giặt'))).rejects.toMatchObject({ outcome: 'unknown' });
      later(24 * 60 + 1);
      await expect(createRecordOnce(asset('Máy giặt'))).resolves.toMatchObject({ replayed: false, prior: false });
    });
  });

  it('mã này mới có phần đầu, mã kia đang được lần khác gửi: dùng chung mã đang gửi vì lần đó sẽ ghi cả phần con', async () => {
    lost('cu'); later(3); saved('cu', 'Máy giặt');
    await expect(createRecordOnce({ ...asset('Máy giặt'), isSaved: async () => 'part' })).resolves.toMatchObject({ clientId: 'moi' });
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
