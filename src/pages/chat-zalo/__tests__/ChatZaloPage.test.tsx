// @vitest-environment jsdom
// Dựng cả trang, mọi hook chạy thật trên một cơ sở dữ liệu giả: kiểm chỗ nối giữa danh sách, cuộc chat, hồ sơ, nick và các hộp.
import { act, cleanup, fireEvent, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { BrowserRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  /** Dòng của từng bảng, xếp sẵn đúng thứ tự máy chủ trả. */
  tables: {} as Record<string, Record<string, unknown>[]>,
  /** Bảng đang không đọc được. */
  broken: new Set<string>(),
  answers: {} as Record<string, (args: Record<string, unknown>) => unknown>,
  calls: [] as { name: string; args: Record<string, unknown> }[],
  reads: [] as string[],
  may: {} as Record<string, boolean>,
  org: 'cty',
}));
vi.mock('@/integrations/supabase/client', () => {
  /** Cột có thể nằm trong bảng nối kèm, ví dụ «contracts.status». */
  const value = (row: Row, column: string) => column.split('.').reduce<unknown>((at, key) => (at as Row | undefined)?.[key], row);
  const read = (table: string) => {
    let rows = [...db.tables[table] ?? []];
    let one = false;
    const keep = (test: (row: Row) => boolean) => { rows = rows.filter(test); return chain; };
    const same = () => chain;
    const chain = {
      select: same, order: same, or: same, not: same, is: same, gt: same, gte: same, lte: same,
      eq: (column: string, value: unknown) => keep(row => !(column in row) || row[column] === value),
      in: (column: string, values: unknown[]) => keep(row => { const own = value(row, column); return own === undefined || values.includes(own); }),
      limit: (count: number) => { rows = rows.slice(0, count); return chain; },
      range: (from: number, to: number) => { rows = rows.slice(from, to + 1); return chain; },
      single: () => { one = true; return chain; },
      maybeSingle: () => { one = true; return chain; },
      then: (done: (answer: unknown) => unknown, failed?: (reason: unknown) => unknown) => {
        db.reads.push(table);
        const answer = db.broken.has(table) ? { data: null, error: new Error(`Không đọc được ${table}`), count: null }
          : { data: one ? rows[0] ?? null : rows, error: null, count: rows.length };
        return Promise.resolve(answer).then(done, failed);
      },
    };
    return chain;
  };
  return {
    supabase: {
      from: read,
      rpc: async (name: string, args: Row = {}) => { db.calls.push({ name, args }); return { data: await db.answers[name]?.(args) ?? null, error: null }; },
    },
  };
});
vi.mock('@/lib/realtime/subscribeResilient', () => ({ subscribeResilient: () => () => undefined }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ organization: { id: db.org } }) }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'toi' } }) }));
vi.mock('@/hooks/useIsCompanyOwner', () => ({ useIsCompanyOwner: () => ({ data: false }) }));
vi.mock('@/hooks/useMyPermissions', () => ({
  useMyPermissions: () => ({ data: { chat_zalo: db.may } }),
  can: (perms: { chat_zalo: Record<string, boolean> } | undefined, _page: string, action: string) => !!perms?.chat_zalo[action],
}));
vi.mock('@/components/layout/MainLayout', () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }) }));

import ChatZaloPage from '../ChatZaloPage';

const HOUR = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
const nick = (id: string, name: string, more: Row = {}): Row => ({ id, name, kind: 'personal', status: 'connected', zalo_uid: `uid-${id}`, organization_id: 'cty', ...more });
const chat = (id: string, name: string, hours: number, more: Row = {}): Row => ({
  id, account_id: 'nick-a', peer_name: name, thread_type: 'user', last_message_at: ago(hours), last_message_text: `Tin của ${name}`, last_message_dir: 'in',
  organization_id: 'cty', ...more,
});
const message = (id: string, chatId: string, body: string, more: Row = {}): Row => ({ id, conversation_id: chatId, msg_type: 'text', body, direction: 'in', status: 'sent', created_at: ago(1), ...more });

const phoneScreen = () => vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
function open() {
  const cache = new QueryClient({ defaultOptions: { queries: { retryDelay: 0, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  const page = () => <QueryClientProvider client={cache}><BrowserRouter><ChatZaloPage /></BrowserRouter></QueryClientProvider>;
  const ui = render(page());
  return { again: () => ui.rerender(page()) };
}
const sent = (name: string) => db.calls.filter(call => call.name === name).map(call => call.args);
const list = () => screen.getByRole('region', { name: 'Danh sách trò chuyện' });
/** Dòng của một người trong danh sách. */
const row = (name: string) => within(list()).getByText(name).closest('button')!;
const inList = (name: string) => within(list()).queryByText(name) !== null;
const talk = (name: string) => screen.queryByRole('region', { name });
const box = () => screen.getByLabelText<HTMLTextAreaElement>('Nội dung tin nhắn');
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
/** Lịch sử của jsdom chạy không đồng bộ, nhường đủ lượt cho nó đi hết. */
const calm = () => getConfig().asyncWrapper(async () => { for (let turn = 0; turn < 10; turn += 1) await new Promise(resolve => setTimeout(resolve, 0)); });

beforeEach(() => {
  window.history.pushState(null, '', '/chat-zalo');
  Element.prototype.scrollTo = vi.fn();
  Object.assign(db, {
    broken: new Set(), calls: [], reads: [], org: 'cty', may: { send: true, manage_automation: true, manage_templates: true },
    answers: {
      zalo_worker_status_v1: () => ({ online: true, heartbeat_at: ago(0), seconds_since: 5 }),
      zalo_send_message: ({ p_conversation_id, p_body }: Row) => message('tin-moi', String(p_conversation_id), String(p_body), { direction: 'out', status: 'pending' }),
    },
    tables: {
      zalo_accounts: [nick('nick-a', 'iHome Quận 1'), nick('nick-b', 'iHome Bình Thạnh')],
      zalo_conversations: [
        chat('hoa', 'Chị Hoa', 1, { unread_count: 2, customer_id: 'kh-hoa' }),
        chat('minh', 'Anh Minh', 2, { peer_phone: '84900000911' }),
        chat('lan', 'Em Lan', 3, { account_id: 'nick-b' }),
        chat('cu', 'Khách cũ', 4, { account_id: null }),
      ],
      zalo_messages: [message('m1', 'hoa', 'Cho chị hỏi tiền điện'), message('m2', 'minh', 'Phòng còn trống không em')],
      buildings: [{ id: 'toa', name: '32PVC', code: '32', organization_id: 'cty' }],
      contract_customers: [{ customer_id: 'kh-hoa', contracts: {
        id: 'hd-hoa', status: 'ACTIVE', start_date: '2026-01-01', end_date: '2100-01-01', contract_number: 'HD-MAU', rent_price: 1000,
        rooms: { id: 'p302', name: '302', code: null, floor: 3, buildings: { name: '32PVC', code: '32' } },
      } }],
    },
  });
});
afterEach(async () => { cleanup(); await calm(); vi.unstubAllGlobals(); });

describe('mở cuộc chat', () => {
  it('máy tính mở sẵn cuộc chat đầu mà không báo đã xem; bấm vào ai mới báo đã xem người đó', async () => {
    open();
    expect(await screen.findByText('Cho chị hỏi tiền điện')).toBeTruthy();
    expect(sent('zalo_mark_read')).toEqual([]); expect(sent('zalo_send_seen')).toEqual([]);
    fireEvent.click(row('Anh Minh'));
    expect(await screen.findByText('Phòng còn trống không em')).toBeTruthy();
    expect(sent('zalo_mark_read')).toEqual([{ p_conversation_id: 'minh' }]);
  });

  it('bấm hai lần liền vào một người thì vạch «tin chưa đọc» vẫn còn', async () => {
    db.tables.zalo_messages = ['Tin đầu', 'Tin hai', 'Tin ba'].map((body, at) => message(`m${at}`, 'minh', body, { created_at: ago(3 - at) })).reverse();
    db.tables.zalo_conversations![1] = chat('minh', 'Anh Minh', 2, { unread_count: 2 });
    db.answers.zalo_mark_read = () => { db.tables.zalo_conversations![1] = chat('minh', 'Anh Minh', 2); return null; };
    open();
    await waitFor(() => expect(inList('Anh Minh')).toBe(true));
    fireEvent.click(row('Anh Minh'));
    expect(await screen.findByText('2 tin chưa đọc')).toBeTruthy();
    fireEvent.click(row('Anh Minh')); await calm();
    expect(screen.getByText('2 tin chưa đọc')).toBeTruthy();
  });

  it('điện thoại chưa mở ai thì không đọc tin của ai; nút quay lại về danh sách', async () => {
    phoneScreen(); open();
    await waitFor(() => expect(inList('Chị Hoa')).toBe(true));
    expect(db.reads).not.toContain('zalo_messages'); expect(sent('zalo_mark_read')).toEqual([]);
    fireEvent.click(row('Chị Hoa'));
    expect(await screen.findByText('Cho chị hỏi tiền điện')).toBeTruthy();
    expect(sent('zalo_mark_read')).toEqual([{ p_conversation_id: 'hoa' }]);
    press('Về danh sách'); await calm();
    expect(talk('Chị Hoa')).toBeNull(); expect(inList('Anh Minh')).toBe(true);
  });

  it('điện thoại đánh dấu chưa đọc thì về danh sách, và dấu chưa đọc không bị gỡ ngay', async () => {
    phoneScreen(); open();
    await waitFor(() => expect(inList('Anh Minh')).toBe(true));
    fireEvent.click(row('Anh Minh'));
    await screen.findByText('Phòng còn trống không em');
    press('Việc với cuộc chat này'); press('Đánh dấu chưa đọc'); await calm();
    expect(talk('Anh Minh')).toBeNull();
    expect(sent('zalo_set_conversation_flags')).toEqual([expect.objectContaining({ p_conversation_id: 'minh', p_marked_unread: true })]);
    expect(sent('zalo_mark_read')).toHaveLength(1);
  });
});

describe('soạn và gửi', () => {
  it('chữ gõ dở ở lại với đúng cuộc chat; tin gửi đi đúng người đang mở', async () => {
    open();
    await screen.findByText('Cho chị hỏi tiền điện');
    fireEvent.change(box(), { target: { value: 'Dạ để em xem' } });
    fireEvent.click(row('Anh Minh'));
    expect(box().value).toBe('');
    fireEvent.change(box(), { target: { value: 'Dạ còn anh' } });
    press('Gửi');
    await waitFor(() => expect(sent('zalo_send_message')).toEqual([expect.objectContaining({ p_conversation_id: 'minh', p_body: 'Dạ còn anh' })]));
    fireEvent.click(row('Chị Hoa'));
    expect(box().value).toBe('Dạ để em xem');
  });

  it('điện thoại mở bàn phím: cuộc chat và câu báo nhỏ của web đều đứng trên bàn phím, đóng lại thì trả chỗ', async () => {
    let keyboard = 336;
    const viewport = Object.defineProperties(new EventTarget(), { scale: { value: 1 }, offsetTop: { value: 0 }, height: { get: () => window.innerHeight - keyboard } });
    vi.stubGlobal('visualViewport', viewport); phoneScreen(); open();
    await waitFor(() => expect(inList('Chị Hoa')).toBe(true));
    const covered = () => document.documentElement.style.getPropertyValue('--cz-phim');
    expect(covered()).toBe('336px'); expect(list().parentElement?.style.bottom).toBe('336px');
    keyboard = 0; act(() => { viewport.dispatchEvent(new Event('resize')); });
    expect(covered()).toBe(''); expect(list().parentElement?.style.bottom).toBe('');
  });

  it('chỉ được xem thì không có ô soạn, không có nút gửi hàng loạt, soạn tin mới hay đổi hồ sơ', async () => {
    open();
    expect(await screen.findByText('Đổi hoặc tháo hồ sơ')).toBeTruthy();
    cleanup(); db.may = {}; open();
    expect(await screen.findByText(/Bạn chỉ được xem cuộc chat này/)).toBeTruthy();
    expect(screen.queryByText('Đổi hoặc tháo hồ sơ')).toBeNull();
    expect(screen.queryByLabelText('Nội dung tin nhắn')).toBeNull();
    expect(screen.queryByText('Gửi hàng loạt')).toBeNull(); expect(screen.queryByLabelText('Soạn tin mới')).toBeNull();
  });

  it('cuộc chat không còn nick: vẫn xem được, không gửi được, không nằm trong danh sách gửi hàng loạt', async () => {
    open();
    await waitFor(() => expect(inList('Khách cũ')).toBe(true));
    fireEvent.click(row('Khách cũ'));
    expect(await screen.findByText(/không còn nick Zalo nào để nhắn/)).toBeTruthy();
    press('Gửi hàng loạt');
    const dialog = await screen.findByRole('dialog', { name: 'Gửi hàng loạt' });
    expect(within(dialog).getByText('Anh Minh')).toBeTruthy(); expect(within(dialog).queryByText('Khách cũ')).toBeNull();
  });
});

describe('soạn tin mới theo số điện thoại', () => {
  const search = async () => {
    let found: (answer: unknown) => void = () => undefined;
    db.answers.zalo_start_chat_by_phone = () => new Promise(done => { found = done; });
    open();
    await screen.findByText('Cho chị hỏi tiền điện');
    press('Soạn tin mới');
    fireEvent.change(await screen.findByLabelText('Số điện thoại'), { target: { value: '0911 111 111' } });
    press('Tìm trên Zalo');
    await waitFor(() => expect(sent('zalo_start_chat_by_phone')).toHaveLength(1));
    return async () => { await act(async () => { found({ status: 'ready', conversation_id: 'minh' }); }); await calm(); };
  };
  it('tìm ra thì mở cuộc chat đó', async () => {
    const arrive = await search();
    await arrive();
    expect(talk('Anh Minh')).toBeTruthy(); expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('đã đóng hộp rồi mới tìm ra thì ở yên chỗ đang làm, không báo đã xem hộ', async () => {
    const arrive = await search();
    press('Đóng');
    await arrive();
    expect(talk('Chị Hoa')).toBeTruthy(); expect(talk('Anh Minh')).toBeNull(); expect(sent('zalo_mark_read')).toEqual([]);
  });
});

describe('tìm và lọc', () => {
  it('dán số dạng 84… của Zalo vẫn ra đúng người, chữ trong ô để nguyên như đã gõ', async () => {
    open();
    await waitFor(() => expect(inList('Anh Minh')).toBe(true));
    fireEvent.change(screen.getByLabelText('Tìm trò chuyện'), { target: { value: '+84 900 000 911' } });
    expect(inList('Anh Minh')).toBe(true); expect(inList('Chị Hoa')).toBe(false);
    expect(screen.getByLabelText<HTMLInputElement>('Tìm trò chuyện').value).toBe('+84 900 000 911');
  });

  it('gõ số phòng ra khách đã gắn hồ sơ dù tên trong Zalo không ghi phòng', async () => {
    open();
    await waitFor(() => expect(within(row('Chị Hoa')).getByText('302 - 32PVC')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Tìm trò chuyện'), { target: { value: '302' } });
    expect(inList('Chị Hoa')).toBe(true); expect(inList('Anh Minh')).toBe(false);
    // Đổi cách lọc thì bỏ chữ đang tìm, không lọc chồng hai lớp mà không ai biết.
    press('Tất cả');
    expect(screen.getByLabelText<HTMLInputElement>('Tìm trò chuyện').value).toBe(''); expect(inList('Anh Minh')).toBe(true);
  });

  it('chỉ xem một nick thì danh sách và cuộc chat đang mở đều theo nick đó', async () => {
    open();
    await screen.findByText('Cho chị hỏi tiền điện');
    press(/2 nick đang nối/);
    press('Việc với nick iHome Bình Thạnh'); press('Chỉ xem nick này');
    await waitFor(() => expect(inList('Chị Hoa')).toBe(false));
    expect(inList('Em Lan')).toBe(true); expect(inList('Khách cũ')).toBe(false);
    expect(talk('Em Lan')).toBeTruthy(); expect(screen.getByRole('button', { name: /Đang xem 1\/2 nick/ })).toBeTruthy();
  });
});

describe('gắn hồ sơ khách', () => {
  const lease = (customer_id: string, id: string, name: string, building: string): Row => ({ customer_id, contracts: {
    id, status: 'ACTIVE', start_date: '2026-01-01', end_date: '2100-01-01', contract_number: id, rent_price: 1000,
    rooms: { id: `p-${name}`, name, code: null, floor: 1, buildings: { name: building, code: null } },
  } });
  const profile = () => screen.getByRole('complementary', { hidden: true }); // hộp gắn hồ sơ đang mở thì cột này bị che
  /** Khách mà máy chủ đang ghi cho cuộc chat với chị Hoa. */
  let linked: string;
  beforeEach(() => {
    linked = 'kh-hoa';
    db.tables.contract_customers!.push(lease('kh-moi', 'HD-MOI', '101', '950NK'));
    db.tables.customers = [{ id: 'kh-moi', full_name: 'Khách Mới', phone: '0900000222', status_v2: 'RENTING', organization_id: 'cty', contract_customers: [] }];
    db.answers.zalo_get_crm_summary = () => ({ customer: { id: linked, full_name: linked === 'kh-moi' ? 'Khách Mới' : 'Khách Hoa', phone: '' } });
  });

  it('đổi sang khách khác thì hồ sơ và thẻ theo khách mới ngay, dù danh sách chưa tải lại được', async () => {
    db.answers.zalo_link_conversation = ({ p_customer_id }) => {
      linked = String(p_customer_id); db.broken.add('zalo_conversations');
      return chat('hoa', 'Chị Hoa', 1, { customer_id: linked });
    };
    open();
    expect(await within(profile()).findByText('HD-MAU')).toBeTruthy();
    press('Đổi hoặc tháo hồ sơ');
    fireEvent.change(await screen.findByLabelText('Tìm khách theo tên, số điện thoại, số phòng'), { target: { value: 'Khách Mới' } });
    fireEvent.click(await screen.findByRole('button', { name: /^Gắn hồ sơ Khách Mới/ }));
    expect(await within(profile()).findByText('HD-MOI')).toBeTruthy();
    expect(within(profile()).getByText('Khách Mới')).toBeTruthy(); expect(within(profile()).queryByText('HD-MAU')).toBeNull();
    await waitFor(() => expect(within(row('Chị Hoa')).getByText('101 - 950NK')).toBeTruthy());
  });

  it('gắn nhầm rồi gắn lại khách cũ: đang chờ đọc thì không hiện tên người vừa gắn nhầm', async () => {
    db.tables.customers!.push({ id: 'kh-hoa', full_name: 'Khách Hoa', phone: '0900000111', status_v2: 'RENTING', organization_id: 'cty', contract_customers: [] });
    db.answers.zalo_link_conversation = ({ p_customer_id }) => { linked = String(p_customer_id); return chat('hoa', 'Chị Hoa', 1, { customer_id: linked }); };
    open();
    const pick = async (name: string) => {
      press('Đổi hoặc tháo hồ sơ');
      fireEvent.change(await screen.findByLabelText('Tìm khách theo tên, số điện thoại, số phòng'), { target: { value: name } });
      fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^Gắn hồ sơ ${name}`) }));
    };
    expect(await within(profile()).findByText('Khách Hoa')).toBeTruthy();
    await pick('Khách Mới');
    expect(await within(profile()).findByText('Khách Mới')).toBeTruthy();
    db.answers.zalo_get_crm_summary = () => new Promise(() => undefined);
    await pick('Khách Hoa');
    await waitFor(() => expect(within(profile()).queryByText('Khách Mới')).toBeNull());
    expect(within(profile()).queryByText('HD-MOI')).toBeNull();
  });

  it('tháo hồ sơ thì thẻ và hợp đồng mất ngay dù danh sách chưa tải lại được, kể cả khi trước đó đã mở một nhóm', async () => {
    db.tables.zalo_conversations!.push(chat('nhom', 'Hội sale', 5, { thread_type: 'group' }));
    db.answers.zalo_unlink_conversation = () => { db.broken.add('zalo_conversations'); return chat('hoa', 'Chị Hoa', 1, { customer_id: null, lead_id: null }); };
    open();
    await waitFor(() => expect(inList('Hội sale')).toBe(true));
    fireEvent.click(row('Hội sale'));
    await waitFor(() => expect(talk('Hội sale')).toBeTruthy());
    await calm();
    fireEvent.click(row('Chị Hoa'));
    expect(await within(profile()).findByText('HD-MAU')).toBeTruthy();
    press('Đổi hoặc tháo hồ sơ'); press('Tháo'); press('Tháo hồ sơ');
    expect(await within(profile()).findByText('Chưa có hồ sơ khách')).toBeTruthy();
    expect(within(profile()).queryByText('HD-MAU')).toBeNull(); expect(within(row('Chị Hoa')).queryByText('302 - 32PVC')).toBeNull();
  });

  it('người khác vừa đổi khách mà danh sách ở đây còn cũ: không để hợp đồng của khách trước dưới tên khách mới', async () => {
    linked = 'kh-moi';
    open();
    expect(await within(profile()).findByText('Khách Mới')).toBeTruthy();
    expect(within(profile()).queryByText('HD-MAU')).toBeNull();
  });
});

describe('mất kết nối và lỗi tải', () => {
  it('không đọc được phòng của khách thì báo ở danh sách và cả ở Gửi hàng loạt, thử lại là có thẻ', async () => {
    db.broken.add('contract_customers');
    open();
    expect(await within(list()).findByText('Chưa tải được phòng của khách đã gắn hồ sơ.')).toBeTruthy();
    press('Gửi hàng loạt');
    const dialog = await screen.findByRole('dialog', { name: 'Gửi hàng loạt' });
    expect(within(dialog).getByText('Chưa tải được phòng của khách đã gắn hồ sơ.')).toBeTruthy(); expect(within(dialog).queryByText('302 - 32PVC')).toBeNull();
    db.broken.clear();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thử lại' }));
    expect(await within(dialog).findByText('302 - 32PVC')).toBeTruthy();
    expect(screen.queryByText('Chưa tải được phòng của khách đã gắn hồ sơ.')).toBeNull();
  });

  it('không đọc được danh sách thì báo và cho thử lại, không nói là chưa có trò chuyện nào', async () => {
    db.broken.add('zalo_conversations');
    open();
    expect(await screen.findByText(/Chưa tải được danh sách trò chuyện/)).toBeTruthy();
    expect(screen.queryByText('Chưa có trò chuyện nào')).toBeNull();
    db.broken.clear();
    press('Thử lại');
    await waitFor(() => expect(inList('Chị Hoa')).toBe(true));
    expect(screen.queryByText(/Chưa tải được danh sách trò chuyện/)).toBeNull();
  });

  it('nick cần quét lại: bấm ngay trên băng báo là ra mã của đúng nick đó', async () => {
    db.tables.zalo_accounts = [nick('nick-a', 'iHome Quận 1'), nick('nick-b', 'iHome Bình Thạnh', { status: 'error' })];
    db.answers.zalo_request_connect = ({ p_account_id }) => {
      db.tables.zalo_accounts = [nick('nick-a', 'iHome Quận 1'), nick('nick-b', 'iHome Bình Thạnh', { status: 'connecting', qr_data: 'data:image/png;base64,AAAA' })];
      return { ...nick(String(p_account_id), 'iHome Bình Thạnh'), status: 'connecting' };
    };
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Quét lại' }));
    expect(await screen.findByAltText('Mã QR để đăng nhập Zalo')).toBeTruthy();
    expect(sent('zalo_request_connect')).toEqual([expect.objectContaining({ p_account_id: 'nick-b' })]);
    expect(screen.getByRole('dialog', { name: 'Nối lại iHome Bình Thạnh' })).toBeTruthy();
  });
});

it('đổi công ty thì bắt đầu lại: không còn cuộc chat, chữ gõ dở hay cách lọc của công ty trước', async () => {
  const { again } = open();
  await screen.findByText('Cho chị hỏi tiền điện');
  fireEvent.change(box(), { target: { value: 'Dạ để em xem' } });
  fireEvent.change(screen.getByLabelText('Tìm trò chuyện'), { target: { value: 'Hoa' } });
  Object.assign(db, { org: 'cty-khac', tables: { zalo_accounts: [nick('nick-c', 'Công ty khác', { organization_id: 'cty-khac' })], zalo_conversations: [chat('tu', 'Anh Tú', 1, { account_id: 'nick-c', organization_id: 'cty-khac' })] } });
  again();
  await waitFor(() => expect(inList('Anh Tú')).toBe(true));
  expect(inList('Chị Hoa')).toBe(false); expect(box().value).toBe('');
  expect(screen.getByLabelText<HTMLInputElement>('Tìm trò chuyện').value).toBe('');
});
