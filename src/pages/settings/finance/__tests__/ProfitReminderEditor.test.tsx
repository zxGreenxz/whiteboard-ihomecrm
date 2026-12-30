// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import ProfitReminderEditor from '../ProfitReminderEditor';
import { parseAlertSettings } from '@/hooks/useProfitReminderSettings';
import { FEE_KINDS } from '@/hooks/useFeeConfigMatrix';

const status = vi.hoisted(() => ({ locked: false, denied: false, historyIncomplete: false, save: vi.fn(), reload: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/hooks/useProfitFeeRates', () => ({ useProfitFeeRates: vi.fn() }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }));
vi.mock('@/hooks/useProfitReminderSettings', async importOriginal => ({
  ...await importOriginal<typeof import('@/hooks/useProfitReminderSettings')>(),
  useProfitReminderSettings: () => ({
    refetch: status.reload,
    data: ['tien_nha','invoice','meter','rac','dien'].map(feeCategory => ({
      feeCategory, locked: status.locked, ruleId: '7', dueDay: null, suggestedAmount: null, applicable: null,
      ...(status.locked && {
        historyIncomplete: status.historyIncomplete, dueDay: feeCategory === 'meter' ? null : 31,
        defaultAmount: 1500000, amount: 1000000, notApplicable: feeCategory === 'rac',
        basis: feeCategory === 'rac' ? 'SUGGESTION' : feeCategory === 'dien' ? 'UNVERIFIED' : 'PUBLISHED',
      }),
    })), history: status.locked ? [{
      feeCategory: 'tien_nha', month: '2026-12-01', at: '2026-11-30T00:00Z', reason: 'Kỳ sau', suggestedAmount: 2000000,
    }] : [], canManage: !status.denied,
  }),
  useSaveAlertRule: () => ({ mutateAsync: status.save }),
}));
afterEach(() => { cleanup(); status.locked = false; status.denied = false; status.historyIncomplete = false; status.save.mockReset(); });

function Square() {
  const [month, setMonth] = useState('2026-11');
  return <><button onClick={() => setMonth('2026-12')}>Đổi kỳ</button>
    <ProfitReminderEditor key={month} orgId="org" buildingId="house" month={month} /></>;
}
async function open() {
  render(<Square />);
  fireEvent.click(screen.getByText(/Cảnh báo lợi nhuận/));
  await screen.findByLabelText(/Hạng mục cần nhắc/);
}
describe('Cấu hình cảnh báo theo tòa', () => {
  it('cần lý do, kiểm ngày và lưu đúng phiên bản, không đổi giá của phiếu tự lập', async () => {
    await open();
    expect(screen.getByRole('button',{name:'Lưu từ tháng 2026-11'}).hasAttribute('disabled')).toBe(true);
    fireEvent.change(screen.getByLabelText(/Hạn lập/), { target: { value: '31' } });
    fireEvent.change(screen.getByLabelText(/Mức gợi ý/), { target: { value: '150000' } });
    fireEvent.change(screen.getByLabelText(/Lý do/), { target: { value: ' Đổi lịch ' } });
    fireEvent.click(screen.getByRole('button',{name:'Lưu từ tháng 2026-11'}));
    await waitFor(() => expect(status.save).toHaveBeenCalledWith({
      ruleId: '7', feeCategory: 'tien_nha', dueDay: 31, suggestedAmount: 150000, applicable: null, reason: 'Đổi lịch',
    }));
  });
  it('phiên bản cũ không lưu lặp, cho phép đọc lại ngay trong biểu mẫu', async () => {
    await open();
    status.save.mockRejectedValueOnce({ code: 'PT409' });
    fireEvent.change(screen.getByLabelText(/Lý do/), { target: { value: 'Đổi lịch' } });
    const submit = screen.getByRole('button',{name:'Lưu từ tháng 2026-11'}) as HTMLButtonElement;
    fireEvent.click(submit);
    fireEvent.click(await screen.findByRole('button',{name:'Tải lại quy tắc'}));
    expect(submit.disabled).toBe(true);
    expect(status.reload).toHaveBeenCalledOnce();
  });

  it('đổi hạng mục hoặc đổi tháng không kéo theo giá và lý do cũ', async () => {
    await open();
    fireEvent.change(screen.getByLabelText(/Lý do/), { target: { value: 'Thử' } });
    fireEvent.change(screen.getByLabelText(/Hạng mục cần nhắc/), { target: { value: 'meter' } });
    expect(screen.queryByLabelText(/Mức gợi ý/)).toBeNull();
    expect((screen.getByLabelText(/Lý do/) as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByText('Đổi kỳ'));
    expect(screen.queryByLabelText(/Lý do/)).toBeNull();
    expect(status.save).not.toHaveBeenCalled();
  });
  it.each(['locked','denied'] as const)('không cho ghi khi %s', async key => {
    status[key]=true;
    await open();
    expect(screen.queryByRole('button', {name:/Lưu từ tháng/})).toBeNull();
    expect(status.save).not.toHaveBeenCalled();
  });
  it('hiện lịch và mức đã chốt của từng khoản, tách khỏi lịch sử kỳ sau', async () => {
    status.locked = true;
    await open();
    const locked = () => screen.getByRole('status').textContent;
    const select = (value: string) => fireEvent.change(screen.getByLabelText(/Hạng mục cần nhắc/), { target: { value } });
    expect(locked()).toContain('Hạn 30/11/2026 · Nhắc thiếu phiếu bật · Giá công bố 1.000.000 đ');
    fireEvent.click(screen.getByText(/Lịch sử thay đổi mọi kỳ/));
    expect(screen.getByText(/2.000.000/)).toBeTruthy();
    expect(locked()).not.toContain('2.000.000');
    select('rac');
    expect(locked()).toContain('Nhắc thiếu phiếu tắt · Gợi ý 1.500.000 đ');
    select('dien');
    expect(locked()).toContain('Chưa xác minh được mức đối chiếu');
    expect(locked()).not.toContain('1.000.000');
    select('invoice');
    expect(locked()).toContain('Hạn 30/11/2026');
    expect(locked()).not.toMatch(/Nhắc thiếu phiếu|Giá công bố/);
    select('meter');
    expect(locked()).toContain('Chưa đặt lịch nhắc');
    expect(screen.queryByLabelText(/Lý do/)).toBeNull();
  });
  it('kỳ cũ thiếu căn cứ không được trình bày mức hiện hành như mức đã chốt', async () => {
    status.locked = status.historyIncomplete = true;
    await open();
    const message = screen.getByRole('status').textContent;
    expect(message).toContain('Bản cũ chưa lưu đầy đủ căn cứ');
    expect(message).not.toMatch(/Hạn |1.000.000|1.500.000/);
  });
  it('từ chối kết quả sai công ty, khác nhà, trùng dòng hoặc thiếu hạng mục', () => {
    const rows=[...FEE_KINDS.map(k=>k.key),'invoice','meter'].map(feeCategory=>({
      buildingId:'house',feeCategory,version:'v',ruleId:'0',defaultAmount:null,dueDay:null,applicable:null,
      suggestedAmount:null,basis:'SUGGESTION',amount:null,notApplicable:false,locked:false,canReadLimits:false,
      historyIncomplete:false,ceilingRatioPending:false,
    }));
    const fixture={org:'org',month:'2026-11-01',canManage:false,rows,history:[]};
    const read=(x: unknown)=>parseAlertSettings(x,'org','2026-11-01','house');
    expect(read(fixture).rows).toHaveLength(11);
    expect(()=>read({...fixture,org:'other'})).toThrow();
    expect(()=>read({...fixture,rows:rows.slice(1)})).toThrow();
    expect(()=>read({...fixture,rows:[rows[0],...rows]})).toThrow();
    expect(()=>read({...fixture,rows:rows.map(r=>({...r,buildingId:'other'}))})).toThrow();
    expect(()=>read({...fixture,rows:rows.map(r=>({...r,basis:'CEILING',amount:999}))})).toThrow();
  });
});
