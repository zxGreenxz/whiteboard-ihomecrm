// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { AiSettings } from '@/hooks/useAiRouting';
import AiRoutingPage from './AiRoutingPage';

const { mutate, verify, refetch } = vi.hoisted(() => ({ mutate: vi.fn(), verify: vi.fn(), refetch: vi.fn() }));
const { session, db } = vi.hoisted(() => ({
  session: { user: 'admin-a', org: 'org-a' as string | null, allowed: false, loading: false, error: false },
  db: {
    from: vi.fn(), select: vi.fn(), eq: vi.fn(), gte: vi.fn(), lte: vi.fn(), order: vi.fn(), limit: vi.fn(), abortSignal: vi.fn(),
  },
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: session.user } }) }));
vi.mock('@/hooks/useIsAdmin', () => ({
  useIsSuperAdmin: () => ({ data: session.allowed, isPending: session.loading, isError: session.error }),
}));
vi.mock('@/contexts/OrganizationContext', () => ({
  useOrganization: () => ({ selectedOrganizationId: session.org, organization: { id: session.org, name: 'Công ty ' + session.org } }),
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: db }));

let data: AiSettings;
vi.mock('@/components/layout/MainLayout', () => ({ default: ({children}: {children: React.ReactNode}) => <main>{children}</main> }));
vi.mock('@/hooks/useAiRouting', () => ({
  useAiRouting: () => ({ query: { data, refetch }, change: { mutate, isPending: false } }),
  verifyModel: verify,
}));
afterEach(cleanup);
beforeEach(() => {
  vi.resetAllMocks();
  data = {
    enabled: true, ready: { nous:true, '9router':true }, syncErrors: [],
    catalogs: [
      { provider:'nous', synced_at:'2026-12-11T00:00:00Z', models:[{id:'openai/ok',text:true,vision:true,verified:true},{id:'openai/unprobed',text:true,vision:true,verified:false},{id:'openai/text',text:true,vision:false},{id:'openai/text-2',text:true,vision:false},{id:'openai/model:batch',text:false,vision:false}] },
      { provider:'9router', synced_at:'2026-12-12T00:00:00Z', models:[{id:'cx/model[1m]',text:true,vision:true,verified:true},{id:'ag/gemini',text:true,vision:true,verified:true}] },
    ],
    apps:[{ app:'quick_read', revision:7, routes:[] },{ app:'quick_stt', revision:0, routes:[] }],
  };
});
function savedPair() {
  data.apps[0].routes = [{provider:'nous',model:'openai/ok'},{provider:'9router',model:'cx/model[1m]'}];
  data.apps.push({app:'wallet_read',revision:1,routes:data.apps[0].routes});
  data.meterNousReady = false;
}
describe('Nguồn AI', () => {
  it('offers entitled Nous models before a probe, keeps exact model IDs and excludes batch and speech', () => {
    render(<AiRoutingPage />);
    const card = within(screen.getByRole('region',{ name:'AI công việc và ghi nhanh công ty' }));
    const save = card.getByRole('button',{ name:'Lưu lựa chọn' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(card.getByRole('option',{ name:/openai\/unprobed/ })).toBeTruthy();
    expect(card.getAllByRole('option',{ name:/chỉ văn bản/ })).toHaveLength(2);
    expect(card.queryByRole('option',{ name:/batch/ })).toBeNull();
    const selects = card.getAllByLabelText('Model');
    fireEvent.change(selects[0], {target:{value:'openai/unprobed'}});
    fireEvent.change(selects[1], {target:{value:'cx/model[1m]'}});
    fireEvent.click(save);
    expect(mutate).toHaveBeenCalledWith({action:'save',app:'quick_read',revision:7,routes:[{provider:'nous',model:'openai/unprobed'},{provider:'9router',model:'cx/model[1m]'}]});
    fireEvent.change(card.getAllByLabelText('Nguồn')[1], {target:{value:'nous'}});
    fireEvent.change(selects[0], {target:{value:'openai/text'}});
    fireEvent.change(selects[1], {target:{value:'openai/text-2'}});
    expect(save.disabled).toBe(true);
    expect(card.getByRole('status').textContent).toContain('đọc được ảnh');
    expect(within(screen.getByRole('region',{name:'Chép giọng nói'})).queryByRole('combobox')).toBeNull();
  });

  it('gom các model trùng, chỉ thử model đã lưu khi bấm và đo thời gian trả lời', async () => {
    savedPair();
    let finish!: () => void;
    verify.mockReturnValue(new Promise(resolve => { finish = () => resolve({passed:true,stop:false}); }));
    render(<AiRoutingPage />);
    const probes = within(screen.getByRole('region', {name:'Model đã lưu'}));
    expect(probes.getAllByRole('button')).toHaveLength(2);
    expect(verify).not.toHaveBeenCalled();
    expect(screen.getByText(/Chỉ thử được bằng gói cá nhân/)).toBeTruthy();
    expect(screen.getByText(/Chấm ảnh có thể thiếu dự phòng/)).toBeTruthy();
    const button = probes.getByRole('button',{name:'Thử riêng cx/model[1m] qua 9router'});
    fireEvent.click(button);
    expect(verify).toHaveBeenCalledExactlyOnceWith('9router','cx/model[1m]','2026-12-12T00:00:00Z');
    expect(probes.getByRole('status').textContent).toContain('Đang thử');
    expect(probes.getAllByRole('button').every(b => b.hasAttribute('disabled'))).toBe(true);
    expect(screen.getByRole('button',{name:'Đồng bộ model'}).hasAttribute('disabled')).toBe(true);
    finish();
    expect(await probes.findByText(/Trả đúng kết quả mẫu · \d+(?: ms|,\d giây)/)).toBeTruthy();
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(mutate).not.toHaveBeenCalled();
  });

  it('không báo đạt cũ khi gặp giới hạn, lỗi thử hay danh mục đã thay đổi', async () => {
    savedPair();
    verify.mockResolvedValueOnce({passed:false,stop:true})
      .mockResolvedValueOnce({passed:false,stop:false})
      .mockRejectedValueOnce(new Error('Cấu hình vừa thay đổi.'));
    const page = render(<AiRoutingPage />);
    const button = screen.getByRole('button',{name:'Thử riêng openai/ok qua nous'});
    fireEvent.click(button);
    expect(await screen.findByText(/Đã dừng.*hạn mức/)).toBeTruthy();
    fireEvent.click(button);
    expect(await screen.findByText(/Chưa đạt với mẫu thử/)).toBeTruthy();
    fireEvent.click(button);
    expect(await screen.findByText(/Cấu hình vừa thay đổi/)).toBeTruthy();
    data.catalogs[0].synced_at = '2026-12-13T00:00:00Z';
    page.rerender(<AiRoutingPage />);
    expect(screen.queryByText(/Cấu hình vừa thay đổi/)).toBeNull();
    expect(mutate).not.toHaveBeenCalled();
  });

  it('không thử khi nguồn thiếu hoặc model đã biến mất, phân biệt chấm ảnh và máy đồng hồ', () => {
    savedPair();
    data.apps.push({app:'meter_vision',revision:0,routes:[]});
    data.ready.nous = false;
    data.catalogs[1].models = [];
    render(<AiRoutingPage />);
    const probes = within(screen.getByRole('region', {name:'Model đã lưu'}));
    expect(probes.getAllByRole('button').every(b => b.hasAttribute('disabled'))).toBe(true);
    expect(probes.getByText('Chưa cấu hình kết nối.')).toBeTruthy();
    expect(probes.getByText(/Không có trong danh mục/)).toBeTruthy();
    expect(screen.getByText(/Chưa xác nhận được model đọc ảnh/)).toBeTruthy();
    expect(screen.getByText(/Máy xử lý đồng hồ/)).toBeTruthy();
    expect(verify).not.toHaveBeenCalled();
  });

  it('nêu lần thử chưa đạt và cảnh báo nếu cả hai lựa chọn đều dùng gói cá nhân', () => {
    savedPair();
    Object.assign(data.catalogs[1].models[0], {tested:true,verified:false});
    render(<AiRoutingPage />);
    const card = within(screen.getByRole('region',{name:'AI công việc và ghi nhanh công ty'}));
    expect(card.getByRole('option',{name:/cx\/model.*lần thử chưa đạt/})).toBeTruthy();
    fireEvent.change(card.getAllByLabelText('Nguồn')[1], {target:{value:'nous'}});
    fireEvent.change(card.getAllByLabelText('Model')[1], {target:{value:'openai/unprobed'}});
    expect(card.getByRole('alert').textContent).toContain('chấm ảnh có thể không chạy');
    expect(mutate).not.toHaveBeenCalled();
  });

  it('hai cấu hình được xác nhận khi cả hai hỗ trợ ảnh, thử đạt và có kết nối chung', () => {
    savedPair();
    data.meterNousReady = true;
    const page = render(<AiRoutingPage />);
    expect(screen.queryByText(/thiếu dự phòng/)).toBeNull();
    data.catalogs[0].models[0].verified = false;
    page.rerender(<AiRoutingPage />);
    expect(screen.getByText(/thiếu dự phòng/)).toBeTruthy();
    expect(verify).not.toHaveBeenCalled();
  });
});

describe('Nhật ký AI của công ty', () => {
  const row = {
    provider: '9router', feature: 'work_ai_photo', status: 'ok',
    prompt_tokens: 70, completion_tokens: 30, total_tokens: 0,
    created_at: '2026-12-26T05:30:00.000Z', latency_ms: 723,
  };
  const zero = { ...row, prompt_tokens: 0, completion_tokens: 0 };
  const panel = () => within(screen.getByRole('region', { name: 'Nhật ký AI' }));
  const start = () => fireEvent.click(panel().getByRole('button', { name: 'Xem nhật ký' }));
  beforeEach(() => {
    Object.assign(session, { user: 'admin-a', org: 'org-a', allowed: true, loading: false, error: false });
    for (const method of [db.from, db.select, db.eq, db.gte, db.lte, db.order, db.limit]) method.mockReturnValue(db);
  });
  afterEach(() => { session.allowed = false; });

  it.each([{ allowed: false }, { loading: true }, { error: true }, { org: null }, { user: '' }])(
    'ẩn nhật ký khi chưa xác nhận quản trị và công ty %o', patch => {
      Object.assign(session, patch);
      render(<AiRoutingPage />);
      expect(screen.queryByRole('region', { name: 'Nhật ký AI' })).toBeNull();
      expect(db.from).not.toHaveBeenCalled();
    },
  );

  it('chỉ đọc đúng cột và công ty khi bấm, cộng một lần theo dòng và phân biệt lỗi với đang chờ', async () => {
    const rows = [
      { ...zero, status: 'upstream_error', created_at: '2026-12-26T05:35:00Z' },
      { ...zero, status: 'pending', created_at: '2026-12-26T05:33:00Z' },
      { ...row, total_tokens: null },
      { ...row, status: 'success', feature: 'bank_receipt', total_tokens: 140, created_at: '2026-12-26T04:22:00Z' },
      { ...zero, status: 'error', feature: 'bank_rank', created_at: '2026-12-26T04:00:00Z' },
    ];
    db.abortSignal.mockResolvedValueOnce({ data: rows, count: rows.length });
    render(<AiRoutingPage />);
    expect(db.from).not.toHaveBeenCalled();
    start();
    expect(panel().getByRole('button').hasAttribute('disabled')).toBe(true);
    expect(panel().getByRole('status').textContent).toContain('Đang đọc');
    expect(await panel().findByText('Đánh giá ảnh · 9router')).toBeTruthy();
    const summary = panel().getByRole('status');
    expect(summary.textContent).toContain('5 lượt · 2 lỗi · 1 chưa có kết quả');
    expect(summary.textContent).toContain('240 token đã ghi nhận · 3 lượt thiếu số liệu');
    expect(summary.textContent).toContain('12:30');
    expect(panel().getByText('140 token đã ghi nhận')).toBeTruthy();
    expect(db.from).toHaveBeenCalledExactlyOnceWith('ai_usage_logs');
    expect(db.select).toHaveBeenCalledExactlyOnceWith(
      'feature,provider,status,prompt_tokens,completion_tokens,total_tokens,created_at,latency_ms', { count: 'exact' });
    expect(db.eq).toHaveBeenCalledExactlyOnceWith('organization_id', 'org-a');
    expect(db.order).toHaveBeenCalledExactlyOnceWith('created_at', { ascending: false });
    expect(db.limit).toHaveBeenCalledExactlyOnceWith(1000);
    expect(db.gte).toHaveBeenCalledExactlyOnceWith('created_at', expect.any(String));
    expect(db.lte).toHaveBeenCalledExactlyOnceWith('created_at', expect.any(String));
    expect(Date.parse(db.lte.mock.calls[0][1]) - Date.parse(db.gte.mock.calls[0][1])).toBe(86_400_000);
    expect(verify).not.toHaveBeenCalled();
    expect(mutate).not.toHaveBeenCalled();
  });

  it('tách quy tắc tại chỗ 0 token khỏi số lượt và thành công của dịch vụ AI', async () => {
    const local = { ...zero, provider: 'local', feature: 'work_ai_day', created_at: '2026-12-26T05:32:00Z' };
    db.abortSignal.mockResolvedValueOnce({ data: [local, row] })
      .mockResolvedValueOnce({ data: [local] });
    render(<AiRoutingPage />);
    start();
    expect(await panel().findByText('Tổng kết ngày · Quy tắc tại chỗ')).toBeTruthy();
    const summary = panel().getByRole('status');
    expect(summary.textContent).toContain('1 lượt · 0 lỗi');
    expect(summary.textContent).toContain('100 token đã ghi nhận');
    expect(summary.textContent).toContain('12:30');
    expect(panel().getByText('0 token đã ghi nhận')).toBeTruthy();
    expect(panel().queryByText(/thiếu số liệu/)).toBeNull();
    fireEvent.click(panel().getByRole('button', { name: 'Làm mới' }));
    expect(await panel().findByText(/Chỉ có lượt xử lý tại chỗ/)).toBeTruthy();
    expect(panel().queryByText(/thiếu số liệu/)).toBeNull();
  });

  it('hiện giới hạn, không biến số liệu thiếu thành 0 và có thể làm mới khi rỗng', async () => {
    db.abortSignal.mockResolvedValueOnce({ data: Array(1000).fill(zero), count: 1001 })
      .mockResolvedValueOnce({ data: [], count: 0 });
    render(<AiRoutingPage />);
    start();
    expect(await panel().findByText(/Chỉ thống kê 1\.000 lượt mới nhất/)).toBeTruthy();
    expect(panel().getAllByText(/Chưa có số token · 1\.000 lượt thiếu số liệu/)).toHaveLength(2);
    fireEvent.click(panel().getByRole('button', { name: 'Làm mới' }));
    expect(await panel().findByText(/Chưa ghi nhận lượt AI/)).toBeTruthy();
    expect(panel().queryByText(/Đánh giá ảnh/)).toBeNull();
  });

  it('tách lỗi quyền, lỗi dữ liệu và lỗi mạng, giữ kín thông báo kỹ thuật', async () => {
    db.abortSignal.mockResolvedValueOnce({ error: { code: '42501', message: 'private diagnostic' } })
      .mockResolvedValueOnce({ data: [{}] }).mockRejectedValueOnce(new Error('private diagnostic'));
    render(<AiRoutingPage />);
    start();
    expect(await panel().findByText(/Chưa có quyền/)).toBeTruthy();
    for (let attempt = 0; attempt < 2; attempt++) {
      fireEvent.click(panel().getByRole('button', { name: 'Thử lại' }));
      expect(await panel().findByText(/Chưa đọc được nhật ký/)).toBeTruthy();
      expect(panel().queryByText(/private diagnostic/)).toBeNull();
    }
  });

  it('xóa kết quả và bỏ phản hồi cũ khi đổi công ty, tài khoản hoặc mất quyền', async () => {
    let finish!: () => void;
    db.abortSignal.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({ data: [row] }); }))
      .mockResolvedValue({ data: [row] });
    const view = render(<AiRoutingPage />);
    start();
    const first = db.abortSignal.mock.calls[0][0];
    session.org = 'org-b';
    view.rerender(<AiRoutingPage />);
    expect(first.aborted).toBe(true);
    session.org = 'org-a';
    view.rerender(<AiRoutingPage />);
    await act(async () => { finish(); });
    expect(panel().queryByText(/Đánh giá ảnh/)).toBeNull();
    for (const update of [{ org: 'org-b' }, { user: 'admin-b' }, { allowed: false }]) {
      start();
      expect(db.eq).toHaveBeenLastCalledWith('organization_id', session.org);
      expect(await panel().findByText(/Đánh giá ảnh/)).toBeTruthy();
      Object.assign(session, update);
      view.rerender(<AiRoutingPage />);
      expect(screen.queryByText(/Đánh giá ảnh · 9router/)).toBeNull();
    }
    expect(screen.queryByRole('region', { name: 'Nhật ký AI' })).toBeNull();
  });
});
