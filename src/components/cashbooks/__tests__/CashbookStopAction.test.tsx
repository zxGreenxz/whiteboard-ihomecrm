// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({ goi: [] as unknown[][], traLoi: vi.fn(), chu: true, bao: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: (...a: unknown[]) => { h.goi.push(a); return Promise.resolve(h.traLoi(a[1])); } } }));
vi.mock('@/hooks/useCanManageReceivingCashbooks', () => ({ useCanManageReceivingCashbooks: () => ({ allowed: h.chu }) }));
vi.mock('sonner', () => ({ toast: h.bao }));

import CashbookStopAction from '../CashbookStopAction';

const ketQua = (them = {}) => ({ data: { changed: false, stopped: false, blockers: [], warnings: [], ...them }, error: null });
const so = { id: 'so-1', name: 'Sổ thử', is_virtual: false, stopped_at: null as string | null };
const xong = vi.fn();
const hien = (them = {}) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <CashbookStopAction book={{ ...so, ...them }} onDone={xong} />
  </QueryClientProvider>,
);
const nut = (ten: string) => screen.getByRole('button', { name: ten });

beforeEach(() => { h.goi = []; h.chu = true; h.traLoi.mockReset().mockReturnValue(ketQua()); xong.mockReset(); Object.values(h.bao).forEach((f) => f.mockReset()); });
afterEach(cleanup);

describe('nút ngưng dùng sổ', () => {
  it('chỉ chủ công ty thấy, và không có ở sổ ảo', () => {
    h.chu = false; hien();
    expect(screen.queryByRole('button')).toBeNull();
    cleanup(); h.chu = true; hien({ is_virtual: true });
    expect(screen.queryByRole('button')).toBeNull();
    expect(h.goi).toEqual([]);
  });

  it('còn vướng: hiện đúng danh sách máy chủ trả và khoá nút', async () => {
    h.traLoi.mockReturnValue(ketQua({ blockers: ['Chưa chốt sổ.'], warnings: ['Sổ còn 1.000đ.'] }));
    hien();
    fireEvent.click(nut('Ngưng dùng sổ'));
    expect(await screen.findByText('Chưa chốt sổ.')).toBeTruthy();
    expect(screen.getByText('Sổ còn 1.000đ.')).toBeTruthy();
    expect((nut('Ngưng dùng') as HTMLButtonElement).disabled).toBe(true);
    expect(h.goi).toEqual([['set_cashbook_stopped_v1', { p_cashbook_id: 'so-1', p_stopped: true, p_check_only: true }]]);
  });

  it('hết vướng: bấm một lần là ngưng, chỉ có lời báo thì vẫn bấm được', async () => {
    h.traLoi.mockImplementation((a: { p_check_only: boolean }) => (a.p_check_only ? ketQua({ warnings: ['Sổ còn 1.000đ.'] }) : ketQua({ changed: true, stopped: true })));
    hien();
    fireEvent.click(nut('Ngưng dùng sổ'));
    await screen.findByText('Sổ còn 1.000đ.');
    fireEvent.click(nut('Ngưng dùng'));
    await waitFor(() => expect(xong).toHaveBeenCalledTimes(1));
    expect(h.goi.at(-1)).toEqual(['set_cashbook_stopped_v1', { p_cashbook_id: 'so-1', p_stopped: true, p_check_only: false }]);
    expect(h.bao.success).toHaveBeenCalledWith('Đã ngưng dùng sổ.');
  });

  it('máy chủ từ chối: hiện nguyên câu, hộp còn mở để bấm lại', async () => {
    h.traLoi.mockImplementation((a: { p_check_only: boolean }) => (a.p_check_only ? ketQua() : { data: null, error: { code: '55000', message: 'Chưa chốt sổ tới khoản cuối.' } }));
    hien();
    fireEvent.click(nut('Ngưng dùng sổ'));
    await waitFor(() => expect((nut('Ngưng dùng') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(nut('Ngưng dùng'));
    await waitFor(() => expect(h.bao.error).toHaveBeenCalledWith('Chưa chốt sổ tới khoản cuối.'));
    expect(xong).not.toHaveBeenCalled();
    expect(nut('Ngưng dùng')).toBeTruthy();
  });

  it('sổ đã ngưng: nút thành «Mở lại sổ», không phải hỏi trước', async () => {
    h.traLoi.mockReturnValue(ketQua({ changed: true }));
    hien({ stopped_at: '2027-01-01T00:00:00Z' });
    fireEvent.click(nut('Mở lại sổ'));
    fireEvent.click(nut('Mở lại'));
    await waitFor(() => expect(xong).toHaveBeenCalledTimes(1));
    expect(h.goi).toEqual([['set_cashbook_stopped_v1', { p_cashbook_id: 'so-1', p_stopped: false, p_check_only: false }]]);
  });
});
