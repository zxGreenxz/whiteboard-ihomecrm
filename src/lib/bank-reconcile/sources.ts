import { z } from 'zod';
import { BankError, readBank } from './service';

const id = z.guid();
const date = z.iso.date();
const time = z.iso.datetime({ offset: true });
const count = z.int().nonnegative();
const channel = z.object({ channel: z.enum(['sms', 'app', 'email']), senderRule: z.string(), observationId: id });
const account = z.object({ sourceId: id, bankCode: z.string(), tail4: z.string().regex(/^\d{3,4}$/).nullable() });
const books = z.array(z.object({ accountId: id, label: z.string(), k: count }));
const observation = account.extend({
  accountKey: id, observationId: id, channels: z.array(channel).min(1), active: z.boolean(), firstDay: date,
  n: count, status: z.enum(['unmapped','mapped','closed','revoked','no_tail','ambiguous_account','review_held']),
  mappingId: id.nullable(), receiverId: id.nullable(),
  books,
});
const mapping = account.extend({
  ...channel.shape, observationId: id.nullable(), mappingId: id, rev: count, receiverId: id,
  accountId: id, label: z.string(), singleAccount: z.boolean(), from: time, to: time.nullable(),
  seenAt: time.nullable(), gap: z.string().nullable(),
});
const page = z.object({
  books: books.optional(),
  rows: z.array(observation), next: z.object({ token: z.string(), id }).nullable(),
  remaining: count, inspecting: count, errors: count, paused: count, mappings: z.array(mapping),
});
const response = z.object({ queued: count, receiverId: id.optional(), replayed: z.boolean() });
type Page = z.infer<typeof page>;
export type Account = z.infer<typeof observation>;
export type Mapping = z.infer<typeof mapping>;
export type Catalog = Omit<Page, 'next'>;
type Span = { from: string; to: string };
type Target = { sourceId: string; orgId: string; accountId: string; rev: number };
type Command =
  | (Span & { action: 'inspect'; sourceId: string })
  | (Target & { action: 'manual'; singleAccount: true; from: string; reason: 'verified' })
  | (Target & z.infer<typeof channel> & { action: 'bind'; singleAccount: boolean; from: string;
      receiverId?: string; reason: 'verified' | 'correction' })
  | (Target & { mappingId: string } & ({ action: 'close'; to: string; reason: 'ended' }
      | { action: 'revoke'; reason: 'wrong_book' | 'wrong_source' }));

export function periods(to: string, from = '2026-10-09'): Span[] {
  const days = (d: number) => new Date(d).toISOString().slice(0, 10);
  const result: Span[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += 90 * 86400000) {
    result.push({ from: days(t), to: days(Math.min(t + 89 * 86400000, Date.parse(to))) });
  }
  return result;
}

function mergeAccount(first: Account, row: Account) {
  first.n += row.n;
  if (row.firstDay < first.firstDay) first.firstDay = row.firstDay;
  for (const item of row.channels) {
    if (!first.channels.some(c => c.channel === item.channel && c.senderRule === item.senderRule)) first.channels.push(item);
  }
  for (const book of row.books) {
    const known = first.books.find(b => b.accountId === book.accountId);
    if (known) known.k += book.k;
    else first.books.push(book);
  }
  first.books.sort((a, b) => b.k - a.k);
  if (row.status === 'ambiguous_account' || row.status === 'review_held') first.status = row.status;
}

export async function catalog(org: string, to: string, signal: AbortSignal): Promise<Catalog> {
  const groups = new Map<string, Account>();
  const bound = new Map<string, Mapping>();
  let choices: Account['books'] | undefined;
  const totals = { remaining: 0, inspecting: 0, paused: 0, errors: 0 };
  for (const span of periods(to)) {
    let c: Page['next'] = null;
    do {
      const data: Page = await readBank('sources', { f: { ...span, catalogOrgId: org }, c, n: 100 }, page, signal);
      if (!c) {
        choices = data.books;
        totals.remaining += data.remaining;
        totals.inspecting += data.inspecting;
        totals.paused += data.paused;
        totals.errors += data.errors;
        for (const m of data.mappings) {
          if (!m.to || Date.parse(m.to) > Date.now()) bound.set(m.mappingId, m);
        }
      }
      for (const row of data.rows) {
        const group = groups.get(row.accountKey);
        // Giữ đúng kênh đã gắn dù một kỳ khác còn tin chưa được xử lý.
        // Chỉ nối bằng mã do máy chủ trả, không suy từ ngân hàng và đuôi số.
        const mapped = [...bound.values()].find(m => m.mappingId === row.mappingId ||
          row.channels.some(c => c.observationId === m.observationId));
        if (group) mergeAccount(group, row);
        else groups.set(row.accountKey, row);
        if (mapped) {
          const current = group ?? row;
          current.mappingId = mapped.mappingId;
          current.receiverId = mapped.receiverId;
        }
      }
      if (c && data.next?.id === c.id) throw new BankError('invalid');
      c = data.next;
    } while (c);
  }
  return { ...totals, books: choices, rows: [...groups.values()], mappings: [...bound.values()] };
}

// Nếu mất phản hồi, chạy lại cùng danh sách và cùng mã cho từng thao tác.
// RPC chống lặp trả lại receiverId đã cấp cho kênh đầu.
export function plan(actions: Command[]) {
  const steps = actions.map(x => ({ q: crypto.randomUUID(), x }));
  return async (signal: AbortSignal) => {
    let receiverId: string | undefined;
    for (const { q, x } of steps) {
      const command = x.action === 'bind' && receiverId ? { ...x, receiverId } : x;
      const result = await readBank('map', { q, x: command }, response, signal);
      if (x.action === 'bind' || x.action === 'manual') {
        if (!result.receiverId) throw new BankError('invalid');
        receiverId = result.receiverId;
      }
    }
  };
}
export function inspect(sourceIds: string[], to: string) {
  return plan(sourceIds.flatMap(sourceId => periods(to).map(span => ({ action: 'inspect' as const, sourceId, ...span }))));
}

export function bindSource(orgId: string, sourceId: string, accountId: string, from: string) {
  return plan([{ action: 'manual', sourceId, orgId, accountId, from, singleAccount: true, reason: 'verified', rev: 0 }]);
}

// Gỡ lựa chọn chờ để có thể chọn lại trong ngày. Nếu tin đầu đã chốt, rev mới sẽ chặn yêu cầu cũ.
export function cancelSource(orgId: string, { sourceId, accountId, mappingId, rev }: Mapping) {
  return plan([{ action: 'revoke', reason: 'wrong_source', orgId, sourceId, accountId, mappingId, rev }]);
}

export function missingChannels(row: Account, mappings: Mapping[]) {
  return row.channels.filter(c => !mappings.some(m => m.sourceId === row.sourceId &&
    m.channel === c.channel && m.senderRule === c.senderRule));
}

export function bindAccount(orgId: string, row: Account, accountId: string, singleAccount: boolean, receiverId?: string) {
  if (!row.tail4 && !singleAccount) throw new BankError('invalid');
  return plan(row.channels.map(c => ({
    ...c, action: 'bind', sourceId: row.sourceId, orgId, accountId, singleAccount: !row.tail4,
    from: row.firstDay, reason: 'verified', rev: 0, ...(receiverId ? { receiverId } : {}),
  })));
}

export function changeBook(orgId: string, old: Mapping[], newBook?: string) {
  const to = new Date().toISOString();
  const actions: Command[] = old.map(({ sourceId, accountId, mappingId, rev }) => ({
    sourceId, orgId, accountId, mappingId, rev, ...(newBook
      ? { action: 'revoke' as const, reason: 'wrong_book' as const }
      : { action: 'close' as const, reason: 'ended' as const, to }),
  }));
  if (newBook) {
    for (const m of [...old].sort((a, b) => Date.parse(a.from) - Date.parse(b.from))) {
      if (!m.observationId || m.to) throw new BankError('invalid');
      actions.push({
        action: 'bind', orgId, accountId: newBook, sourceId: m.sourceId, observationId: m.observationId,
        channel: m.channel, senderRule: m.senderRule, singleAccount: m.singleAccount, from: m.from, rev: 0, reason: 'correction',
      });
    }
  }
  return plan(actions);
}
