// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
const io=vi.hoisted(()=>({save:vi.fn(),remove:vi.fn(),sourceError:false,retry:vi.fn()}));
vi.mock('@/hooks/useLeads',()=>({useCreateLead:()=>({mutateAsync:io.save,isPending:false}),useUpdateLead:()=>({mutateAsync:io.save,isPending:false}),useDeleteLead:()=>({mutateAsync:io.remove,isPending:false})}));
vi.mock('@/hooks/useBuildings',()=>({useBuildings:()=>({data:[],isLoading:false,isError:io.sourceError,refetch:io.retry})}));
vi.mock('@/hooks/useRooms',()=>({useRooms:()=>({data:[],isLoading:false,isError:false,refetch:io.retry})}));
import {CreateLeadDialog} from '../CreateLeadDialog';
import {EditLeadDialog} from '../EditLeadDialog';
import {RepeatableWriteUnknownError} from '@/lib/financialWorkflow';
vi.stubGlobal('ResizeObserver',class {observe(){}unobserve(){}disconnect(){}});
afterEach(()=>{cleanup();vi.resetAllMocks();io.sourceError=false;});
const lead={id:'l1',customer_name:'An',phone:'0900',source:'PHONE',status:'B1_LEAD'} as never;
const unknown=(operation:string)=>new RepeatableWriteUnknownError(operation,new TypeError('Failed to fetch'),[{id:'l1',label:'Khách hẹn cần đối chiếu'}]);
it('lead creation is blocked on source failure with retry',()=>{io.sourceError=true;render(<CreateLeadDialog open onOpenChange={vi.fn()}/>);expect(screen.getByRole('alert').textContent).toContain('Chưa tải đủ');fireEvent.click(screen.getByRole('button',{name:'Tạo khách hẹn'}));expect(io.save).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'Tải lại dữ liệu'}));expect(io.retry).toHaveBeenCalled();});
// Đợt 8 (luật 5): sửa / xoá khách hẹn ghi lặp lại được; kết quả chưa rõ giữ bản nháp và mã, KHÔNG khoá nút.
it('unknown lead update keeps ID and edited draft through refresh and lets the user save again',async()=>{io.save.mockRejectedValue(unknown('cập nhật khách hẹn'));const props={open:true,onOpenChange:vi.fn(),lead};const view=render(<EditLeadDialog {...props}/>);fireEvent.change(screen.getByPlaceholderText('Nguyễn Văn A'),{target:{value:'Draft An'}});fireEvent.click(screen.getByRole('button',{name:'Lưu thay đổi'}));await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('l1'));view.rerender(<EditLeadDialog {...props} lead={{...lead as object,customer_name:'Reloaded'} as never}/>);expect((screen.getByPlaceholderText('Nguyễn Văn A') as HTMLInputElement).value).toBe('Draft An');const again=screen.getByRole('button',{name:'Lưu thay đổi'});expect((again as HTMLButtonElement).disabled).toBe(false);fireEvent.click(again);await waitFor(()=>expect(io.save).toHaveBeenCalledTimes(2));expect(io.save.mock.calls[1][0]).toMatchObject({id:'l1',customer_name:'Draft An'});});
it('a network failure on lead update does not lock the form',async()=>{io.save.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({id:'l1'});const close=vi.fn();render(<EditLeadDialog open onOpenChange={close} lead={lead}/>);fireEvent.click(screen.getByRole('button',{name:'Lưu thay đổi'}));await waitFor(()=>expect(screen.getByRole('alert')).toBeTruthy());const again=screen.getByRole('button',{name:'Lưu thay đổi'});expect((again as HTMLButtonElement).disabled).toBe(false);fireEvent.click(again);await waitFor(()=>expect(close).toHaveBeenCalledWith(false));expect(io.save).toHaveBeenCalledTimes(2);});
it('lead delete unknown keeps confirmation open and lets the user delete again',async()=>{io.remove.mockRejectedValue(unknown('xoá khách hẹn'));render(<EditLeadDialog open onOpenChange={vi.fn()} lead={lead}/>);fireEvent.click(screen.getByRole('button',{name:'Xóa'}));fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button',{name:'Xóa'}));await waitFor(()=>expect(within(screen.getByRole('alertdialog')).getByRole('alert').textContent).toContain('l1'));const again=within(screen.getByRole('alertdialog')).getByRole('button',{name:'Xóa'});expect((again as HTMLButtonElement).disabled).toBe(false);fireEvent.click(again);await waitFor(()=>expect(io.remove).toHaveBeenCalledTimes(2));});

it('mở lịch theo giờ Việt Nam, giữ nguyên khi lưu và đổi rõ UTC khi sửa', async () => {
  io.save.mockResolvedValue({ id:'l1' });
  const {container} = render(<EditLeadDialog open onOpenChange={vi.fn()} lead={{
    ...lead as object, appointment_date:'2027-01-12T02:30:17+00:00'
  } as never}/>);
  const input = container.ownerDocument.querySelector<HTMLInputElement>('input[type="datetime-local"]')!;
  await waitFor(()=>expect(input.value).toBe('2027-01-12T09:30'));
  fireEvent.click(screen.getByRole('button',{name:'Lưu thay đổi'}));
  await waitFor(()=>expect(io.save.mock.calls[0]?.[0].appointment_date).toBe('2027-01-12T02:30:17+00:00'));
  fireEvent.change(input,{target:{value:'2027-01-12T10:00'}});
  fireEvent.click(screen.getByRole('button',{name:'Lưu thay đổi'}));
  await waitFor(()=>expect(io.save.mock.calls[1]?.[0].appointment_date).toBe('2027-01-12T03:00:00.000Z'));
});
it('từ chối lưu phòng không còn trong tòa', async () => {
  render(<EditLeadDialog open onOpenChange={vi.fn()} lead={{ ...lead as object, building_id:'B', room_id:'A1' } as never}/>);
  fireEvent.click(screen.getByRole('button',{name:'Lưu thay đổi'}));
  expect(await screen.findByText(/Căn hộ không còn thuộc tòa/)).toBeTruthy();
  expect(io.save).not.toHaveBeenCalled();
});
