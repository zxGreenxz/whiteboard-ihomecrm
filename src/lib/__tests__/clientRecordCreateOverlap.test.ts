// @vitest-environment node
// Mô phỏng nhiều form trong cùng một tab lưu chồng nhau trên mạng chập chờn: lệnh không tới, tới mà mất phản hồi, tới trễ dưới 2 phút, bị từ chối
// rõ. Mọi thứ rút từ hạt giống nên lần nào chạy cũng như nhau. Codex soát sáu lượt đều tìm ra thêm một thứ tự các bước làm tạo trùng mà test viết
// tay chưa có, nên ở đây máy tự xếp thứ tự. Hỏng hạt nào thì câu lỗi in lại từng bước của hạt đó.
// Để ngoài, vì có từ trước:
// - phiếu tạm đã gỡ mà CẢ lệnh tạo đầu phiếu cũ LẪN lệnh ghi dòng cũ cùng tới trễ thì phiếu đó hiện lại, trình duyệt không tự chặn được. Ở đây
//   lệnh tạo đầu phiếu tới sau khi phiếu đã gỡ thì coi như không tới;
// - xoá hay sửa bản ghi đúng lúc còn lệnh về chính nó trên đường;
// - khách, tài sản chưa form nào được báo đã lưu mà người dùng xoá trong danh sách, trong khi hai form cùng đang lưu lại nó: mỗi form tạo lại một bản.
//   Ở đây bản chưa form nào được báo thì người dùng chỉ sửa, không xoá.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
interface Reply { data: unknown; error: unknown }
const io = vi.hoisted(() => ({ from: undefined as unknown as (table: string) => unknown }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: (table: string) => io.from(table) } }));

import { createRecordOnce, createWithClientMemory, forgetUnconfirmedCreates } from '../clientRecordCreate';
import { createMaterialVoucherOnce, materialVoucherMatchKeys, sameVoucherHeader } from '../materialVoucherOutcome';

/** Rút số trong [0, 1) (mulberry32). */
const randomFrom = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
type Random = () => number;
const oneOf = <T,>(random: Random, ...items: [T, ...T[]]): T => items[Math.floor(random() * items.length)] ?? items[0];

let tables: Record<string, Row[]> = {};
const rows = (table: string) => (tables[table] ??= []);

/** Một loại bản ghi: người dùng gõ gì, sửa gì giữa hai lần bấm, lưu ra sao, và trên máy chủ đang có những nội dung nào. */
interface Kind<C> {
  /** Có đầu và dòng ghi bằng hai lệnh. */
  hasLines?: boolean;
  /** Lệnh đọc hay treo hai tới bốn phút, lệnh gỡ hay mất phản hồi: ngay trong một lượt đọc, lần khác kịp gỡ phiếu, đợi đủ hai phút rồi gửi lại đúng mã đó. */
  slowReads?: boolean;
  /** Người dùng mở danh sách, xoá hay sửa một bản đang có, vừa được báo đã lưu hay chưa, trong khi các form còn đang lưu đúng thứ đó. */
  touched?: boolean;
  /** Xoá chỉ đánh dấu đã xoá, và sửa được trong danh sách. Không khai thì xoá là xoá hẳn. */
  marksDeleted?: boolean;
  table: string;
  type: (random: Random) => C;
  edit: (content: C, random: Random) => C;
  save: (form: string, content: C) => Promise<{ id: string }>;
  stored: () => { id: string; content: C }[];
}
const text = (value: unknown) => String(value ?? '');

const customer: Kind<{ name: string; phone: string; idNumber: string; type: string }> = {
  table: 'customers', marksDeleted: true,
  type: random => ({ name: oneOf(random, 'An', 'Bình'), phone: oneOf(random, '', '111111', '222222'), idNumber: oneOf(random, '', 'Z'), type: oneOf(random, 'cá nhân', 'cá nhân', 'tổ chức') }),
  edit: (content, random) => ({ ...content, ...oneOf<Partial<typeof content>>(random, { phone: '111111' }, { phone: '222222' }, { idNumber: 'Z' }, { name: 'Bình' }, { type: 'tổ chức' }) }),
  save: async (form, content) => (await createWithClientMemory<{ id: string }>({
    table: 'customers', userId: 'u1', organizationId: 'o1', payload: { ...content }, person: content, entryKey: form, operation: 'tạo khách',
    personOf: row => ({ name: row.name, phone: row.phone, idNumber: row.idNumber, type: row.type }), describe: row => `Khách ${text(row.name)}`,
  })).row,
  stored: () => rows('customers').filter(row => !row.deleted_at).map(row => ({ id: text(row.id), content: { name: text(row.name), phone: text(row.phone), idNumber: text(row.idNumber), type: text(row.type) } })),
};

const asset: Kind<{ name: string; notes: string }> = {
  table: 'assets', marksDeleted: true,
  type: random => ({ name: oneOf(random, 'Quạt', 'Tủ'), notes: oneOf(random, '', 'cũ') }),
  edit: (content, random) => ({ ...content, ...oneOf<Partial<typeof content>>(random, { notes: '' }, { notes: 'cũ' }, { name: 'Tủ' }) }),
  save: async (_form, content) => (await createRecordOnce<{ id: string }>({
    table: 'assets', userId: 'u1', organizationId: 'o1', matchKeys: [`n:${content.name}`], payload: { ...content }, operation: 'tạo tài sản',
    sameAs: row => row.name === content.name && row.notes === content.notes, describe: row => `Tài sản ${text(row.name)}`,
  })).row,
  stored: () => rows('assets').filter(row => !row.deleted_at).map(row => ({ id: text(row.id), content: { name: text(row.name), notes: text(row.notes) } })),
};

/** Phiếu kiểm kê: chiều nhập hay xuất nằm ở đầu phiếu, số lượng ở dòng. Phiếu nhập, phiếu xuất đi cùng một đường. */
const voucher: Kind<{ type: string; quantity: number }> = {
  table: 'material_adjustments', hasLines: true,
  type: random => ({ type: oneOf(random, 'IN', 'IN', 'OUT'), quantity: oneOf(random, 3, 4) }),
  edit: (content, random) => ({ ...content, ...oneOf<Partial<typeof content>>(random, { quantity: 3 }, { quantity: 4 }, { type: 'OUT' }, { type: 'OUT', quantity: 7 - content.quantity }) }),
  save: async (form, content) => {
    const headerPayload = { type: content.type, organization_id: 'o1' };
    const items = [{ material_id: 'm1', quantity: content.quantity }, { material_id: 'm2', quantity: 1 }], compare = ['material_id', 'quantity'];
    return (await createMaterialVoucherOnce<{ id: string }>({
      headerTable: 'material_adjustments', lineTable: 'material_adjustment_items', parentColumn: 'adjustment_id', noun: 'Phiếu kiểm kê', operation: 'tạo phiếu kiểm kê',
      userId: 'u1', organizationId: 'o1', matchKeys: materialVoucherMatchKeys(form, [content.type], items, compare), headerPayload,
      sameHeader: row => sameVoucherHeader(row, headerPayload, ['type']), items, compare,
      // `sentAs`: dòng này gửi đi cho phiếu chiều nào. Nằm dưới phiếu khác chiều là sai: dòng nhập kho cũ thành dòng xuất.
      buildLines: header => items.map(item => ({ ...item, adjustment_id: header.id, sentAs: content.type })),
    })).header;
  },
  // Phiếu chưa có dòng không làm đổi tồn kho nên không tính.
  stored: () => rows('material_adjustments').flatMap(row => {
    const lines = rows('material_adjustment_items').filter(line => line.adjustment_id === row.id && line.material_id === 'm1');
    const strays = lines.filter(line => line.sentAs !== row.type).map(line => `, dòng của phiếu ${text(line.sentAs)}`);
    return lines.length ? [{ id: text(row.id), content: { type: text(row.type) + strays.join(''), quantity: lines.reduce((sum, line) => sum + Number(line.quantity), 0) } }] : [];
  }),
};

/** Phiếu kiểm kê, bốn form chỉ giành nhau hai nội dung: nhập 4 hay xuất 4. */
const slowVoucher: typeof voucher = {
  ...voucher, slowReads: true,
  type: random => ({ type: oneOf(random, 'IN', 'IN', 'OUT'), quantity: 4 }),
  edit: ({ type, quantity }) => ({ type: type === 'IN' ? 'OUT' : 'IN', quantity }),
};

const touched = <C,>(kind: Kind<C>): Kind<C> => ({ ...kind, touched: true });

let now = 0;
/** Cho mọi bước chờ đã xong chạy tiếp tới bước gọi máy chủ kế. */
const settle = () => new Promise<void>(resolve => { setImmediate(resolve); });

/** Chạy một hạt: trả về những điều sai, và ghi từng bước vào `log`. */
async function play<C>(kind: Kind<C>, seed: number, log: string[]): Promise<string[]> {
  const random = randomFrom(seed);
  const wrong: string[] = [];
  tables = {}; now = 1_800_000_000_000;
  forgetUnconfirmedCreates();
  const start = now;
  const note = (line: string) => { log.push(`${((now - start) / 1000).toFixed(1).padStart(6)}s ${line}`); };
  let queue: { at: number; run: () => void }[] = [];
  const after = (seconds: number, run: () => void) => { queue.push({ at: now + seconds * 1000, run }); };
  const sleep = (seconds: number) => new Promise<void>(resolve => { after(seconds, resolve); });
  // Phần lớn nhanh, đôi khi treo tới hơn hai phút.
  const latency = () => { const dice = random(); return dice < 0.6 ? 0.1 + random() : dice < 0.82 ? 1 + random() * 9 : dice < 0.94 ? 10 + random() * 50 : 60 + random() * 80; };

  const lostReply: Reply = { data: null, error: { message: 'TypeError: Load failed', details: '', hint: '', code: '' } };
  // Một phần ba số hạt của phiếu: mạng tốt, trừ lệnh ghi dòng hay tới trễ hoặc bị từ chối, và người dùng hay sửa phiếu. Có vậy mới đủ ca gỡ phiếu
  // tạm trong lúc dòng cũ còn trên đường.
  const troubledLines = !!kind.hasLines && (!!kind.slowReads || seed % 3 === 0);
  /** Ngưỡng của một lệnh: đứt hẳn, đứt mà sẽ tới trễ, bị từ chối, và từ đâu thì tới nơi nhưng mất phản hồi. */
  const odds = (what: string) => {
    if (what.startsWith('đọc')) { const lost = troubledLines ? 0.05 : 0.22; return { lost, late: lost, rejected: lost, unheard: 1 }; }
    if (kind.slowReads && what.startsWith('gỡ')) return { lost: 0.05, late: 0.1, rejected: 0.12, unheard: 0.55 };
    if (!troubledLines) return { lost: 0.24, late: 0.42, rejected: 0.47, unheard: 0.8 };
    return what.endsWith('_items') ? { lost: 0.05, late: 0.4, rejected: 0.75, unheard: 0.95 } : { lost: 0.05, late: 0.1, rejected: 0.12, unheard: 0.95 };
  };
  let calls = 0;
  /** Lệnh cũ chờ lọt vào ngay sau lệnh thứ `left` tới máy chủ: khe giữa hai lệnh liền nhau rất hẹp, chờ theo giờ thì gần như không bao giờ trúng. */
  let squeezing: { left: number; land: () => void }[] = [];
  /** Số lệnh về mỗi bản ghi còn trên đường, kể cả lệnh đã đứt mà sẽ tới trễ. */
  const flying = new Map<unknown, number>();
  const fly = (id: unknown, by: number) => { flying.set(id, (flying.get(id) ?? 0) + by); };
  /** Một lệnh về bản ghi `id`: `apply` chạy đúng lúc lệnh tới máy chủ; `late`: tới sau khi người gửi đã được báo mất mạng. */
  const send = async (what: string, id: unknown, apply: (late: boolean) => Reply) => {
    fly(id, 1);
    try { return await travel(what, id, apply); } finally { fly(id, -1); }
  };
  async function travel(what: string, id: unknown, apply: (late: boolean) => Reply): Promise<Reply> {
    const name = `#${++calls} ${what}`, dice = random(), { lost, late, rejected, unheard } = odds(what);
    const up = latency(), down = kind.slowReads && what.startsWith('đọc') && random() < 0.4 ? 120 + random() * 120 : latency();
    const arrive = (tooLate = false) => { const reply = apply(tooLate); note(`${name} tới máy chủ: ${JSON.stringify(reply.error ?? reply.data)}`); return reply; };
    const landLate = () => {
      let landed = false;
      fly(id, 1);
      const land = () => { if (!landed) { landed = true; arrive(true); fly(id, -1); } };
      after(random() * 115, land);
      if (random() < 0.5) squeezing.push({ left: 1 + Math.floor(random() * 12), land });
    };
    if (dice < lost) { await sleep(up); note(`${name} đứt, không tới`); return lostReply; }
    if (dice < late) { await sleep(up); note(`${name} đứt, sẽ tới trễ`); landLate(); return lostReply; }
    if (dice < rejected) { await sleep(up + down); note(`${name} bị từ chối`); return { data: null, error: { code: '42501', message: 'permission denied' } }; }
    await sleep(up);
    const reply = arrive();
    squeezing = squeezing.map(item => ({ ...item, left: item.left - 1 }));
    for (const item of squeezing) if (item.left === 0) item.land();
    await sleep(down);
    if (dice > unheard) { note(`${name} mất phản hồi`); return lostReply; }
    return reply;
  }
  const refused = (code: string, message: string): Reply => ({ data: null, error: { code, message } });
  const removed = new Set<unknown>();
  const erase = (table: string, id: unknown) => {
    tables = { ...tables, [table]: rows(table).filter(row => row.id !== id), material_adjustment_items: rows('material_adjustment_items').filter(line => line.adjustment_id !== id) };
    removed.add(id);
  };
  const insert = (table: string, payload: Row | Row[], late: boolean): Reply => {
    const list = [payload].flat();
    if (late && list.some(item => removed.has(item.id))) return lostReply;
    if (list.some(item => rows(table).some(row => row.id === item.id))) return refused('23505', `duplicate key value violates unique constraint "${table}_pkey"`);
    if (list.some(item => item.adjustment_id && !rows('material_adjustments').some(row => row.id === item.adjustment_id))) return refused('23503', 'violates foreign key constraint');
    rows(table).push(...list.map(item => ({ ...item })));
    return { data: Array.isArray(payload) ? list.map(item => ({ id: item.id })) : { ...payload }, error: null };
  };
  io.from = table => ({
    insert: (payload: Row | Row[]) => ({ select: () => {
      const run = () => send(`ghi ${table}`, Array.isArray(payload) ? payload[0]?.adjustment_id : payload.id, late => insert(table, payload, late));
      return Array.isArray(payload) ? run() : { single: run };
    } }),
    select: () => ({ eq: (column: string, value: unknown) => {
      const found = () => rows(table).filter(row => row[column] === value).map(row => ({ ...row }));
      return column === 'id' ? { maybeSingle: () => send(`đọc ${table}`, value, () => ({ data: found()[0] ?? null, error: null })) } : send(`đọc ${table}`, value, () => ({ data: found(), error: null }));
    } }),
    delete: () => ({ eq: (_column: string, id: unknown) => ({ select: () => ({ single: () => send(`gỡ ${table}`, id, () => {
      if (!rows(table).some(row => row.id === id)) return refused('PGRST116', 'no rows');
      erase(table, id);
      return { data: { id }, error: null };
    }) }) }) }),
  });

  const same = (a: C, b: C) => JSON.stringify(a) === JSON.stringify(b);
  /** Những nội dung người dùng đã được báo là có trên máy chủ: họ không nhập lại nữa. */
  let known: C[] = [];
  let reported: { id: string; content: C }[] = [];
  /** Mọi nội dung đã có người bấm lưu: thứ nằm trên máy chủ phải là một trong số đó, không phải đầu của bản này ghép với dòng của bản kia. */
  const typed: C[] = [];
  const first = kind.type(random);
  /** Mã các bản đã có form được báo là đã lưu. */
  const announced = new Set<string>();
  async function touch(who: string, pick: () => string | undefined) {
    let id = pick();
    while (id && flying.get(id)) { await sleep(15); id = pick(); }
    const before = kind.stored().filter(item => item.id === id);
    if (!before.length) return;
    if (kind.marksDeleted) {
      const change = announced.has(before[0]?.id ?? '') && random() < 0.5 ? { deleted_at: new Date(now).toISOString() } : { name: `Tên mới ${crypto.randomUUID()}` };
      note(`${who} sửa ${id} trong danh sách: ${JSON.stringify(change)}`);
      tables = { ...tables, [kind.table]: rows(kind.table).map(row => (row.id === id ? { ...row, ...change } : row)) };
    } else {
      note(`${who} xoá ${id} trong danh sách`);
      erase(kind.table, id);
    }
    typed.push(...kind.stored().filter(item => item.id === id).map(item => item.content));
    reported = reported.filter(item => item.id !== id);
    known = known.filter(item => !before.some(old => same(old.content, item)));
  }
  async function browse() {
    for (let visit = 0; visit < 4; visit += 1) {
      await sleep(random() * 120);
      await touch('người xem', () => oneOf(random, ...kind.stored().map(item => item.id) as [string, ...string[]]));
    }
  }
  async function form(name: string) {
    await sleep(random() * (seed % 2 ? 15 : 200));
    let content = random() < 0.6 ? first : kind.type(random);
    for (let press = 1; press <= 7 && !known.some(item => same(item, content)); press += 1) {
      note(`${name} bấm lưu lần ${press}: ${JSON.stringify(content)}`);
      typed.push(content);
      try {
        const { id } = await kind.save(name, content);
        const saved = kind.stored().find(item => item.id === id);
        note(`${name} được báo xong: ${id}`);
        announced.add(id);
        if (!saved || !same(saved.content, content)) wrong.push(`báo xong mà trên máy chủ là ${JSON.stringify(saved)}`);
        else reported.push(saved);
        known.push(content);
        if (kind.touched && random() < 0.6) {
          await sleep(random() * 60);
          await touch(name, () => id);
        }
        return;
      } catch (error) {
        const { message, recordIds } = error as { message: string; recordIds?: string[] };
        note(`${name} được báo: ${message}`);
        // Được báo mã một bản ghi đã có thì người dùng mở ra xem: thôi, hoặc thấy khác thứ mình đang nhập nên bấm lưu tiếp.
        if (recordIds) {
          known.push(...kind.stored().filter(item => recordIds.includes(item.id)).map(item => item.content));
          if (random() < 0.5) return;
        }
        const mustWait = message.includes('Đợi khoảng 2 phút');
        await sleep(mustWait ? 125 + random() * 60 : random() < 0.85 ? 1 + random() * 60 : 125 + random() * 60);
        if (!mustWait && random() < (troubledLines ? 0.6 : 0.35)) content = kind.edit(content, random);
      }
    }
  }
  const everyone = Promise.all([...Array.from({ length: kind.slowReads ? 4 : 2 + Math.floor(random() * 3) }, (_, index) => form(`form ${index + 1}`)), kind.touched ? browse() : undefined]);
  for (await settle(); queue.length; await settle()) {
    if (calls > 1_000) return ['hỏi máy chủ mãi không dừng'];
    const next = queue.reduce((soonest, item) => (item.at < soonest.at ? item : soonest));
    queue = queue.filter(item => item !== next);
    now = next.at;
    next.run();
  }
  await everyone;
  for (const { id, content } of reported) if (!kind.stored().some(item => item.id === id && same(item.content, content))) wrong.push(`đã báo xong rồi lại mất: ${id}`);
  for (const { id, content } of kind.stored()) if (!typed.some(item => same(item, content))) wrong.push(`không ai nhập mà lại có: ${id} ${JSON.stringify(content)}`);
  const contents = kind.stored().map(item => JSON.stringify(item.content));
  for (const twice of new Set(contents.filter((item, index) => contents.indexOf(item) !== index))) wrong.push(`hai bản cùng nội dung ${twice}`);
  return wrong;
}

beforeEach(() => { vi.spyOn(Date, 'now').mockImplementation(() => now); });
afterEach(() => { vi.restoreAllMocks(); });

it.each([['khách', customer], ['tài sản', asset], ['phiếu kiểm kê', voucher], ['phiếu kiểm kê, đọc chậm', slowVoucher],
  ['khách, có người sửa hay xoá', touched(customer)], ['tài sản, có người sửa hay xoá', touched(asset)], ['phiếu kiểm kê, có người xoá', touched(voucher)], ['phiếu kiểm kê, đọc chậm, có người xoá', touched(slowVoucher)]] as [string, Kind<unknown>][])('%s: 1.500 tình huống lưu chồng nhau, không tình huống nào ra hai bản hay báo xong sai', async (_name, kind) => {
  for (let seed = 1; seed <= 1_500; seed += 1) {
    const log: string[] = [];
    const wrong = await play(kind, seed, log);
    if (wrong.length) expect.fail(`Hạt ${seed}: ${wrong.join('; ')}\n${log.join('\n')}`);
  }
}, 60_000);
