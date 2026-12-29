// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ZaloAutomationRun } from '@/hooks/useZaloChat';
import AutomationPanel from '../AutomationPanel';
import AutomationScreen from '../automation/AutomationScreen';
import type { ZaloConversation } from '../types';

const query = vi.hoisted(() => (over: Record<string, unknown> = {}) => ({
  data: undefined as unknown, dataUpdatedAt: 0, isLoading: false, isError: false, isFetching: false, error: null as unknown, refetch: vi.fn(), ...over,
}));
const server = vi.hoisted(() => ({ switches: query(), configs: query(), runs: query(), stop: { mutate: vi.fn(), isPending: false } }));
vi.mock('@/hooks/useZaloChat', () => ({
  CONV_LIMIT: 5,
  useZaloAutomations: () => server.switches,
  useZaloAutomationConfigs: () => server.configs,
  useZaloAutomationRuns: () => server.runs,
  useEmergencyStop: () => server.stop,
}));

// 09:00 thứ Hai 02/03/2026 ở Việt Nam, lượt 08:30 đã chạy.
const NOW = new Date('2026-03-02T02:00:00Z');
const conversations = [
  { id: 'nhom', isGroup: true }, { id: 'moi-gioi', isSalePartner: true }, { id: 'khach' },
].map(conv => ({ name: conv.id, initials: 'A', tone: 'emerald', profile: {}, ...conv })) as unknown as ZaloConversation[];
const broadcast = (config: Record<string, unknown> = {}) => ({
  kind: 'broadcast_vacant', enabled: true, updatedAt: null,
  stats: { lastScheduledDate: '2026-03-02', lastScheduledTime: '08:30', lastPrimaryDate: '2026-03-02' },
  config: { recipients: ['nhom', 'moi-gioi'], schedule: { time: '08:30', extraTimes: ['16:30'] }, ...config },
});
const reply = (config: Record<string, unknown> = {}) => ({ kind: 'auto_reply', enabled: true, updatedAt: null, stats: null, config: { keywords: ['phòng', 'giá'], ...config } });
const loaded = (data: unknown) => query({ data, dataUpdatedAt: NOW.getTime() });
const run = (over: Partial<ZaloAutomationRun> = {}): ZaloAutomationRun => ({
  id: 'r1', kind: 'broadcast_vacant', mode: 'compact', reason: 'Thứ 2 theo lịch: GỌN.', recipientsCount: 2, messagesCount: 4, detail: {}, createdAt: '2026-03-02T01:30:00Z', ...over,
});

const onToggle = vi.fn(), onOpenSection = vi.fn();
const panel = (over: Partial<Parameters<typeof AutomationPanel>[0]> = {}) => (
  <AutomationPanel automations={{ broadcastOn: true, autoReplyOn: true }} conversations={conversations} canManage onToggle={onToggle} onOpenSection={onOpenSection} {...over} />
);
const sending = () => screen.getByRole('switch', { name: /^Gửi phòng trống cho sale/ });
const replying = () => screen.getByRole('switch', { name: /^Trả lời khi sale hỏi phòng/ });
const locked = (element: HTMLElement) => (element as HTMLButtonElement).disabled;
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setInterval', 'clearInterval'] });
  server.switches = loaded({ broadcastOn: true, autoReplyOn: true });
  server.configs = loaded({ broadcast_vacant: broadcast(), auto_reply: reply() });
  server.runs = loaded([run()]);
  server.stop.mutate = vi.fn();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('đọc từ cài đặt và nhật ký thật', () => {
  it('nói lượt tới, giá trị từng mục và mở đúng mục khi bấm', () => {
    render(panel());
    expect(sending().textContent).toContain('Lượt tới 16:30 hôm nay');
    expect(replying().textContent).toContain('Đang chạy');
    expect(screen.getByRole('img', { name: /Thứ Hai Đầy đủ, Thứ Ba Gọn.*Chủ Nhật Nghỉ/ })).toBeTruthy();
    const rows = [
      [/^Lịch gửi\s*08:30, 16:30$/, 'schedule'], [/^Người nhận\s*2 nơi$/, 'recipients'], [/^Nội dung tin\s*3 phần$/, 'content'],
      [/^Giữ an toàn\s*120 tin mỗi ngày$/, 'safety'], [/^Từ khoá, lời chào\s*2 từ khoá$/, 'autoReply'], [/^Nhật ký\s*1 lượt hôm nay$/, 'log'],
    ] as const;
    for (const [name, section] of rows) {
      press(name);
      expect(onOpenSection).toHaveBeenLastCalledWith(section);
    }
  });

  it('trang mở cả ngày thì lượt tới tự đổi theo giờ', () => {
    render(panel());
    act(() => { vi.setSystemTime(new Date('2026-03-02T09:31:00Z')); vi.advanceTimersByTime(60_000); });
    expect(sending().textContent).toContain('Lượt tới 08:30 ngày mai');
  });

  it('hiện lượt gần nhất kèm lý do nguyên văn; lượt lỗi không đưa câu báo lỗi của máy', () => {
    const { rerender } = render(panel());
    expect(screen.getByText('Gần nhất, hôm nay 08:30')).toBeTruthy();
    expect(screen.getByText('2 nơi nhận, 4 tin')).toBeTruthy();
    expect(screen.getByText('Thứ 2 theo lịch: GỌN.')).toBeTruthy();
    server.runs = loaded([run({ mode: 'failed', reason: 'ECONNRESET', recipientsCount: 0, messagesCount: 0, createdAt: '2026-03-01T01:30:00Z' })]);
    rerender(panel());
    expect(screen.getByText('Gần nhất, CN 01/03 08:30')).toBeTruthy();
    expect(screen.getByText('Lỗi')).toBeTruthy();
    expect(screen.queryByText(/ECONNRESET/)).toBeNull();
    server.runs = loaded([]);
    rerender(panel());
    expect(screen.getByRole('button', { name: /^Nhật ký\s*Chưa có lượt nào$/ })).toBeTruthy();
  });

  it('nơi nhận không còn là nhóm hay môi giới thì đếm ra', () => {
    server.configs = loaded({ broadcast_vacant: broadcast({ recipients: ['nhom', 'khach', 'da-roi'] }), auto_reply: reply() });
    const { rerender } = render(panel({ everyNick: true }));
    expect(screen.getByRole('button', { name: /^Người nhận\s*2 nơi không còn nhận được tin\s*3 nơi$/ })).toBeTruthy();
    // Danh sách trò chuyện chưa về, hoặc dài quá nên chỉ có phần mới nhất, thì chưa đối chiếu được: đừng báo nhầm.
    for (const partial of [[], [...conversations, ...conversations]]) {
      rerender(panel({ everyNick: true, conversations: partial }));
      expect(screen.queryByText(/không còn nhận được tin/)).toBeNull();
    }
    // Người chỉ được giao vài nick thì không thấy cuộc chat của nick khác, nên cũng không kết luận được.
    rerender(panel());
    expect(screen.queryByText(/không còn nhận được tin/)).toBeNull();
  });

  it('chưa cài lần nào thì nói chưa đặt, không khoe giá trị có sẵn', () => {
    server.switches = loaded({ broadcastOn: false, autoReplyOn: false });
    server.configs = loaded({});
    render(panel({ automations: { broadcastOn: false, autoReplyOn: false } }));
    expect(screen.getAllByText('Chưa đặt')).toHaveLength(4);
    expect(screen.getByText('Chưa chọn ai')).toBeTruthy();
    expect(screen.queryByText('08:30')).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('dòng Mẫu tin chỉ có khi được quản lý mẫu', () => {
    const onManageTemplates = vi.fn();
    const { rerender } = render(panel({ templateCount: 6 }));
    expect(screen.queryByText('Mẫu tin')).toBeNull();
    rerender(panel({ templateCount: 6, onManageTemplates }));
    press(/^Mẫu tin\s*6 mẫu$/);
    expect(onManageTemplates).toHaveBeenCalledOnce();
  });
});

describe('công tắc', () => {
  const off = { broadcastOn: false, autoReplyOn: false };

  it('chưa biết đang bật hay tắt thì khoá, không nói «Đang tắt»', () => {
    server.switches = query({ isLoading: true });
    const { rerender } = render(panel({ automations: off }));
    expect(locked(sending()) && locked(replying())).toBe(true);
    expect(screen.queryByText('Đang tắt')).toBeNull();
    server.switches = query({ isError: true, error: new Error('Failed to fetch') });
    rerender(panel({ automations: off }));
    expect(locked(sending()) && locked(replying())).toBe(true);
    expect(screen.getAllByText('Chưa rõ')).toHaveLength(2);
    expect(screen.queryByText('Đang tắt')).toBeNull();
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Thử lại' }));
    expect(server.switches.refetch).toHaveBeenCalledOnce();
  });

  it('bật gửi khi chưa có người nhận hoặc chưa có nội dung thì mở đúng mục còn thiếu, chưa bật', () => {
    server.configs = loaded({ broadcast_vacant: broadcast({ recipients: [] }) });
    const { rerender } = render(panel({ automations: off }));
    fireEvent.click(sending());
    expect(onOpenSection).toHaveBeenLastCalledWith('recipients');
    server.configs = loaded({ broadcast_vacant: broadcast({ template: { blocks: [] } }) });
    rerender(panel({ automations: off }));
    fireEvent.click(sending());
    expect(onOpenSection).toHaveBeenLastCalledWith('content');
    expect(onToggle).not.toHaveBeenCalled();
    server.configs = loaded({ broadcast_vacant: broadcast() });
    rerender(panel({ automations: off }));
    fireEvent.click(sending());
    expect(onToggle).toHaveBeenLastCalledWith('broadcastOn');
  });

  it('bật trả lời khi chưa có từ khoá thì mở mục từ khoá; chưa cài lần nào vẫn bật được với từ có sẵn', () => {
    server.configs = loaded({ auto_reply: reply({ keywords: [] }) });
    const { rerender } = render(panel({ automations: off }));
    fireEvent.click(replying());
    expect(onOpenSection).toHaveBeenLastCalledWith('autoReply');
    expect(onToggle).not.toHaveBeenCalled();
    server.configs = loaded({});
    rerender(panel({ automations: off }));
    fireEvent.click(replying());
    expect(onToggle).toHaveBeenLastCalledWith('autoReplyOn');
  });

  it('không đọc được cài đặt: vẫn tắt được, không bật được, các mục ghi «Chưa rõ» và có Thử lại', () => {
    server.configs = query({ isError: true, error: new Error('Failed to fetch') });
    const { rerender } = render(panel());
    expect(sending().textContent).toContain('Đang bật');
    fireEvent.click(sending());
    expect(onToggle).toHaveBeenLastCalledWith('broadcastOn');
    expect(screen.getAllByText('Chưa rõ')).toHaveLength(5);
    expect(screen.getByRole('alert').textContent).toContain('Chưa tải được cài đặt.');
    press('Thử lại');
    expect(server.configs.refetch).toHaveBeenCalledOnce();
    rerender(panel({ automations: off }));
    expect(locked(sending())).toBe(true);
  });

  it('tải lại hỏng thì giữ số cũ và nói rõ đó là bản lúc nào; nhiều phần hỏng chỉ báo một dòng', () => {
    server.configs = { ...loaded({ broadcast_vacant: broadcast() }), isError: true, error: new Error('Failed to fetch'), dataUpdatedAt: new Date('2026-03-01T14:05:00Z').getTime() };
    const { rerender } = render(panel());
    expect(screen.getByRole('alert').textContent).toContain('Chưa cập nhật được cài đặt, đang hiện bản tải lúc 21:05 CN 01/03.');
    expect(screen.getByRole('button', { name: /^Người nhận\s*2 nơi$/ })).toBeTruthy();
    server.runs = query({ isError: true, error: new Error('Failed to fetch') });
    server.switches = query({ isError: true, error: new Error('Failed to fetch') });
    rerender(panel());
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toContain('Chưa tải được trạng thái bật tắt và nhật ký.');
    press('Thử lại');
    for (const part of ['switches', 'configs', 'runs'] as const) expect(server[part].refetch).toHaveBeenCalledOnce();
  });

  it('không có quyền: chỉ xem, đọc được luật chính ngay trên màn, không có nút dừng', () => {
    render(panel({ canManage: false }));
    expect(locked(sending()) && locked(replying())).toBe(true);
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(screen.getByText('08:30, 16:30')).toBeTruthy();
    expect(screen.getByText(/Có phòng mới thì gửi Đầy đủ\. Không có gì mới thì bỏ lượt\./)).toBeTruthy();
    expect(screen.getByText(/Thấy từ này thì trả lời: phòng, giá\./)).toBeTruthy();
  });
});

describe('dừng hết tin tự động', () => {
  const stopping = () => server.stop.mutate;

  it('hỏi lại trước, bấm «Dừng ngay» mới dừng, xong thì đóng hộp', () => {
    render(panel({ automations: { broadcastOn: false, autoReplyOn: false } }));
    press('Dừng hết tin tự động');
    expect(screen.getByRole('dialog', { name: 'Dừng hết tin tự động?' })).toBeTruthy();
    expect(stopping()).not.toHaveBeenCalled();
    press('Thôi, để vậy');
    expect(screen.queryByRole('dialog')).toBeNull();
    press('Dừng hết tin tự động');
    press('Dừng ngay');
    expect(stopping()).toHaveBeenCalledOnce();
    act(() => stopping().mock.calls[0]?.[1].onSuccess());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('chưa xác nhận được kết quả thì hộp ở lại và báo ngay trong hộp', () => {
    render(panel());
    press('Dừng hết tin tự động');
    press('Dừng ngay');
    act(() => stopping().mock.calls[0]?.[1].onError(new Error('Unconfirmed emergency stop response')));
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toMatch(/Chưa xác nhận được kết quả dừng lịch/);
  });
});

it('điện thoại: là màn trọn «Tự động hoá», nút lùi đọc «Về danh sách»', () => {
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: media.includes('767'), media, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const onClose = vi.fn();
  render(<AutomationScreen open onClose={onClose} automations={{ broadcastOn: true, autoReplyOn: false }} conversations={conversations} canManage onToggle={onToggle} onOpenSection={onOpenSection} />);
  expect(within(screen.getByRole('dialog', { name: 'Tự động hoá' })).getByRole('switch', { name: /^Gửi phòng trống/ })).toBeTruthy();
  press('Về danh sách');
  expect(onClose).toHaveBeenCalledOnce();
});
