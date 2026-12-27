// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { OrganizationContext } from '@/contexts/OrganizationContext';
import { indexLosses, type InvoiceLoss } from '@/hooks/useInvoiceLosses';
import { InvoiceLossControl } from '../InvoiceLoss';
import { filterLosses } from '../InvoiceLossReport';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({supabase: {rpc}}));
vi.mock('@/lib/authSession', () => ({getSessionUserId: async () => 'fixture-user'}));
vi.mock('@/hooks/use-toast', () => ({useToast: () => ({toast: vi.fn()})}));
const pending: InvoiceLoss = {
  id:'cd90735d-c210-4e5f-b588-2a334a24aa1e',invoice_id:'292d75d1-6d66-48e3-825c-2ed3993d220b',
  building_id:'a',building:'Tòa A',room_id:'r',room:'101',number:'INV-X',month:'2026-08', amount:130000,paid:70000,
  requested_at:'2026-08-01T04:00:00Z',requested_by:'manager',manager:'Quản lý A',status:'PENDING',
  reviewer:null,reviewed_at:null,mine:false,evidence:'Khách từ chối ngày 1/8',reason:'Đã rời phòng',note:null,
};
const approved: InvoiceLoss = {...pending,status:'APPROVED',reviewed_at:'2026-08-31T18:15:00Z', reviewer:'Chủ'};
const target = {number:'INV-X',amount:130000, invoiceId:pending.invoice_id};
afterEach(() => {cleanup();rpc.mockReset();localStorage.clear();});
function show(owner:boolean,row?:InvoiceLoss) {
  const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
  const org = {selectedOrganizationId:'org',organization:null,selectOrganization:vi.fn(),organizations:[],
    isMultiOrg:false,isLoading:false,isError:false,refetchOrganizations:vi.fn(),isOrphan:false,canChonToChuc:false};
  render(<QueryClientProvider client={client}><OrganizationContext.Provider value={org}>
    <InvoiceLossControl owner={owner} canRequest target={{...target,row}}/>
  </OrganizationContext.Provider></QueryClientProvider>);
}
it('phân quyền đọc chi tiết, hiển thị nhãn đóng và chọn đề nghị mới nhất',() => {
  const rejected:InvoiceLoss = {...pending,status:'REJECTED',mine:true};
  const mine = indexLosses({owner:false, rows:[approved,rejected]});
  expect(mine.rows).toEqual([rejected]);
  expect(mine.latest.get(pending.invoice_id)).toEqual(approved);
  expect(indexLosses({owner:true,rows:[approved,rejected]}).rows).toHaveLength(2);
});
it('chỉ cộng phần đã duyệt theo tháng Việt Nam và đúng quản lý, tòa, phòng',() => {
  const rows = [approved,pending,{...approved,room_id:'x'},{...approved,requested_by:'other'},
    {...approved,building_id:'b'},{...pending,status:'STALE' as const}];
  expect(filterLosses(rows,'APPROVED','a','r','manager','2026-09')).toEqual([approved]);
  expect(filterLosses(rows,'APPROVED','a','r','manager','2026-08')).toEqual([]);
  expect(filterLosses(rows,'PENDING','','','','')).toEqual([pending]);
  expect(filterLosses(rows,'history','','','','')).toHaveLength(1);
});
it('quản lý không thể tự duyệt hay đề nghị lần hai', () => {
  show(false,{...pending,mine:true});
  expect(screen.queryByRole('button')).toBeNull();
});
it('chủ không tự duyệt đề nghị của chính mình kể cả đã đổi vai', () => {
  show(true,{...pending,mine:true});
  expect(screen.queryByRole('button')).toBeNull();
});
it('bắt buộc lý do và bằng chứng, chỉ gửi đúng số còn nợ',async () => {
  show(false);
  rpc.mockImplementation((_key,args) => Promise.resolve({data:{id:args.p_request_id,status:'PENDING'}}));
  fireEvent.click(screen.getByRole('button',{name:'Không thu hồi được'}));
  const fields=screen.getAllByRole('textbox');
  for(const field of fields) fireEvent.change(field,{target:{value:'  '}});
  fireEvent.click(screen.getByText('Gửi chủ duyệt'));
  await screen.findByText('Cần ghi rõ lý do.');
  expect(rpc).not.toHaveBeenCalled();
  fields.forEach((field,i)=>fireEvent.change(field,{target:{value:i?'Cuộc gọi':'Bỏ đi'}}));
  fireEvent.click(screen.getByText('Gửi chủ duyệt'));
  await waitFor(()=>expect(rpc).toHaveBeenCalledWith('invoice_loss_action_v1',expect.objectContaining({
    p_organization_id:'org',p_action:'REQUEST',p_amount:130000,p_reason:'Bỏ đi',p_evidence:'Cuộc gọi',
  })));
});
it('chủ xem bằng chứng, từ chối có lý do và không coi phản hồi rỗng là thành công',async () => {
  show(true,pending);
  rpc.mockResolvedValue({data:null,error:null});
  fireEvent.click(screen.getByText('Xem và duyệt'));
  expect(screen.getByText(/Khách từ chối ngày/)).toBeTruthy();
  fireEvent.click(screen.getByText('Từ chối'));
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'Cần đối chiếu'}});
  fireEvent.click(screen.getByText('Xác nhận từ chối'));
  await screen.findByText(/Chưa xác nhận được/);
  expect(rpc).toHaveBeenCalledWith('invoice_loss_action_v1',expect.objectContaining({
    p_action:'REJECT',p_request_id:pending.id,p_reason:'Cần đối chiếu',
  }));
});
it('duyệt chỉ sau bước xác nhận và giữ nguyên số tiền đã xem', async () => {
  show(true,pending);
  rpc.mockResolvedValue({data:{id:pending.id,status:'APPROVED'},error:null});
  fireEvent.click(screen.getByText('Xem và duyệt'));
  expect(rpc).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Duyệt và đóng nợ'));
  await waitFor(()=>expect(rpc).toHaveBeenCalledWith('invoice_loss_action_v1',expect.objectContaining({
    p_action:'APPROVE',p_request_id:pending.id,p_amount:pending.amount,
  })));
});
