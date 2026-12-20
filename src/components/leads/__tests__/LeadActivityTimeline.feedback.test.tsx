// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
const io=vi.hoisted(()=>({save:vi.fn(),remove:vi.fn(),sourceError:false,retry:vi.fn(),activities:[] as unknown[]}));
vi.mock('@/hooks/useLeadActivities',()=>({useLeadActivities:()=>({data:io.activities,isLoading:false,isError:io.sourceError,error:io.sourceError?new Error('raw SQL'):null,refetch:io.retry}),useCreateLeadActivity:()=>({mutate:vi.fn(),mutateAsync:io.save,isPending:false}),useDeleteLeadActivity:()=>({mutate:vi.fn(),mutateAsync:io.remove,isPending:false})}));
import {LeadActivityTimeline} from '../LeadActivityTimeline';
import {RepeatableWriteUnknownError} from '@/lib/financialWorkflow';
vi.stubGlobal('ResizeObserver',class {observe(){}unobserve(){}disconnect(){}});
afterEach(()=>{cleanup();vi.resetAllMocks();io.sourceError=false;io.activities=[];});
it('history source failure shows retry instead of an empty timeline',async()=>{io.sourceError=true;render(<LeadActivityTimeline leadId="l1"/>);expect(screen.getByRole('alert').textContent).not.toContain('raw SQL');expect(screen.queryByText('Chưa có hoạt động nào')).toBeNull();fireEvent.click(screen.getByRole('button',{name:/Thử lại|Tải lại/}));await waitFor(()=>expect(io.retry).toHaveBeenCalled());});
// Đợt 8 (luật 5): thêm hoạt động gửi lại đúng mã do trình duyệt sinh, xoá theo mã lặp lại được: kết quả chưa rõ giữ bản
// nháp và mã, KHÔNG khoá nút.
it('unknown activity receipt keeps ID and draft across close and lets the user save again',async()=>{io.save.mockRejectedValue(new RepeatableWriteUnknownError('thêm hoạt động khách hẹn',new TypeError('Failed to fetch'),[{id:'a1',label:'Mã bản ghi đang chờ xác nhận'}]));render(<LeadActivityTimeline leadId="l1"/>);fireEvent.click(screen.getByRole('button',{name:'Thêm'}));fireEvent.change(screen.getByPlaceholderText('VD: Đã gọi điện tư vấn...'),{target:{value:'Draft gọi'}});fireEvent.click(screen.getByRole('button',{name:'Lưu'}));await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('a1'));fireEvent.click(screen.getByRole('button',{name:'Hủy'}));fireEvent.click(screen.getByRole('button',{name:'Thêm'}));expect((screen.getByPlaceholderText('VD: Đã gọi điện tư vấn...') as HTMLInputElement).value).toBe('Draft gọi');const again=screen.getByRole('button',{name:'Lưu'});expect((again as HTMLButtonElement).disabled).toBe(false);fireEvent.click(again);await waitFor(()=>expect(io.save).toHaveBeenCalledTimes(2));expect(io.save.mock.calls[1][0]).toMatchObject({lead_id:'l1',description:'Draft gọi'});});
it('a network failure on adding an activity does not lock the form',async()=>{io.save.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({id:'a2'});render(<LeadActivityTimeline leadId="l1"/>);fireEvent.click(screen.getByRole('button',{name:'Thêm'}));fireEvent.click(screen.getByRole('button',{name:'Lưu'}));await waitFor(()=>expect(screen.getByRole('alert')).toBeTruthy());const again=screen.getByRole('button',{name:'Lưu'});expect((again as HTMLButtonElement).disabled).toBe(false);fireEvent.click(again);await waitFor(()=>expect(io.save).toHaveBeenCalledTimes(2));});
it('unknown activity delete shows the ID and leaves the delete button usable',async()=>{io.activities=[{id:'a1',lead_id:'l1',activity_type:'NOTE',description:'Gọi lần đầu',notes:null,created_at:'2026-11-20T01:00:00.000Z'}];vi.stubGlobal('confirm',()=>true);io.remove.mockRejectedValueOnce(new RepeatableWriteUnknownError('xoá hoạt động khách hẹn',new TypeError('Failed to fetch'),[{id:'a1',label:'Hoạt động cần đối chiếu'}])).mockRejectedValue(new TypeError('Failed to fetch'));render(<LeadActivityTimeline leadId="l1"/>);const trash=()=>screen.getAllByRole('button').find(button=>button.querySelector('svg.lucide-trash2, svg.lucide-trash-2'))!;fireEvent.click(trash());await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('a1'));expect((trash() as HTMLButtonElement).disabled).toBe(false);fireEvent.click(trash());await waitFor(()=>expect(io.remove).toHaveBeenCalledTimes(2));await waitFor(()=>expect(screen.getByRole('alert').textContent).not.toContain('a1'));expect((trash() as HTMLButtonElement).disabled).toBe(false);fireEvent.click(trash());await waitFor(()=>expect(io.remove).toHaveBeenCalledTimes(3));});

it('gửi đúng giờ hẹn Việt Nam cho cột scheduled_at không có múi giờ', async () => {
  io.save.mockResolvedValueOnce({ id: 'a1' });
  render(<LeadActivityTimeline leadId="l1" />);
  fireEvent.click(screen.getByRole('button', { name: 'Thêm' }));
  fireEvent.change(document.querySelector('input[type="datetime-local"]')!, {
    target: { value: '2027-01-12T13:45' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
  await waitFor(() => expect(io.save).toHaveBeenCalledOnce());
  expect(io.save.mock.calls[0][0]).toMatchObject({ scheduled_at: '2027-01-12T13:45', completed_at: null });
});

it('đọc giờ hẹn theo giờ Việt Nam và giờ tạo từ UTC khi PostgREST không trả độ lệch', () => {
  io.activities = [{
    id: 'a1', lead_id: 'l1', activity_type: 'NOTE',
    scheduled_at: '2027-01-12T13:45:00', created_at: '2027-01-11T17:05:22.123456',
  }];
  render(<LeadActivityTimeline leadId="l1" />);
  expect(screen.getByText('Hẹn 12/01/2027 13:45')).toBeTruthy();
  expect(screen.getByText('Tạo lúc 12/01/2027 00:05')).toBeTruthy();
});

it('không đổi múi giờ hai lần với dữ liệu đã có độ lệch', () => {
  io.activities = [{
    id: 'a2', lead_id: 'l1', activity_type: 'NOTE',
    scheduled_at: '2027-01-12T00:05:00+07:00', created_at: '2027-01-11T17:00:00Z',
  }];
  render(<LeadActivityTimeline leadId="l1" />);
  expect(screen.getByText('Hẹn 12/01/2027 00:05')).toBeTruthy();
  expect(screen.getByText('Tạo lúc 12/01/2027 00:00')).toBeTruthy();
});
