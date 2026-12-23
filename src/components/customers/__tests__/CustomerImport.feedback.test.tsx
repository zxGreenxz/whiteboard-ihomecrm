// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
const io=vi.hoisted(()=>({parse:vi.fn()}));
vi.mock('@/lib/customerExcelHelpers',()=>({parseCustomerExcel:io.parse,downloadCustomerImportTemplate:vi.fn()}));
import {CustomerImportExportDialog} from '../CustomerImportExportDialog';
import {FinancialWorkflowError} from '@/lib/financialWorkflow';
afterEach(()=>{cleanup();vi.resetAllMocks();});
// Đợt 4: lượt nhập không giữ dấu chung nữa. Dòng chưa xong được giữ lại (cùng mã khách của từng dòng) để nhập lại;
// hộp không bị khoá tới khi tải lại trang như trước.
it('dòng chưa xong: hộp giữ đúng các dòng đó qua đóng/mở lại và cho nhập lại cùng mã, không khoá',async()=>{
 const row={full_name:'Khách',phone:'0900',client_id:'id-1'};
 io.parse.mockResolvedValue({validRows:[row,{full_name:'Khách 2',phone:'0901',client_id:'id-2'}],errors:[],warnings:[]});
 const onImport=vi.fn().mockResolvedValueOnce([row]).mockResolvedValueOnce([]);const props={open:true,onOpenChange:vi.fn(),onImport};const view=render(<CustomerImportExportDialog {...props}/>);
 fireEvent.change(document.querySelector('input[type=file]')!,{target:{files:[new File(['x'],'khach.xlsx')]}});
 fireEvent.click(screen.getByRole('button',{name:'Nhập dữ liệu'}));await screen.findByRole('button',{name:'Xác nhận nhập (2 dòng)'});
 fireEvent.click(screen.getByRole('button',{name:'Xác nhận nhập (2 dòng)'}));
 await screen.findByRole('button',{name:'Nhập lại (1 dòng chưa xong)'});
 expect(screen.getAllByRole('alert').some(e=>e.textContent?.includes('Còn 1 dòng'))).toBe(true);
 expect(props.onOpenChange).not.toHaveBeenCalled();view.rerender(<CustomerImportExportDialog {...props} open={false}/>);view.rerender(<CustomerImportExportDialog {...props}/>);
 fireEvent.click(screen.getByRole('button',{name:'Nhập lại (1 dòng chưa xong)'}));
 await waitFor(()=>expect(props.onOpenChange).toHaveBeenCalledWith(false));
 expect(onImport).toHaveBeenCalledTimes(2);
 expect(onImport.mock.calls[1][0]).toEqual([expect.objectContaining({client_id:'id-1'})]);
});

it('đọc lại cùng file trong phiên này giữ đúng mã khách của từng dòng',async()=>{
 io.parse.mockResolvedValueOnce({validRows:[{full_name:'Khách',phone:'0900',client_id:'id-1'}],errors:[],warnings:[]})
  .mockResolvedValueOnce({validRows:[{full_name:'Khách',phone:'0900',client_id:'id-moi'}],errors:[],warnings:[]});
 const onImport=vi.fn().mockRejectedValue(new FinancialWorkflowError('Lỗi lạ.','unknown',[]));render(<CustomerImportExportDialog open onOpenChange={vi.fn()} onImport={onImport}/>);
 fireEvent.change(document.querySelector('input[type=file]')!,{target:{files:[new File(['x'],'khach.xlsx')]}});
 fireEvent.click(screen.getByRole('button',{name:'Nhập dữ liệu'}));await screen.findByRole('button',{name:'Xác nhận nhập (1 dòng)'});
 fireEvent.click(screen.getByRole('button',{name:'Xác nhận nhập (1 dòng)'}));await waitFor(()=>expect(onImport).toHaveBeenCalledTimes(1));
 fireEvent.click(screen.getByRole('button',{name:'Nhập dữ liệu'}));await waitFor(()=>expect(io.parse).toHaveBeenCalledTimes(2));
 fireEvent.click(await screen.findByRole('button',{name:'Xác nhận nhập (1 dòng)'}));await waitFor(()=>expect(onImport).toHaveBeenCalledTimes(2));
 expect(onImport.mock.calls[1][0]).toEqual([expect.objectContaining({client_id:'id-1'})]);
});

it('fully confirmed import closes the dialog after the writer finishes',async()=>{
 io.parse.mockResolvedValue({validRows:[{full_name:'Khách',phone:'0900'}],errors:[],warnings:[]});
 const props={open:true,onOpenChange:vi.fn(),onImport:vi.fn().mockResolvedValue(undefined)};render(<CustomerImportExportDialog {...props}/>);
 fireEvent.change(document.querySelector('input[type=file]')!,{target:{files:[new File(['x'],'khach.xlsx')]}});fireEvent.click(screen.getByRole('button',{name:'Nhập dữ liệu'}));await screen.findByRole('button',{name:'Xác nhận nhập (1 dòng)'});
 fireEvent.click(screen.getByRole('button',{name:'Xác nhận nhập (1 dòng)'}));await waitFor(()=>expect(props.onOpenChange).toHaveBeenCalledWith(false));
});

// Lượt xoá trễ 200 ms sau khi đóng hộp: từng chạy sau khi jsdom đóng, làm đỏ cả lượt CI dù mọi test đều đạt.
const chooseFile=(name:string)=>fireEvent.change(document.querySelector('input[type=file]')!,{target:{files:[new File(['x'],name)]}});

it('gỡ hộp trong 200 ms sau khi đóng thì không còn lượt xoá nào chạy',()=>{
 vi.useFakeTimers();
 try{
  const props={open:true,onOpenChange:vi.fn(),onImport:vi.fn()};const view=render(<CustomerImportExportDialog {...props}/>);
  chooseFile('khach.xlsx');fireEvent.click(screen.getByRole('button',{name:'Close'}));
  expect(props.onOpenChange).toHaveBeenCalledWith(false);act(()=>{vi.advanceTimersByTime(100);});
  expect(vi.getTimerCount()).toBe(1);
  // Radix hẹn thêm lượt 0 ms khi gỡ; cho chạy hết rồi mới đếm. Còn 1 là lượt xoá trễ chưa được huỷ.
  view.unmount();vi.advanceTimersByTime(1);expect(vi.getTimerCount()).toBe(0);
 }finally{vi.useRealTimers();}
});

it('mở lại trước 200 ms: tệp cũ được xoá ngay, tệp vừa chọn không bị lượt xoá trễ làm mất',()=>{
 vi.useFakeTimers();
 try{
  const props={open:true,onOpenChange:vi.fn(),onImport:vi.fn()};const view=render(<CustomerImportExportDialog {...props}/>);
  chooseFile('cu.xlsx');fireEvent.click(screen.getByRole('button',{name:'Close'}));
  view.rerender(<CustomerImportExportDialog {...props} open={false}/>);act(()=>{vi.advanceTimersByTime(100);});
  view.rerender(<CustomerImportExportDialog {...props}/>);expect(screen.queryByText('cu.xlsx')).toBeNull();
  chooseFile('moi.xlsx');act(()=>{vi.advanceTimersByTime(1000);});
  expect(screen.getByText('moi.xlsx')).toBeTruthy();
 }finally{vi.useRealTimers();}
});

it('rời trang khi đang nhập: lượt nhập xong sau đó không hẹn lượt xoá mới',async()=>{
 io.parse.mockResolvedValue({validRows:[{full_name:'Khách',phone:'0900'}],errors:[],warnings:[]});
 let finish!:()=>void;const props={open:true,onOpenChange:vi.fn(),onImport:vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;}))};
 const view=render(<CustomerImportExportDialog {...props}/>);
 chooseFile('khach.xlsx');fireEvent.click(screen.getByRole('button',{name:'Nhập dữ liệu'}));
 fireEvent.click(await screen.findByRole('button',{name:'Xác nhận nhập (1 dòng)'}));await waitFor(()=>expect(props.onImport).toHaveBeenCalledOnce());
 vi.useFakeTimers();
 try{
  view.unmount();vi.advanceTimersByTime(1);await act(async()=>{finish();});
  expect(props.onOpenChange).toHaveBeenCalledWith(false);expect(vi.getTimerCount()).toBe(0);
 }finally{vi.useRealTimers();}
});
