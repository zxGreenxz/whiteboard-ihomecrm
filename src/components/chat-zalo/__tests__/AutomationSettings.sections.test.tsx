// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ZaloAutomationRun } from '@/hooks/useZaloChat';
import AutomationSettingsDialog from '../automation/AutomationSettingsDialog';
import type { ZaloAccount, ZaloConversation } from '../types';

const query = vi.hoisted(() => (over: Record<string, unknown> = {}) => ({
  data: undefined as unknown, dataUpdatedAt: 0, isLoading: false, isError: false, isFetching: false, error: null as unknown, refetch: vi.fn(), ...over,
}));
const server = vi.hoisted(() => ({ switches: query(), configs: query(), runs: query(), buildings: query() }));
const save = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));
const sync = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));
vi.mock('@/hooks/useZaloChat', () => ({
  useZaloOrgId: () => 'org',
  useZaloAutomations: () => server.switches,
  useZaloAutomationConfigs: () => server.configs,
  useZaloAutomationRuns: () => server.runs,
  useZaloBroadcastBuildings: () => server.buildings,
  useSaveAutomation: () => save,
  useSyncZaloGroups: () => sync,
}));
// Bài kiểm lượt lưu thật dùng hook thật, chỉ thay phần gọi máy chủ.
const db = vi.hoisted(() => ({ rpc: vi.fn(), read: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  rpc: db.rpc,
  from: (table: string) => {
    const where: Record<string, unknown> = {};
    const rows = { select: () => rows, eq: (column: string, value: unknown) => { where[column] = value; return rows; }, maybeSingle: () => db.read(table, where) };
    return rows;
  },
} }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ organization: { id: 'org' } }) }));

const account: ZaloAccount = { id: 'a', name: 'Nick A', kind: 'personal', status: 'connected' };
const conversations = ['a-1', 'a-2'].map(id => ({
  id, name: id, threadId: `thread-${id}`, accountId: 'a', isGroup: true, initials: 'N', tone: 'emerald', profile: {},
})) as unknown as ZaloConversation[];
const loaded = (data: unknown, dataUpdatedAt = 1) => query({ data, dataUpdatedAt });
const rows = (broadcast: Record<string, unknown> = {}, reply: Record<string, unknown> = {}) => ({
  broadcast_vacant: { enabled: true, config: { recipients: ['a-1'], schedule: { time: '08:48' }, ...broadcast } },
  auto_reply: { enabled: false, config: { keywords: ['phòng', 'giá'], ...reply } },
});

const onOpenChange = vi.fn();
type Props = Parameters<typeof AutomationSettingsDialog>[0];
const dialog = (over: Partial<Props> = {}) => <AutomationSettingsDialog open onOpenChange={onOpenChange} accounts={[account]} conversations={conversations} {...over} />;
// `hidden` bỏ qua bước dò từng lớp cha của Testing Library, vốn chiếm phần lớn thời gian ở hộp nhiều nút như hộp này; phần nằm
// sau hộp hỏi lại thì tự loại ra bằng aria-hidden.
const find = (name: string | RegExp, role: string) => screen.queryAllByRole(role, { name, hidden: true }).filter(element => !element.closest('[aria-hidden="true"]'));
const has = (name: string | RegExp, role = 'button') => find(name, role).length > 0;
const press = (name: string | RegExp, role = 'button') => {
  const [target, ...others] = find(name, role);
  if (!target || others.length) throw new Error(`Cần đúng một ${role} tên ${name}, thấy ${target ? others.length + 1 : 0}`);
  fireEvent.click(target);
};
// Vẽ cả hộp rồi bấm nhiều lần trong một ca: máy đang chạy nhiều việc thì quá 5 giây mặc định.
vi.setConfig({ testTimeout: 20_000 });
const sent = () => save.mutate.mock.calls.at(-1)?.[0];
const outcome = () => save.mutate.mock.calls.at(-1)?.[1] as { onError: (error: unknown) => void; onSuccess: (saved: unknown) => void };
const asPhone = () => vi.stubGlobal('matchMedia', (media: string) => ({ matches: media.includes('767'), media, addEventListener: vi.fn(), removeEventListener: vi.fn() }));

beforeEach(() => {
  save.isPending = false;
  server.switches = loaded({ broadcastOn: true, autoReplyOn: false });
  server.configs = loaded(rows());
  server.runs = loaded([]);
  server.buildings = loaded([]);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('rời mục khi chưa lưu', () => {
  it('chưa sửa gì thì qua lại tự do và không có nút lưu', () => {
    render(dialog());
    press(/^Giữ an toàn/);
    expect(screen.getByText('Chỉ gửi trong khoảng giờ')).toBeTruthy();
    press(/^Nhật ký/);
    expect(screen.getByText('Chưa có lượt nào', { selector: 'b' })).toBeTruthy();
    expect(has('Lưu') || has('Bỏ thay đổi')).toBe(false);
  });

  it('đã sửa: «Thôi, để vậy» giữ nguyên chỗ đang sửa, «Bỏ thay đổi» mới sang mục kia và trả về bản đã lưu', () => {
    render(dialog());
    press(/^Không có gì mới thì bỏ lượt/, 'switch');
    press(/^Người nhận/);
    expect(has('Chưa lưu thay đổi', 'dialog')).toBe(true);
    press('Thôi, để vậy');
    expect(screen.getByRole('switch', { name: /^Không có gì mới/ }).getAttribute('aria-checked')).toBe('false');
    press(/^Người nhận/);
    press('Bỏ thay đổi');
    expect(screen.getByText('Người nhận · Nick A')).toBeTruthy();
    press(/^Lịch gửi/);
    expect(screen.getByRole('switch', { name: /^Không có gì mới/ }).getAttribute('aria-checked')).toBe('true');
    expect(save.mutate).not.toHaveBeenCalled();
  });

  it('đóng hộp cũng hỏi; nút «Bỏ thay đổi» ở chân hộp trả về bản đã lưu, đóng luôn ô thêm giờ đang mở', () => {
    render(dialog());
    press('Thêm giờ');
    press(/^Có phòng mới/, 'switch');
    press('Đóng');
    expect(onOpenChange).not.toHaveBeenCalled();
    press('Thôi, để vậy');
    press('Bỏ thay đổi');
    expect(screen.queryByLabelText('Giờ mới')).toBeNull();
    expect(has('Lưu')).toBe(false);
    press('Đóng');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('bỏ chọn rồi chọn lại đúng nơi cũ không bị coi là có thay đổi', () => {
    server.configs = loaded(rows({ recipients: ['a-1', 'a-2'] }));
    render(dialog({ section: 'recipients' }));
    press(/a-1/, 'checkbox');
    expect(has('Lưu')).toBe(true);
    press(/a-1/, 'checkbox');
    expect(has('Lưu')).toBe(false);
  });

  it('mục đang mở do trang giữ thì chỉ báo ra ngoài, không tự chuyển', () => {
    const onSectionChange = vi.fn();
    const { rerender } = render(dialog({ section: 'safety', onSectionChange }));
    press(/^Tự động trả lời/);
    expect(onSectionChange).toHaveBeenCalledWith('autoReply');
    expect(screen.getByText('Chỉ gửi trong khoảng giờ')).toBeTruthy();
    rerender(dialog({ section: 'autoReply', onSectionChange }));
    expect(has(/^Để Hermes tư vấn/, 'switch')).toBe(true);
  });
});

describe('lưu', () => {
  it('trả lời tự động chỉ gửi phần cài đặt, không gửi kèm bật hay tắt', () => {
    render(dialog({ section: 'autoReply' }));
    fireEvent.change(screen.getByLabelText('Từ mới để trả lời'), { target: { value: '  Ở Ghép ' } });
    fireEvent.keyDown(screen.getByLabelText('Từ mới để trả lời'), { key: 'Enter' });
    press('Lưu');
    expect(sent()).toEqual({ kind: 'auto_reply', config: expect.objectContaining({ keywords: ['phòng', 'giá', 'ở ghép'] }) });
    act(() => outcome().onSuccess(null));
    expect(has('Lưu')).toBe(false);
  });

  it('trả lời tự động: đọc lại công tắc ngay trước khi lưu nên người khác vừa tắt thì vẫn tắt; đọc hỏng thì không lưu gì', async () => {
    const { useSaveAutomation } = await vi.importActual<typeof import('@/hooks/useZaloChat')>('@/hooks/useZaloChat');
    const client = new QueryClient();
    const { result } = renderHook(() => useSaveAutomation(), { wrapper: ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
    const config = { keywords: ['phòng'] };
    const write = async () => { await act(() => result.current.mutateAsync({ kind: 'auto_reply', config })); };
    db.rpc.mockResolvedValue({ error: null });
    for (const row of [{ enabled: false }, { enabled: true }, null]) {
      db.read.mockResolvedValue({ data: row, error: null });
      await write();
      expect(db.read).toHaveBeenLastCalledWith('zalo_automations', { organization_id: 'org', kind: 'auto_reply' });
      expect(db.rpc).toHaveBeenLastCalledWith('zalo_luu_tu_dong_hoa', { p_kind: 'auto_reply', p_enabled: !!row?.enabled, p_config: config, p_organization_id: 'org' });
    }
    db.read.mockResolvedValue({ data: null, error: new Error('Failed to fetch') });
    await expect(write()).rejects.toThrow('Failed to fetch');
    expect(db.rpc).toHaveBeenCalledTimes(3);
  });

  it('nút Thêm: ô trống thì đưa con trỏ vào ô, từ đã có thì không thêm lần nữa, thêm xong gõ tiếp được', () => {
    render(dialog({ section: 'autoReply' }));
    const field = screen.getByLabelText<HTMLInputElement>('Từ mới để im lặng');
    const add = within(field.parentElement as HTMLElement).getByRole('button', { name: 'Thêm' });
    fireEvent.click(add);
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: ' CỌC ' } });
    fireEvent.click(add);
    expect([field.value, has('Lưu')]).toEqual(['', false]);
    fireEvent.change(field, { target: { value: 'công nợ' } });
    fireEvent.click(add);
    expect(has('Bỏ từ công nợ')).toBe(true);
    expect(document.activeElement).toBe(field);
  });

  it('đang bật trả lời mà bỏ hết từ khoá thì không cho lưu và nói vì sao; sửa tiếp thì câu báo mất', () => {
    server.switches = loaded({ broadcastOn: true, autoReplyOn: true });
    render(dialog({ section: 'autoReply' }));
    press('Bỏ từ phòng');
    press('Bỏ từ giá');
    press('Lưu');
    expect(save.mutate).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('phải có ít nhất một từ');
    press(/^Để Hermes tư vấn/, 'switch');
    expect(screen.queryByRole('alert')).toBeNull();
    press('Lưu');
    expect(sent()).toMatchObject({ kind: 'auto_reply', config: { saleAdvisor: true, keywords: [] } });
  });

  it.each([
    { name: 'phần tổng còn ghi bật, bản cài đặt vừa tải về ghi tắt', older: true, blocked: false },
    { name: 'phần tổng còn ghi tắt, bản cài đặt vừa tải về ghi bật', older: false, blocked: true },
  ])('bỏ hết từ khoá thì xét theo công tắc đọc về sau cùng: $name', ({ older, blocked }) => {
    server.switches = loaded({ broadcastOn: true, autoReplyOn: older }, 1);
    const fresh = rows();
    server.configs = loaded({ ...fresh, auto_reply: { ...fresh.auto_reply, enabled: !older } }, 2);
    render(dialog({ section: 'autoReply' }));
    press('Bỏ từ phòng');
    press('Bỏ từ giá');
    press('Lưu');
    expect(save.mutate).toHaveBeenCalledTimes(blocked ? 0 : 1);
  });

  it('mở «Thêm giờ» thì chưa có gì để lưu; đã chọn giờ mà quên bấm Thêm thì hỏi trước khi rời và vẫn lưu kèm', () => {
    render(dialog());
    press('Thêm giờ');
    expect(has('Lưu')).toBe(false);
    const pick = (value: string) => fireEvent.change(screen.getByLabelText('Giờ mới'), { target: { value } });
    pick('16:30');
    press('Đóng');
    expect(onOpenChange).not.toHaveBeenCalled();
    press('Thôi, để vậy');
    press('Bỏ thay đổi');
    expect(screen.queryByLabelText('Giờ mới')).toBeNull();

    press('Thêm giờ');
    pick('08:48');
    expect(has('Lưu')).toBe(false);
    pick('16:30');
    press('Lưu');
    expect(sent()).toMatchObject({ changes: { schedule: { time: '08:48', extraTimes: ['16:30'] } }, add: [], remove: [] });
    act(() => outcome().onSuccess({ enabled: true, config: { recipients: ['a-1'], schedule: { time: '08:48', extraTimes: ['16:30'] } } }));
    expect(screen.queryByLabelText('Giờ mới')).toBeNull();
    expect(screen.getByText('16:30', { selector: '.so' })).toBeTruthy();
    expect(has('Lưu')).toBe(false);
  });

  it('ô «Giờ mới» đang để đúng giờ vừa bỏ thì giờ đó không quay lại lúc lưu; đang để giờ khác thì vẫn giữ', () => {
    server.configs = loaded(rows({ schedule: { time: '08:48', extraTimes: ['16:30'] } }));
    render(dialog());
    const pick = (value: string) => fireEvent.change(screen.getByLabelText('Giờ mới'), { target: { value } });
    press('Thêm giờ');
    pick('16:30');
    press('Bỏ giờ 16:30');
    expect(screen.queryByLabelText('Giờ mới')).toBeNull();
    press('Lưu');
    expect(sent()).toMatchObject({ changes: { schedule: { time: '08:48', extraTimes: [] } } });

    press('Bỏ thay đổi');
    press('Thêm giờ');
    pick('12:15');
    press('Bỏ giờ 16:30');
    press('Lưu');
    expect(sent()).toMatchObject({ changes: { schedule: { time: '08:48', extraTimes: ['12:15'] } } });
  });

  it('nội dung tin: xem thử bỏ dòng @all khi lượt gửi không gửi dòng đó, và nói rõ khi nào mới gửi', () => {
    server.configs = loaded(rows({ template: { introText: 'Còn 10 phòng\n@all' } }));
    render(dialog({ section: 'content' }));
    const told = () => screen.queryByText(/^Dòng @all chỉ gửi khi/) !== null;
    expect(screen.getByText('Còn 10 phòng', { selector: '.bong' })).toBeTruthy();
    expect(told()).toBe(true);
    press('Gửi muộn hơn: Lời mở đầu và link');
    expect(screen.getByText('Còn 10 phòng @all', { selector: '.bong' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Lời mở đầu'), { target: { value: 'Còn 10 phòng' } });
    expect(told()).toBe(false);
    expect(screen.getByText(/^Riêng nhóm chỉ nhận phòng của một toà/)).toBeTruthy();
  });

  it('đang bật gửi phòng trống mà bỏ hết nội dung thì không cho lưu', () => {
    render(dialog({ section: 'content' }));
    for (const part of [/^Lời mở đầu và link/, /^Ảnh bảng phòng trống/, /^Từng phòng kèm ảnh/]) press(part, 'checkbox');
    press('Lưu');
    expect(save.mutate).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('phải chọn ít nhất một phần');
  });

  it('lưu hỏng: báo ngay trong hộp, giữ phần đang sửa và tải lại bản máy chủ', () => {
    render(dialog());
    press(/^Phòng vừa trống thì gửi thêm/, 'switch');
    press('Lưu');
    expect(sent()).toMatchObject({ changes: { eventDriven: { enabled: false, debounceMinutes: 45 } }, add: [], remove: [] });
    act(() => outcome().onError(new Error('Failed to fetch')));
    expect(screen.getByRole('alert').textContent).toMatch(/\S/);
    expect(has('Lưu')).toBe(true);
    expect(server.configs.refetch).toHaveBeenCalledOnce();
  });

  it('lưu xong thì hiện bản máy chủ trả về', () => {
    render(dialog());
    press(/^Phòng vừa trống thì gửi thêm/, 'switch');
    press('Lưu');
    act(() => outcome().onSuccess({ enabled: true, config: { recipients: ['a-1'], schedule: { time: '09:15' }, eventDriven: { enabled: false } } }));
    expect(screen.getByRole('button', { name: /^Lịch gửi\s*09:15$/ })).toBeTruthy();
    expect(has('Lưu')).toBe(false);
  });

  it('đang lưu thì khoá: không sửa, không đổi mục, không đóng được', () => {
    const { rerender } = render(dialog());
    press(/^Có phòng mới/, 'switch');
    save.isPending = true;
    rerender(dialog());
    for (const name of ['Đang lưu', 'Bỏ thay đổi', 'Đóng', /^Người nhận/]) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled, String(name)).toBe(true);
    }
    expect(screen.getByRole('dialog').querySelector('[inert]')).not.toBeNull();
  });

  it('chưa có nick nào thì nói ra và không cho lưu phần gửi phòng trống', () => {
    const { rerender } = render(dialog({ accounts: [] }));
    expect(screen.getByText(/Chưa có nick Zalo nào nên chưa lưu được/)).toBeTruthy();
    press(/^Có phòng mới/, 'switch');
    expect((screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(true);
    rerender(dialog({ accounts: [], section: 'autoReply' }));
    expect(screen.queryByText(/Chưa có nick Zalo nào nên chưa lưu được/)).toBeNull();
  });

  it('chưa tải xong nick hay cuộc chat thì không nói là chưa có', () => {
    const { rerender } = render(dialog({ accounts: undefined }));
    expect(screen.getByText('Chưa tải xong danh sách nick Zalo nên chưa lưu được.')).toBeTruthy();
    const none: Partial<Props> = { section: 'recipients', conversations: [] };
    rerender(dialog({ ...none, loading: query({ isLoading: true }) }));
    expect(screen.getByText(/^Đang tải danh sách trò chuyện/)).toBeTruthy();
    const failed = query({ isError: true, error: new Error('Failed to fetch') });
    rerender(dialog({ ...none, loading: failed }));
    expect(screen.getByRole('alert').textContent).toContain('Chưa tải được danh sách trò chuyện.');
    expect(screen.queryByText('Chưa có nơi nào nhận được tin')).toBeNull();
    press('Thử lại');
    expect(failed.refetch).toHaveBeenCalled();
    rerender(dialog({ ...none, loading: query({ dataUpdatedAt: 1 }) }));
    expect(screen.getByText('Chưa có nơi nào nhận được tin')).toBeTruthy();
  });
});

describe('dữ liệu máy chủ', () => {
  it('chưa sửa thì nhận bản mới; đang sửa dở thì giữ phần đang sửa', () => {
    const { rerender } = render(dialog());
    server.configs = loaded(rows({ schedule: { time: '10:10' } }), 2);
    rerender(dialog());
    expect(screen.getByText('10:10', { selector: '.so' })).toBeTruthy();
    press(/^Có phòng mới/, 'switch');
    server.configs = loaded(rows({ schedule: { time: '11:11' } }), 3);
    rerender(dialog());
    expect(screen.getByText('10:10', { selector: '.so' })).toBeTruthy();
    // Bỏ phần đang sửa thì về bản mới nhất, không về bản cũ lúc mở hộp.
    press('Bỏ thay đổi');
    expect(screen.getByText('11:11', { selector: '.so' })).toBeTruthy();
  });

  it('không tải được cài đặt: không bày số có sẵn ra như thật, có Thử lại', () => {
    server.configs = query({ isError: true, error: new Error('Failed to fetch') });
    render(dialog());
    expect(screen.queryByText('08:30')).toBeNull();
    expect(screen.queryByText('Giờ gửi mỗi ngày')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Chưa tải được cài đặt.');
    press('Thử lại');
    expect(server.configs.refetch).toHaveBeenCalledOnce();
  });

  it('không tải được danh sách toà: vẫn chọn được người nhận, chỉ khoá ô chọn toà', () => {
    server.buildings = query({ isError: true, error: new Error('Failed to fetch') });
    render(dialog({ section: 'recipients' }));
    expect(screen.getByRole('alert').textContent).toContain('Chưa tải được danh sách toà.');
    expect((screen.getByLabelText('Phạm vi phòng của a-1') as HTMLSelectElement).disabled).toBe(true);
    press(/a-2/, 'checkbox');
    press('Lưu');
    expect(sent()).toMatchObject({ add: ['a-2'], changes: {} });
  });

  it('không tải được nhật ký thì báo lỗi, không nói là chưa có lượt nào', () => {
    server.runs = query({ isError: true, error: new Error('Failed to fetch') });
    render(dialog({ section: 'log' }));
    expect(screen.getByRole('alert').textContent).toContain('Chưa tải được nhật ký.');
    expect(screen.queryByText('Chưa có lượt nào')).toBeNull();
  });
});

describe('nhật ký', () => {
  const run = (id: string, createdAt: string, over: Partial<ZaloAutomationRun> = {}): ZaloAutomationRun => ({
    id, createdAt, kind: 'broadcast_vacant', mode: 'full', reason: `Lý do ${id}`, recipientsCount: 3, messagesCount: 9, detail: {}, ...over,
  });
  const runs = [
    run('1', '2026-03-02T01:30:00Z'), run('2', '2026-03-01T09:30:00Z', { mode: 'skipped', messagesCount: 0 }), run('3', '2026-03-01T01:30:00Z'),
  ];

  it('máy tính là bảng, mỗi lượt một dòng kèm lý do nguyên văn', () => {
    server.runs = loaded(runs);
    render(dialog({ section: 'log' }));
    expect(screen.getAllByRole('row')).toHaveLength(4);
    const skipped = screen.getByRole('row', { name: /Lý do 2/ });
    expect(within(skipped).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['CN 01/03, 16:30', 'Bỏ lượt', 'Không gửi', '0', 'Lý do 2']);
  });

  it('điện thoại gom theo ngày', () => {
    asPhone();
    server.runs = loaded(runs);
    render(dialog({ section: 'log' }));
    expect(screen.queryByRole('table')).toBeNull();
    const sunday = screen.getByRole('region', { name: 'Chủ Nhật, 01/03' });
    expect(within(sunday).getByText('Không gửi tin nào')).toBeTruthy();
    expect(within(sunday).getByText('3 nơi nhận')).toBeTruthy();
    expect(within(sunday).getByText('9 tin. Lý do 3')).toBeTruthy();
    expect(within(sunday).queryByText(/Lý do 1/)).toBeNull();
  });
});

describe('điện thoại', () => {
  it('mỗi mục là một màn, có «Lưu thay đổi» khi đã sửa, nút lùi «Về Tự động hoá» hỏi lại', () => {
    asPhone();
    render(dialog({ section: 'recipients' }));
    expect(screen.getByRole('heading', { name: /^Người nhận\s*Nick A$/ })).toBeTruthy();
    expect(has('Các phần cài đặt', 'navigation')).toBe(false);
    expect(has('Lưu thay đổi')).toBe(false);
    press(/a-2/, 'checkbox');
    expect(has('Lưu thay đổi')).toBe(true);
    press('Về Tự động hoá');
    expect(has('Chưa lưu thay đổi', 'dialog')).toBe(true);
    press('Bỏ thay đổi');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('lưu hỏng thì câu báo nằm ngay trên nút lưu', () => {
    asPhone();
    render(dialog({ section: 'safety' }));
    press('Bớt Mỗi ngày nhiều nhất');
    press('Lưu thay đổi');
    expect(sent()).toMatchObject({ changes: { antiSpam: { dailyCap: 110 } } });
    act(() => outcome().onError(new Error('Failed to fetch')));
    expect(screen.getByRole('alert').nextElementSibling).toBe(screen.getByRole('button', { name: 'Lưu thay đổi' }));
  });
});

describe('đồng bộ nhóm từ Zalo', () => {
  it('nick đang nối thì bấm được, mất kết nối thì khoá và nói vì sao', () => {
    const { rerender } = render(dialog({ section: 'recipients' }));
    press(/^Đồng bộ nhóm/);
    expect(sync.mutate).toHaveBeenCalledOnce();
    rerender(dialog({ section: 'recipients', accounts: [{ ...account, status: 'disconnected' }] }));
    expect((screen.getByRole('button', { name: /^Đồng bộ nhóm/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/đang mất kết nối/)).toBeTruthy();
  });
});
