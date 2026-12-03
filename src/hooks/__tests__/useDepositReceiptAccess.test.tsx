// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { depositReceiptDeniedMessage, fetchDepositReceiptAccess, useDepositReceiptAccess } from '../useDepositReceiptAccess';

const state = vi.hoisted(() => ({ rpc: vi.fn(), org: 'org-a' }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: state.rpc } }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: state.org }) }));

function mount(enabled = true, visible: boolean | undefined = true) {
  const client = new QueryClient();
  return renderHook(({ building, book }) => useDepositReceiptAccess(enabled, building, book, visible), {
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    initialProps: { building: 'building-a', book: 'book-a' },
  });
}

beforeEach(() => {
  state.rpc.mockReset();
  state.org = 'org-a';
});
afterEach(cleanup);

describe('Quyền lập phiếu thu cọc', () => {
  it('tòa mở rộng chỉ dành cho phiếu thường, không đọc quyền cọc', () => {
    const form = mount(true, false);
    expect(form.result.current).toMatchObject({ canSubmit: false, message: depositReceiptDeniedMessage });
    form.unmount();
    expect(mount(false, false).result.current).toMatchObject({ canSubmit: true, message: null });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it('lấy quyết định theo từng tòa, sổ và tổ chức mới kể cả khi trước đó được lập phiếu', async () => {
    state.rpc.mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({ data: false })
      .mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({ data: false });
    const form = mount();
    expect(form.result.current.canSubmit).toBe(false);
    await waitFor(() => expect(form.result.current.canSubmit).toBe(true));
    form.rerender({ building: 'building-b', book: 'book-a' });
    expect(form.result.current.canSubmit).toBe(false);
    await waitFor(() => expect(form.result.current.message).toBe(depositReceiptDeniedMessage));
    form.rerender({ building: 'building-b', book: 'book-b' });
    await waitFor(() => expect(form.result.current.canSubmit).toBe(true));
    state.org = 'org-b';
    form.rerender({ building: 'building-b', book: 'book-b' });
    expect(form.result.current.canSubmit).toBe(false);
    await waitFor(() => expect(form.result.current.message).toBe(depositReceiptDeniedMessage));
    expect(state.rpc.mock.calls).toEqual([
      ['org-a', 'building-a', 'book-a'], ['org-a', 'building-b', 'book-a'],
      ['org-a', 'building-b', 'book-b'], ['org-b', 'building-b', 'book-b'],
    ].map(([p_organization_id, p_building_id, p_account_id]) => [
      'can_create_deposit_income_v1', { p_organization_id, p_building_id, p_account_id },
    ]));
  });

  it('cho thử lại khi chưa xác minh được và chỉ mở khi kết quả trả true', async () => {
    state.rpc.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: true });
    const form = mount();
    await waitFor(() => expect(form.result.current.retry).toBeTypeOf('function'));
    expect(form.result.current.canSubmit).toBe(false);
    await form.result.current.retry!();
    await waitFor(() => expect(form.result.current.canSubmit).toBe(true));
  });

  it('không có sổ thì dùng mặc định của RPC, phản hồi khác boolean không xác nhận được quyền', async () => {
    state.rpc.mockResolvedValueOnce({ data: null, error: null });
    await expect(fetchDepositReceiptAccess('org-a', 'building-a', null)).rejects.toThrow('Chưa xác nhận được quyền');
    expect(state.rpc).toHaveBeenCalledWith('can_create_deposit_income_v1', { p_organization_id: 'org-a', p_building_id: 'building-a' });
  });
});
