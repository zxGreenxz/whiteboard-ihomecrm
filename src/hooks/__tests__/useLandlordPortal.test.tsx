// @vitest-environment jsdom
// Đăng nhập PIN hai bước: bước một chỉ trả phiên (không nói đúng hay sai), kết quả đọc ở trang của phiên đó.
// Phiên, PIN đều là chuỗi giả.
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: state.rpc } }));

import { landlordPortalKeys, useLandlordPortalLogin } from '@/hooks/useLandlordPortal';

const PHIEN = 'P'.repeat(43);
const ve = { data: { status: 'TICKET', session: PHIEN, attempts_left: 6 }, error: null };
const trang = { viewer: 'Người xem A', buildings: [], selected: null, overview: null, month: null };
let qc: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
const dangNhap = () => renderHook(() => useLandlordPortalLogin(), { wrapper }).result.current.mutateAsync({ slug: 'agiang', pin: '482916' });

beforeEach(() => { qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } }); state.rpc.mockReset(); });
afterEach(() => { cleanup(); qc.clear(); });

it('PIN đúng: đổi phiên ra trang rồi mới báo OK, trang đã tải được dùng lại', async () => {
  state.rpc.mockResolvedValueOnce(ve).mockResolvedValueOnce({ data: trang, error: null });
  await expect(dangNhap()).resolves.toEqual({ status: 'OK', session: PHIEN });
  expect(state.rpc.mock.calls).toEqual([
    ['landlord_portal_login_v1', { p_slug: 'agiang', p_pin: '482916' }],
    ['landlord_portal_v1', { p_slug: 'agiang', p_session: PHIEN, p_building: null, p_month: null }],
  ]);
  await waitFor(() => expect(qc.getQueryData(landlordPortalKeys.page('agiang', PHIEN, null, null))).toEqual(trang));
});

it('PIN sai: phiên không mở được trang ⇒ INVALID kèm số lần còn', async () => {
  state.rpc.mockResolvedValueOnce(ve).mockResolvedValueOnce({ data: null, error: null });
  await expect(dangNhap()).resolves.toEqual({ status: 'INVALID', attempts_left: 6 });
});

it('bước hai lỗi mạng: báo lỗi, không báo PIN sai', async () => {
  const error = { code: '', message: 'TypeError: Failed to fetch' };
  state.rpc.mockResolvedValueOnce(ve).mockResolvedValueOnce({ data: null, error });
  await expect(dangNhap()).rejects.toBe(error);
});

it('khoá / link lạ, và câu trả lời của máy chủ bản cũ: không gọi bước hai', async () => {
  for (const data of [
    { status: 'LOCKED', retry_after_seconds: 90 }, { status: 'NOT_FOUND' }, { status: 'INVALID', attempts_left: 3 },
    { status: 'OK', session: PHIEN, viewer: 'A', expires_at: 'x' },
  ]) {
    state.rpc.mockReset().mockResolvedValueOnce({ data, error: null });
    await expect(dangNhap()).resolves.toMatchObject({ status: data.status });
    expect(state.rpc).toHaveBeenCalledTimes(1);
  }
});
