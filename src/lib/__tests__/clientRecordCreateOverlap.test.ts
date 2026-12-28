// @vitest-environment node
// Mô phỏng nhiều form trong cùng một tab lưu chồng nhau trên mạng chập chờn: lệnh không tới, tới mà mất phản hồi, tới trễ dưới 2 phút, bị từ chối
// rõ. Mọi thứ rút từ hạt giống nên lần nào chạy cũng như nhau. Codex soát sáu lượt đều tìm ra thêm một thứ tự các bước làm tạo trùng mà test viết
// tay chưa có, nên ở đây máy tự xếp thứ tự. Hỏng hạt nào thì câu lỗi in lại từng bước của hạt đó.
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
  type: (random: Random) => C;
  edit: (content: C, random: Random) => C;
  save: (form: string, content: C) => Promise<{ id: string }>;
  stored: () => { id: string; content: C }[];
}
const text = (value: unknown) => String(value ?? '');

const customer: Kind<{ name: string; phone: string; idNumber: string }> = {
  type: random => ({ name: oneOf(random, 'An', 'Bình'), phone: oneOf(random, '', '111111', '222222'), idNumber: oneOf(random, '', 'Z') }),
  edit: (content, random) => ({ ...content, ...oneOf<Partial<typeof content>>(random, { phone: '111111' }, { phone: '222222' }, { idNumber: 'Z' }, { name: 'Bình' }) }),
  save: async (form, content) => (await createWithClientMemory<{ id: string }>({
    table: 'customers', userId: 'u1', organizationId: 'o1', payload: { ...content }, person: content, entryKey: form, operation: 'tạo khách',
    personOf: row => ({ name: row.name, phone: row.phone, idNumber: row.idNumber }), describe: row => `Khách ${text(row.name)}`,
  })).row,
  stored: () => rows('customers').map(row => ({ id: text(row.id), content: { name: text(row.name), phone: text(row.phone), idNumber: text(row.idNumber) } })),
};

const asset: Kind<{ name: string; notes: string }> = {
  type: random => ({ name: oneOf(random, 'Quạt', 'Tủ'), notes: oneOf(random, '', 'cũ') }),
  edit: (content, random) => ({ ...content, ...oneOf<Partial<typeof content>>(random, { notes: '' }, { notes: 'cũ' }, { name: 'Tủ' }) }),
  save: async (_form, content) => (await createRecordOnce<{ id: string }>({
    table: 'assets', userId: 'u1', organizationId: 'o1', matchKeys: [`n:${content.name}`], payload: { ...content }, operation: 'tạo tài sản',
    sameAs: row => row.name === content.name && row.notes === content.notes, describe: row => `Tài sản ${text(row.name)}`,
  })).row,
  stored: () => rows('assets').map(row => ({ id: text(row.id), content: { name: text(row.name), notes: text(row.notes) } })),
};

const voucher: Kind<{ notes: string; quantity: number }> = {
  type: random => ({ notes: oneOf(random, '', '', 'A'), quantity: oneOf(random, 3, 4) }),
  edit: (content, random) => ({ ...content, ...oneOf<Partial<typeof content>>(random, { quantity: 3 }, { quantity: 4 }, { notes: 'A' }) }),
  save: async (form, content) => {
    const headerPayload = { purchase_date: '2026-12-29', supplier_id: null, notes: content.notes, organization_id: 'o1' };
    const items = [{ material_id: 'm1', quantity: content.quantity }, { material_id: 'm2', quantity: 1 }], compare = ['material_id', 'quantity'];
    return (await createMaterialVoucherOnce<{ id: string }>({
      headerTable: 'material_purchases', lineTable: 'material_purchase_items', parentColumn: 'purchase_id', noun: 'Phiếu nhập', operation: 'tạo phiếu nhập',
      userId: 'u1', organizationId: 'o1', matchKeys: materialVoucherMatchKeys(form, Object.values(headerPayload), items, compare), headerPayload,
      sameHeader: row => sameVoucherHeader(row, headerPayload, ['purchase_date', 'supplier_id', 'notes']), items, compare,
      buildLines: header => items.map(item => ({ ...item, purchase_id: header.id })),
    })).header;
  },
  // Phiếu chưa có dòng không làm đổi tồn kho nên không tính.
  stored: () => rows('material_purchases').flatMap(row => {
    const lines = rows('material_purchase_items').filter(line => line.purchase_id === row.id && line.material_id === 'm1');
    return lines.length ? [{ id: text(row.id), content: { notes: text(row.notes), quantity: lines.reduce((sum, line) => sum + Number(line.quantity), 0) } }] : [];
  }),
};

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
  let calls = 0;
  /** Một lệnh qua mạng: `apply` chạy đúng lúc lệnh tới máy chủ. */
  async function send(what: string, apply: () => Reply): Promise<Reply> {
    const name = `#${++calls} ${what}`, dice = random();
    const [up, down] = [latency(), latency()];
    const arrive = () => { const reply = apply(); note(`${name} tới máy chủ: ${JSON.stringify(reply.error ?? reply.data)}`); return reply; };
    if (what.startsWith('đọc') ? dice < 0.22 : dice < 0.24) { await sleep(up); note(`${name} đứt, không tới`); return lostReply; }
    if (!what.startsWith('đọc') && dice < 0.42) { await sleep(up); note(`${name} đứt, sẽ tới trễ`); after(random() * 115, arrive); return lostReply; }
    if (!what.startsWith('đọc') && dice < 0.47) { await sleep(up + down); note(`${name} bị từ chối`); return { data: null, error: { code: '42501', message: 'permission denied' } }; }
    await sleep(up);
    const reply = arrive();
    await sleep(down);
    if (!what.startsWith('đọc') && dice > 0.8) { note(`${name} mất phản hồi`); return lostReply; }
    return reply;
  }
  const refused = (code: string, message: string): Reply => ({ data: null, error: { code, message } });
  const insert = (table: string, payload: Row | Row[]): Reply => {
    const list = [payload].flat();
    if (list.some(item => rows(table).some(row => row.id === item.id))) return refused('23505', `duplicate key value violates unique constraint "${table}_pkey"`);
    if (list.some(item => item.purchase_id && !rows('material_purchases').some(row => row.id === item.purchase_id))) return refused('23503', 'violates foreign key constraint');
    rows(table).push(...list.map(item => ({ ...item })));
    return { data: Array.isArray(payload) ? list.map(item => ({ id: item.id })) : { ...payload }, error: null };
  };
  io.from = table => ({
    insert: (payload: Row | Row[]) => ({ select: () => {
      const run = () => send(`ghi ${table}`, () => insert(table, payload));
      return Array.isArray(payload) ? run() : { single: run };
    } }),
    select: () => ({ eq: (column: string, value: unknown) => {
      const found = () => rows(table).filter(row => row[column] === value).map(row => ({ ...row }));
      return column === 'id' ? { maybeSingle: () => send(`đọc ${table}`, () => ({ data: found()[0] ?? null, error: null })) } : send(`đọc ${table}`, () => ({ data: found(), error: null }));
    } }),
    delete: () => ({ eq: (_column: string, id: unknown) => ({ select: () => ({ single: () => send(`gỡ ${table}`, () => {
      if (!rows(table).some(row => row.id === id)) return refused('PGRST116', 'no rows');
      tables = { ...tables, [table]: rows(table).filter(row => row.id !== id), material_purchase_items: rows('material_purchase_items').filter(line => line.purchase_id !== id) };
      return { data: { id }, error: null };
    }) }) }) }),
  });

  const same = (a: C, b: C) => JSON.stringify(a) === JSON.stringify(b);
  /** Những nội dung người dùng đã được báo là có trên máy chủ: họ không nhập lại nữa. */
  const known: C[] = [];
  const reported: { id: string; content: C }[] = [];
  const first = kind.type(random);
  async function form(name: string) {
    await sleep(random() * (seed % 2 ? 15 : 200));
    let content = random() < 0.6 ? first : kind.type(random);
    for (let press = 1; press <= 7 && !known.some(item => same(item, content)); press += 1) {
      note(`${name} bấm lưu lần ${press}: ${JSON.stringify(content)}`);
      try {
        const { id } = await kind.save(name, content);
        const saved = kind.stored().find(item => item.id === id);
        note(`${name} được báo xong: ${id}`);
        if (!saved || !same(saved.content, content)) wrong.push(`báo xong mà trên máy chủ là ${JSON.stringify(saved)}`);
        else reported.push(saved);
        known.push(content);
        return;
      } catch (error) {
        const { message, recordIds } = error as { message: string; recordIds?: string[] };
        note(`${name} được báo: ${message}`);
        // Được báo mã một bản ghi đã có thì người dùng mở ra xem, không nhập lại nữa.
        if (recordIds) { known.push(...kind.stored().filter(item => recordIds.includes(item.id)).map(item => item.content)); return; }
        const mustWait = message.includes('Đợi khoảng 2 phút');
        await sleep(mustWait ? 125 + random() * 60 : random() < 0.85 ? 1 + random() * 60 : 125 + random() * 60);
        if (!mustWait && random() < 0.35) content = kind.edit(content, random);
      }
    }
  }
  const everyone = Promise.all(Array.from({ length: 2 + Math.floor(random() * 3) }, (_, index) => form(`form ${index + 1}`)));
  for (await settle(); queue.length; await settle()) {
    const next = queue.reduce((soonest, item) => (item.at < soonest.at ? item : soonest));
    queue = queue.filter(item => item !== next);
    now = next.at;
    next.run();
  }
  await everyone;
  for (const { id, content } of reported) if (!kind.stored().some(item => item.id === id && same(item.content, content))) wrong.push(`đã báo xong rồi lại mất: ${id}`);
  const contents = kind.stored().map(item => JSON.stringify(item.content));
  for (const twice of new Set(contents.filter((item, index) => contents.indexOf(item) !== index))) wrong.push(`hai bản cùng nội dung ${twice}`);
  return wrong;
}

beforeEach(() => { vi.spyOn(Date, 'now').mockImplementation(() => now); });
afterEach(() => { vi.restoreAllMocks(); });

/** Hạt ngoài dải 1–1.500 từng lộ ca hiếm hơn: mỗi hạt giữ một hàng rào mà dải đó chưa chạm tới. */
const RARE_SEEDS = [1_705, 5_205, 21_926, 23_801, 32_435, 97_932, 193_468];

it.each([['khách', customer], ['tài sản', asset], ['phiếu nhập vật tư', voucher]] as [string, Kind<unknown>][])('%s: hơn 1.500 tình huống lưu chồng nhau, không tình huống nào ra hai bản hay báo xong sai', async (_name, kind) => {
  for (const seed of [...Array.from({ length: 1_500 }, (_, index) => index + 1), ...RARE_SEEDS]) {
    const log: string[] = [];
    const wrong = await play(kind, seed, log);
    if (wrong.length) expect.fail(`Hạt ${seed}: ${wrong.join('; ')}\n${log.join('\n')}`);
  }
}, 60_000);
