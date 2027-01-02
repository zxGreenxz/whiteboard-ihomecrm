// @vitest-environment jsdom
import { uploadFile } from '@/lib/storage';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
const io=vi.hoisted(()=>({save:vi.fn(),sourceError:false,retry:vi.fn(),meters:[{meter_id:'m1',meter_code:'M1',meter_name:'Điện P1',room_name:'P1',meter_type_value:'ELECTRICITY',last_reading:5,last_reading_date:null}]}));
vi.mock('@/hooks/useMeterReadings',()=>({
  useMeterReadingStats: () => ({ data: { closedMeters: [{ id: 'm3', code: 'CTD-A-L03' }] } }),
  useBulkCreateMeterReadings:()=>({mutateAsync:io.save,isPending:false}),useUpdateMeterReading:()=>({mutateAsync:io.save,isPending:false}),MeterReadingBatchPartialError:class extends Error{}}));
vi.mock('@/hooks/useMeters',()=>({useUnrecordedMeters:()=>({data:io.meters,isLoading:false,isError:false,refetch:io.retry})}));
vi.mock('@/hooks/useBuildings',()=>({useBuildings:()=>({data:[{id:'b1',name:'Tòa A'}],isLoading:false,isError:io.sourceError,refetch:io.retry})}));
vi.mock('@/hooks/useRooms',()=>({useRooms:()=>({data:[{id:'r1',name:'P1'}],isLoading:false,isError:false,refetch:io.retry})}));
vi.mock('@/hooks/useAuth',()=>({useAuth:()=>({data:{id:'actor'}})}));
vi.mock('@/lib/storage',()=>({uploadFile:vi.fn(),sanitizeStorageFileName:(v:string)=>v}));
vi.mock('sonner',()=>({toast:{error:vi.fn(),info:vi.fn()}}));
vi.mock('@/components/ui/select',()=>({Select:(p:{children:React.ReactNode;value:string;onValueChange:(value:string)=>void;disabled?:boolean})=><select disabled={p.disabled} value={p.value ?? ''} onChange={e=>p.onValueChange(e.target.value)}><option value=""/>{p.children}</select>,SelectTrigger:()=>null,SelectValue:()=>null,SelectContent:(p:{children:React.ReactNode})=><>{p.children}</>,SelectItem:(p:{value:string;children:React.ReactNode})=><option value={p.value}>{p.children}</option>}));
import MeterReadingForm from '../MeterReadingForm';
import {FinancialWorkflowError,RepeatableWriteUnknownError} from '@/lib/financialWorkflow';
import {MeterReadingsRejectedError} from '@/lib/meterReadingRpc';
import {formatISODateVN,vnTodayISO} from '@/lib/vnDate';
vi.stubGlobal('ResizeObserver',class {observe(){}unobserve(){}disconnect(){}});
afterEach(()=>{cleanup();vi.resetAllMocks();io.sourceError=false;});
const reading={id:'r1',meter_id:'m1',building_id:'b1',room_id:'r1',meter_type:'ELECTRICITY',current_reading:10,previous_reading:5,reading_date:'2026-09-30',settlement_month:'2026-09'} as never;
it('Tất cả phòng cho ghi riêng dòng đã nhập, xem công tơ đã chốt không thay đổi bản nháp', async () => {
  const previous = io.meters;
  try {
    io.meters = [previous[0], { ...previous[0], meter_id: 'm2', meter_code: 'M2', last_reading: 9 }];
    io.save.mockResolvedValue([]);
    render(<MeterReadingForm open onOpenChange={vi.fn()} reading={null} />);
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'b1' } });
    const input = await screen.findByLabelText('Chỉ số mới M1');
    const checkbox = screen.getByRole('checkbox', { name: 'Công tơ chưa chốt trong tháng' });
    expect(screen.queryByText('A-L03')).toBeNull();
    fireEvent.change(input, { target: { value: '8' } });
    fireEvent.click(checkbox);
    expect(await screen.findByText('A-L03')).toBeTruthy();
    expect(screen.getAllByLabelText(/^Chỉ số mới/)).toHaveLength(2);
    fireEvent.click(checkbox);
    expect(screen.queryByText('A-L03')).toBeNull();
    expect(screen.getByDisplayValue('8')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(io.save).toHaveBeenCalledWith([
      expect.objectContaining({ building_id: 'b1', meter_id: 'm1', current_reading: 8 }),
    ]));
  } finally {
    io.meters = previous;
  }
});

it('Tất cả phòng vẫn chặn chỉ số đã nhập thấp hơn chỉ số đầu', async () => {
  render(<MeterReadingForm open onOpenChange={vi.fn()} reading={null} />);
  fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'b1' } });
  fireEvent.change(await screen.findByLabelText('Chỉ số mới M1'), { target: { value: '4' } });
  fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
  expect(await screen.findByText('Chỉ số mới phải lớn hơn hoặc bằng chỉ số đầu')).toBeTruthy();
  expect(io.save).not.toHaveBeenCalled();
});

it('không gửi nhầm tháng ở Tất cả phòng, giữ số đã nhập để sửa ngày rồi lưu', async () => {
  io.save.mockResolvedValue([]);
  render(<MeterReadingForm open onOpenChange={vi.fn()} reading={null}
    start={{ buildingId: 'b1', month: '2026-12', day: '2026-12-31', type: 'ELECTRICITY' }} />);
  fireEvent.change(await screen.findByLabelText('Chỉ số mới M1'), { target: { value: '12' } });
  const day = screen.getByLabelText('Ngày chốt *');
  const save = screen.getByRole('button', { name: 'Lưu' });
  fireEvent.change(day, { target: { value: '01/01/2027' } });
  fireEvent.blur(day);
  fireEvent.click(save);
  expect(await screen.findByText('Ngày chốt phải thuộc tháng chốt đã chọn.')).toBeTruthy();
  expect(io.save).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue('12')).toBeTruthy();
  fireEvent.change(day, { target: { value: '28/12/2026' } });
  fireEvent.blur(day);
  fireEvent.click(save);
  await waitFor(() => expect(io.save).toHaveBeenCalledWith([
    expect.objectContaining({ meter_id: 'm1', current_reading: 12, reading_date: '2026-12-28' }),
  ]));
  expect(io.save).toHaveBeenCalledTimes(1);
});

it('ngày và tháng chốt mặc định cùng theo giờ Việt Nam khi vừa qua giao thừa', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date('2026-12-31T18:05:00Z'));
    render(<MeterReadingForm open onOpenChange={vi.fn()} reading={null} />);
    expect((screen.getByLabelText('Tháng chốt *') as HTMLInputElement).value).toBe('2027-01');
    expect((screen.getByLabelText('Ngày chốt *') as HTMLInputElement).value).toBe('01/01/2027');
  } finally {
    vi.useRealTimers();
  }
});

it('đổi phòng sau khi lưu lỗi nạp đúng công tơ mới, không gửi lại số của phòng cũ', async () => {
  const previous = io.meters;
  try {
    io.save.mockRejectedValueOnce(new MeterReadingsRejectedError([{ n: 1, status: 'duplicate_month', meterCode: 'M1' }]))
      .mockResolvedValueOnce([]);
    render(<MeterReadingForm open onOpenChange={vi.fn()} reading={null} />);
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'b1' } });
    fireEvent.change(await screen.findByLabelText('Chỉ số mới M1'), { target: { value: '12' } });
    const save = screen.getByRole('button', { name: 'Lưu' });
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('đã có chỉ số'));
    io.meters = [{ ...previous[0], meter_id: 'm2', meter_code: 'M2' }];
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'r1' } });
    const next = await screen.findByLabelText('Chỉ số mới M2');
    expect(screen.queryByDisplayValue('12')).toBeNull();
    expect(screen.queryByText(/đã có chỉ số/i)).toBeNull();
    fireEvent.change(next, { target: { value: '25' } });
    fireEvent.click(save);
    await waitFor(() => expect(io.save).toHaveBeenLastCalledWith([
      expect.objectContaining({ meter_id: 'm2', current_reading: 25 }),
    ]));
  } finally {
    io.meters = previous;
  }
});

it('required building source error blocks meter reading save with retry',()=>{io.sourceError=true;render(<MeterReadingForm open onOpenChange={vi.fn()} reading={reading}/>);expect(screen.getByRole('alert').textContent).toContain('Chưa tải đủ');fireEvent.click(screen.getByRole('button',{name:'Lưu'}));expect(io.save).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'Tải lại dữ liệu'}));expect(io.retry).toHaveBeenCalled();});
// Đợt 8: sửa một chỉ số là đặt giá trị theo mã, lặp lại được ⇒ kết quả chưa rõ giữ mã và bản nháp qua đóng/tải lại,
// nhưng KHÔNG khoá: bấm Lưu lại gửi lại đúng giá trị đó.
it.each([
  ['lặp lại được',()=>new RepeatableWriteUnknownError('cập nhật chỉ số',undefined,[{id:'r1',label:'Chỉ số cần đối chiếu'}])],
  ['chưa rõ kiểu cũ',()=>new FinancialWorkflowError('Chưa xác nhận chỉ số.','unknown',[{id:'r1',label:'Chỉ số cần đối chiếu'}])],
])('sửa chỉ số chưa rõ kết quả (%s): giữ mã và bản nháp qua đóng/tải lại, không khoá, bấm lại gửi lại',async(_label,failure)=>{io.save.mockRejectedValue(failure());const props={open:true,onOpenChange:vi.fn(),reading};const view=render(<MeterReadingForm {...props}/>);fireEvent.change(screen.getByDisplayValue('10'),{target:{value:'12'}});fireEvent.click(screen.getByRole('button',{name:'Lưu'}));await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('r1'));view.rerender(<MeterReadingForm {...props} open={false}/>);view.rerender(<MeterReadingForm {...props} reading={{...reading as object,current_reading:99} as never}/>);expect(screen.getByDisplayValue('12')).toBeTruthy();const save=screen.getByRole('button',{name:'Lưu'}) as HTMLButtonElement;expect(save.disabled).toBe(false);fireEvent.click(save);await waitFor(()=>expect(io.save).toHaveBeenCalledTimes(2));expect(io.save).toHaveBeenLastCalledWith(expect.objectContaining({id:'r1',current_reading:12}));expect(props.onOpenChange).not.toHaveBeenCalledWith(false);});

// Đợt 9: ghi hàng loạt gửi lại cùng mã chống trùng (record_meter_readings_v2 khoá toà rồi mới tra mã), nên kết quả chưa rõ
// KHÔNG khoá form: giữ số đã nhập qua làm mới nguồn và đóng/mở, bấm Lưu lại gửi lại đúng các dòng đó.
it('ghi hàng loạt chưa rõ kết quả: giữ số đã nhập qua làm mới nguồn và đóng/mở, không khoá; bấm Lưu lại gửi lại đúng các dòng',async()=>{io.save.mockRejectedValueOnce(new FinancialWorkflowError('Chỉ số mới lưu một phần.','partial',[{id:'r-new',label:'Chỉ số đã nhận mã'}])).mockResolvedValueOnce([]);const props={open:true,onOpenChange:vi.fn(),reading:null};const view=render(<MeterReadingForm {...props}/>);fireEvent.change(screen.getAllByRole('combobox')[0],{target:{value:'b1'}});fireEvent.change(screen.getAllByRole('combobox')[1],{target:{value:'r1'}});const field=await screen.findByLabelText(/Chỉ số mới/);fireEvent.change(field,{target:{value:'12'}});fireEvent.click(screen.getByRole('button',{name:'Lưu'}));await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('r-new'));io.meters=io.meters.map(row=>({...row,last_reading:7}));view.rerender(<MeterReadingForm {...props} open={false}/>);view.rerender(<MeterReadingForm {...props}/>);expect((screen.getByLabelText(/Chỉ số mới/) as HTMLInputElement).value).toBe('12');const save=screen.getByRole('button',{name:'Lưu'}) as HTMLButtonElement;expect(save.disabled).toBe(false);expect((screen.getByLabelText(/Chỉ số mới/) as HTMLInputElement).disabled).toBe(false);fireEvent.click(save);await waitFor(()=>expect(io.save).toHaveBeenCalledTimes(2));expect(io.save.mock.calls[1][0]).toEqual(io.save.mock.calls[0][0]);await waitFor(()=>expect(props.onOpenChange).toHaveBeenCalledWith(false));});
it('tháng đã có chỉ số: hàm ghi từ chối cả lô ⇒ form nêu lỗi và đánh dấu đúng dòng, không giữ dấu chờ',async()=>{
  io.save.mockRejectedValue(new MeterReadingsRejectedError([{n:1,status:'duplicate_month',roomName:'P1',meterCode:'M1',existingValue:140}]));
  render(<MeterReadingForm open onOpenChange={vi.fn()} reading={null}/>);
  fireEvent.change(screen.getAllByRole('combobox')[0],{target:{value:'b1'}});fireEvent.change(screen.getAllByRole('combobox')[1],{target:{value:'r1'}});
  const field=await screen.findByLabelText(/Chỉ số mới/);fireEvent.change(field,{target:{value:'150'}});
  fireEvent.click(screen.getByRole('button',{name:'Lưu'}));
  await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('đã có chỉ số tháng này'));
  expect(io.save).toHaveBeenCalledWith([expect.objectContaining({building_id:'b1',meter_id:'m1',current_reading:150})]);
  expect(screen.getAllByText(/P1 \(M1\): đã có chỉ số tháng này \(140\); mở dòng đó để sửa/).length).toBeGreaterThanOrEqual(2);
  // Từ chối đã xác nhận: không khoá form như kết quả chưa rõ, sửa xong lưu lại được.
  fireEvent.click(screen.getByRole('button',{name:'Lưu'}));await waitFor(()=>expect(io.save).toHaveBeenCalledTimes(2));
});

it('chờ ảnh công tơ trước khi lưu, đóng form thì huỷ lần tải đang dở', async () => {
  const props = { onOpenChange: vi.fn(), reading };
  const { rerender } = render(<MeterReadingForm {...props} open />);
  let signal: AbortSignal | undefined;
  vi.mocked(uploadFile).mockImplementationOnce((_bucket, _key, _file, options) => {
    signal = options?.resilient?.signal;
    return new Promise<string>((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new DOMException('Đã huỷ', 'AbortError')));
    });
  });
  const picker = screen.getByLabelText(/Chọn ảnh công tơ/) as HTMLInputElement;
  expect(picker.tabIndex).toBe(0);
  expect(picker.classList.contains('hidden')).toBe(false);
  fireEvent.change(picker, {
    target: { files: [new File(['ảnh'], 'test.jpg', { type: 'image/jpeg' })] },
  });
  await screen.findByText('Đang chuẩn bị ảnh…');
  const save = screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.submit(save.form!);
  expect(signal?.aborted).toBe(false);
  rerender(<MeterReadingForm {...props} open={false} />);
  await waitFor(() => expect(signal?.aborted).toBe(true));
  expect(io.save).not.toHaveBeenCalled();
});

it('mở từ Bảng chính: chọn sẵn toà, tháng, loại công tơ và ngày chốt; đổi tháng thì ngày chốt theo tháng đó', async ({ onTestFinished }) => {
  // Tháng 01/2027 phải là tháng khác để kiểm nhánh lấy ngày cuối tháng.
  vi.useFakeTimers({ toFake: ['Date'] });
  onTestFinished(() => { vi.useRealTimers(); });
  vi.setSystemTime(new Date('2026-12-15T05:00:00Z'));
  render(<MeterReadingForm open onOpenChange={vi.fn()} reading={null} start={{ buildingId: 'b1', month: '2026-11', day: '2026-11-30', type: 'WATER' }} />);
  expect(screen.getAllByRole('combobox').map((box) => (box as HTMLSelectElement).value)).toEqual(expect.arrayContaining(['b1', 'WATER']));
  const month = screen.getByLabelText('Tháng chốt *') as HTMLInputElement, day = screen.getByLabelText('Ngày chốt *') as HTMLInputElement;
  expect([month.value, day.value]).toEqual(['2026-11', '30/11/2026']);
  fireEvent.change(month, { target: { value: '2027-01' } });
  await waitFor(() => expect(day.value).toBe('31/01/2027'));
});

it('đổi tháng chốt rồi đổi về tháng này: ngày chốt lại là hôm nay, không phải cuối tháng', async () => {
  const today = vnTodayISO();
  render(<MeterReadingForm open onOpenChange={vi.fn()} reading={null} />);
  const month = screen.getByLabelText('Tháng chốt *'), day = screen.getByLabelText('Ngày chốt *') as HTMLInputElement;
  fireEvent.change(month, { target: { value: '2026-02' } });
  await waitFor(() => expect(day.value).toBe('28/02/2026'));
  fireEvent.change(month, { target: { value: today.slice(0, 7) } });
  await waitFor(() => expect(day.value).toBe(formatISODateVN(today)));
});
