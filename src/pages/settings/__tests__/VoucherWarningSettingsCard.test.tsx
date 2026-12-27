// @vitest-environment jsdom
// Thẻ cài đặt cảnh báo thu chi: chạy hook thật, chỉ giả lời gọi máy chủ.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { VoucherWarningSettingsCard } from '../VoucherWarningSettingsCard';

const m = vi.hoisted(() => ({ rpc: vi.fn(), owner: true }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: m.rpc } }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org-1' }) }));
vi.mock('@/hooks/useCanManageReceivingCashbooks', () => ({ useCanManageReceivingCashbooks: () => ({ allowed: m.owner }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

type Args = { p_over_limit: boolean; p_commission: boolean; p_muted: string[]; p_extra: string[] };
const NGUOI = [{ userId: 'duyet', name: 'Người Duyệt', canApprove: true }, { userId: 'giu-so', name: 'Người Giữ Sổ', canApprove: false }];
let cai: Args;
const luu = () => m.rpc.mock.calls.filter(([ten]) => ten === 'thu_chi_canh_bao_dat_v1').map(([, args]) => args);
const nut = (name: RegExp) => screen.getByRole('switch', { name });
const bat = (name: RegExp) => nut(name).getAttribute('aria-checked');
const mo = async () => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><VoucherWarningSettingsCard /></QueryClientProvider>);
  await screen.findByRole('switch', { name: /Khoản chi vượt mức/ });
};

beforeEach(() => {
  vi.clearAllMocks();
  m.owner = true;
  cai = { p_over_limit: true, p_commission: true, p_muted: [], p_extra: [] };
  m.rpc.mockImplementation(async (ten: string, args: Args) => {
    if (ten === 'thu_chi_canh_bao_dat_v1') {
      cai = args;
      return { data: { overLimit: args.p_over_limit, commission: args.p_commission, muted: args.p_muted, extra: args.p_extra }, error: null };
    }
    return { data: { overLimit: cai.p_over_limit, commission: cai.p_commission, people: NGUOI.map(p => ({ ...p, receives: p.canApprove ? !cai.p_muted.includes(p.userId) : cai.p_extra.includes(p.userId) })) }, error: null };
  });
});
afterEach(cleanup);

describe('VoucherWarningSettingsCard', () => {
  it('không phải chủ công ty thì không hiện thẻ và không hỏi máy chủ', () => {
    m.owner = false;
    const { container } = render(<QueryClientProvider client={new QueryClient()}><VoucherWarningSettingsCard /></QueryClientProvider>);
    expect(container.innerHTML).toBe('');
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('tắt một loại: gửi cả bộ cài đặt, giữ nguyên phần còn lại', async () => {
    await mo();
    fireEvent.click(nut(/Hoa hồng do người khác chi/));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(luu()).toEqual([{ p_organization_id: 'org-1', p_over_limit: true, p_commission: false, p_muted: [], p_extra: [] }]);
    await waitFor(() => expect(bat(/Hoa hồng do người khác chi/)).toBe('false'));
    expect(bat(/Khoản chi vượt mức/)).toBe('true');
  });

  it('tắt người có quyền duyệt và bật thêm người khác: chỉ gửi phần khác mặc định', async () => {
    await mo();
    expect([bat(/Người Duyệt/), bat(/Người Giữ Sổ/)]).toEqual(['true', 'false']);
    fireEvent.click(nut(/Người Duyệt/));
    await waitFor(() => expect(luu()).toHaveLength(1));
    await waitFor(() => expect((nut(/Người Giữ Sổ/) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(nut(/Người Giữ Sổ/));
    await waitFor(() => expect(luu()).toHaveLength(2));
    expect(luu()[0]).toMatchObject({ p_muted: ['duyet'], p_extra: [] });
    expect(luu()[1]).toMatchObject({ p_muted: ['duyet'], p_extra: ['giu-so'] });
  });

  it('lưu hỏng thì báo lỗi và công tắc trở về giá trị của máy chủ', async () => {
    await mo();
    const cu = m.rpc.getMockImplementation()!;
    m.rpc.mockImplementation(async (ten: string, args: Args) => ten === 'thu_chi_canh_bao_dat_v1'
      ? { data: null, error: { code: '42501', message: 'Chỉ chủ công ty xem và đổi được cài đặt cảnh báo.' } } : cu(ten, args));
    fireEvent.click(nut(/Khoản chi vượt mức/));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() => expect(bat(/Khoản chi vượt mức/)).toBe('true'));
  });
});
