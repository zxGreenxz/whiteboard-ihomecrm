// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const io=vi.hoisted(()=>({ buildings:[{id:'building-a',name:'Toà A',images:[]}], rooms:[] as Array<Record<string,unknown>>,reply:vi.fn(),success:vi.fn(),error:vi.fn() }));
vi.mock('@/integrations/supabase/client',()=>({supabase:{from:()=>{
 let patch:Record<string,unknown>={};let ids:string[]=[];
 const invoke=()=>io.reply({patch,ids});
 const q={update:(value:Record<string,unknown>)=>{patch=value;return q;},eq:(_key:string,id:string)=>{ids=[id];return q;},in:(_key:string,value:string[])=>{ids=value;return q;},select:()=>q,
 single:async()=>{const result=await invoke();return {...result,data:Array.isArray(result.data)?result.data[0]??null:result.data};},
 then:(resolve:(value:unknown)=>unknown,reject:(error:unknown)=>unknown)=>Promise.resolve(invoke()).then(resolve,reject)};
 return q;
}}}));
const read = vi.hoisted(() => ({ failure: '', retry: vi.fn() }));
const result = (key: string, data: unknown[]) => read.failure === key
  ? { isError: true, error: new Error('network'), refetch: read.retry }
  : { data };
vi.mock('@/hooks/useBuildings',()=>({useBuildings:()=>result('building', io.buildings),useUpdateBuilding:()=>({mutate:vi.fn(),isPending:false})}));
vi.mock('@/hooks/useRooms',()=>({useRoomsWithImages:()=>result('room', io.rooms)}));
vi.mock('@/components/ui/searchable-select',()=>({SearchableSelect:({value,onValueChange,options,placeholder,disabled}:{value:string;onValueChange:(value:string)=>void;options:Array<{value:string;label:string}>;placeholder:string;disabled?:boolean})=><select aria-label={placeholder} value={value} onChange={event=>onValueChange(event.target.value)} disabled={disabled}><option value="">{placeholder}</option>{options.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select>}));
const imageEditor=({value,onChange,onUploadingChange}:{value:string[];onChange:(value:string[])=>void;onUploadingChange?:(busy:boolean)=>void})=><div><input aria-label="Ảnh test" value={value.join(',')} onChange={event=>onChange(event.target.value?[event.target.value]:[])}/><button type="button" onClick={()=>onUploadingChange?.(true)}>Bắt đầu upload test</button><button type="button" onClick={()=>onUploadingChange?.(false)}>Xong upload test</button></div>;
vi.mock('../SaleImageManager',()=>({default:(props:Parameters<typeof imageEditor>[0])=>imageEditor(props)}));
vi.mock('../mobile/MobileImageGrid',()=>({default:(props:Parameters<typeof imageEditor>[0])=>imageEditor(props)}));
vi.mock('sonner',()=>({toast:{success:io.success,error:io.error}}));
import SaleImagesTab from '../SaleImagesTab';
import MobileSaleInfo from '../mobile/MobileSaleInfo';
beforeEach(()=>{vi.clearAllMocks();io.rooms=[{id:'room-a',name:'Phòng A',code:'A',floor:1,images:[],amenities:['Giường']},{id:'room-b',name:'Phòng B',code:'B',floor:1,images:[],amenities:[]}];io.reply.mockImplementation(({patch,ids}:{patch:Record<string,unknown>;ids:string[]})=>Promise.resolve({data:ids.map(id=>({id,...patch})),error:null}));});
afterEach(()=>{read.failure='';cleanup();vi.restoreAllMocks();});

it.each([false, true])('báo riêng lỗi tải toà và lỗi tải phòng, có nút tải lại, mobile=%s', async mobile => {
  const client = new QueryClient();
  const page = () => <QueryClientProvider client={client}>{mobile ? <MobileSaleInfo /> : <SaleImagesTab />}</QueryClientProvider>;
  read.failure = 'building';
  const view = render(page());
  expect(screen.getByText('Chưa tải được danh sách toà nhà.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
  await waitFor(() => expect(read.retry).toHaveBeenCalledTimes(1));
  read.failure = 'room';
  view.rerender(page());
  if (mobile) {
    fireEvent.click(screen.getByRole('button', { name: /Toà nhà Chọn toà nhà/ }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Toà A/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Thông tin phòng' }));
  } else {
    fireEvent.change(screen.getByLabelText('Chọn toà nhà'), { target: { value: 'building-a' } });
  }
  expect(screen.getByText('Chưa tải được danh sách phòng.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
  await waitFor(() => expect(read.retry).toHaveBeenCalledTimes(2));
});
async function setup(mobile:boolean,similar=true){
 const client=new QueryClient();const node=<QueryClientProvider client={client}>{mobile?<MobileSaleInfo/>:<SaleImagesTab/>}</QueryClientProvider>;
 const view=render(node);
 if(mobile){
  fireEvent.click(screen.getByRole('button',{name:/Toà nhà Chọn toà nhà/}));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button',{name:/Toà A/}));
  fireEvent.click(screen.getByRole('button',{name:'Thông tin phòng'}));
  fireEvent.click(screen.getByRole('button',{name:/Phòng Chọn phòng/}));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button',{name:/Phòng A/}));
 }else{
  fireEvent.change(screen.getByLabelText('Chọn toà nhà'),{target:{value:'building-a'}});
  fireEvent.change(screen.getByLabelText('Chọn phòng'),{target:{value:'room-a'}});
 }
 await waitFor(()=>expect(screen.getAllByLabelText('Ảnh test').length).toBeGreaterThan(0));
 const imageInputs=screen.getAllByLabelText('Ảnh test');const image=imageInputs[imageInputs.length-1];
 fireEvent.change(image,{target:{value:'new.jpg'}});
 if(similar){
  if(mobile){
   fireEvent.click(screen.getByRole('button',{name:/Đồng bộ ảnh sang phòng tương tự/}));
   fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button',{name:/Phòng B/}));
  }else fireEvent.change(screen.getByLabelText('Thêm phòng tương tự…'),{target:{value:'room-b'}});
 }
 return {view,node,image,save:()=>fireEvent.click(screen.getByRole('button',{name:similar?'Lưu & đồng bộ (2 phòng)':'Lưu thông tin phòng'}))};
}
it.each([false,true])('secondary error explicitly retains primary receipt/name/ID and drafts mobile=%s',async mobile=>{
 io.reply.mockImplementation(({patch,ids}:{patch:Record<string,unknown>;ids:string[]})=>Promise.resolve(ids[0]==='room-a'?{data:[{id:'room-a',...patch}],error:null}:{data:null,error:{code:'42501',message:'PRIVATE_ROOM_SCHEMA'}}));
 const state=await setup(mobile);state.save();
 await waitFor(()=>expect(io.error).toHaveBeenCalledTimes(1));
 expect(JSON.stringify(io.error.mock.calls)).toContain('Phòng A');
 expect(JSON.stringify(io.error.mock.calls)).toContain('room-a');
 expect(JSON.stringify(io.error.mock.calls)).toContain('Đã lưu');
 expect(JSON.stringify(io.error.mock.calls)).not.toContain('PRIVATE_ROOM_SCHEMA');
 expect(io.success).not.toHaveBeenCalled();expect(state.image).toHaveProperty('value','new.jpg');
 io.rooms=io.rooms.map(room=>({...room,images:[]}));
 state.view.rerender(state.node);
 expect(state.image).toHaveProperty('value','new.jpg');
 expect(screen.getByRole('alert').textContent).toContain('room-a');
});
it.each([false,true])('primary denial is safe and does not claim any room was saved mobile=%s',async mobile=>{
 io.reply.mockResolvedValue({data:null,error:{code:'42501',message:'PRIVATE_ROOM_SCHEMA'}});
 const state=await setup(mobile);state.save();
 await waitFor(()=>expect(io.error).toHaveBeenCalledTimes(1));
 expect(JSON.stringify(io.error.mock.calls)).not.toContain('PRIVATE_ROOM_SCHEMA');
 expect(JSON.stringify(io.error.mock.calls)).not.toContain('Đã lưu');
 expect(io.reply).toHaveBeenCalledTimes(1);expect(io.success).not.toHaveBeenCalled();
 expect(state.image).toHaveProperty('value','new.jpg');
});
it.each([false,true])('primary zero-row receipt never starts image replication or succeeds mobile=%s',async mobile=>{
 io.reply.mockResolvedValue({data:[],error:null});const state=await setup(mobile);state.save();
 await waitFor(()=>expect(io.error).toHaveBeenCalledTimes(1));
 expect(io.reply).toHaveBeenCalledTimes(1);expect(io.success).not.toHaveBeenCalled();expect(state.image).toHaveProperty('value','new.jpg');
});
it.each([false,true])('missing secondary rows is partial rather than full success mobile=%s',async mobile=>{
 io.reply.mockImplementation(({patch,ids}:{patch:Record<string,unknown>;ids:string[]})=>Promise.resolve({data:ids[0]==='room-a'?[{id:'room-a',...patch}]:[],error:null}));
 const state=await setup(mobile);state.save();await waitFor(()=>expect(io.error).toHaveBeenCalledTimes(1));
 expect(JSON.stringify(io.error.mock.calls)).toContain('Đã lưu');
 expect(JSON.stringify(io.error.mock.calls)).toContain('room-a');
 expect(io.success).not.toHaveBeenCalled();
});
it.each([false,true])('positive receipts announce the actual primary name and verified room count mobile=%s',async mobile=>{
 const state=await setup(mobile);state.save();
 await waitFor(()=>expect(io.success).toHaveBeenCalledTimes(1));
 expect(JSON.stringify(io.success.mock.calls)).toContain('Phòng A');
 expect(JSON.stringify(io.success.mock.calls)).toContain('2 phòng');
 expect(io.error).not.toHaveBeenCalled();
 expect(state.image).toHaveProperty('value','new.jpg');
});

it.each([false,true])('W4 — Sale Admin: refetch khác phiên bản phải giữ ảnh nháp, chặn lưu và chỉ bỏ nháp khi chọn đọc lại, mobile=%s',async mobile=>{
 const state=await setup(mobile,false);
 io.rooms=io.rooms.map(room=>({...room,images:room.id==='room-a'?['server.jpg']:[]}));
 state.view.rerender(<QueryClientProvider client={new QueryClient()}>{mobile?<MobileSaleInfo/>:<SaleImagesTab/>}</QueryClientProvider>);
 expect(screen.getAllByLabelText('Ảnh test').at(-1)).toHaveProperty('value','new.jpg');
 expect(screen.getByRole('button',{name:'Lưu thông tin phòng'})).toHaveProperty('disabled',true);
 expect(io.reply).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Đọc bản mới, bỏ nháp phòng'}));
 expect(screen.getAllByLabelText('Ảnh test').at(-1)).toHaveProperty('value','server.jpg');
});

it.each([false,true])('W4 — Quản lý: không chấp nhận bỏ nháp thì chuyển phòng vẫn giữ phòng và ảnh đang sửa, mobile=%s',async mobile=>{
 const state=await setup(mobile,false);
 const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
 if(mobile){
  fireEvent.click(screen.getByRole('button',{name:/Phòng Phòng A/}));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button',{name:/Phòng B/}));
 }else fireEvent.change(screen.getByLabelText('Chọn phòng'),{target:{value:'room-b'}});
 expect(confirm).toHaveBeenCalledTimes(1);
 expect(state.image).toHaveProperty('value','new.jpg');
 if(!mobile)expect(screen.getByLabelText('Chọn phòng')).toHaveProperty('value','room-a');
 expect(io.reply).not.toHaveBeenCalled();
});

it.each([false, true])('tạo ô tải mới khi đổi phòng để không thử lại tệp của phòng trước, mobile=%s', async mobile => {
  const { image } = await setup(mobile, false);
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  if (mobile) {
    fireEvent.click(screen.getByRole('button', { name: /Phòng Phòng A/ }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Phòng B/ }));
  } else {
    fireEvent.change(screen.getByLabelText('Chọn phòng'), { target: { value: 'room-b' } });
  }
  expect(image.isConnected).toBe(false);
  expect(screen.getAllByLabelText('Ảnh test').at(-1)).toHaveProperty('value', '');
});

it.each([false, true])('không giữ tệp chờ thử lại khi chuyển toà, mobile=%s', async mobile => {
  io.buildings.push({ id: 'building-b', name: 'Toà B', images: [] });
  try {
    render(<QueryClientProvider client={new QueryClient()}>{mobile ? <MobileSaleInfo /> : <SaleImagesTab />}</QueryClientProvider>);
    const select = async (name: 'a' | 'b') => {
      if (mobile) {
        fireEvent.click(screen.getByRole('button', { name: /Toà nhà/ }));
        fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: new RegExp('Toà ' + name.toUpperCase()) }));
      } else {
        fireEvent.change(screen.getByLabelText('Chọn toà nhà'), { target: { value: 'building-' + name } });
      }
    };
    await select('a');
    const first = screen.getByLabelText('Ảnh test');
    await select('b');
    expect(first.isConnected).toBe(false);
    expect(screen.getByLabelText('Ảnh test')).toHaveProperty('value', '');
  } finally {
    io.buildings.pop();
  }
});

it.each([false,true])('W4 — Sale Admin: upload đang chạy phải khóa lưu, đổi phòng/toà và báo busy cho trang cha, mobile=%s',async mobile=>{
 const state=await setup(mobile,false);
 const busy=vi.fn();
 state.view.rerender(<QueryClientProvider client={new QueryClient()}>{mobile?<MobileSaleInfo onBusyChange={busy}/>:<SaleImagesTab onBusyChange={busy}/>}</QueryClientProvider>);
 fireEvent.click(screen.getAllByRole('button',{name:'Bắt đầu upload test'}).at(-1)!);
 expect(screen.getByRole('button',{name:'Lưu thông tin phòng'})).toHaveProperty('disabled',true);
 if(mobile){
  expect(screen.getByRole('button',{name:/Phòng Phòng A/})).toHaveProperty('disabled',true);
  expect(screen.getByRole('button',{name:/Toà nhà Toà A/})).toHaveProperty('disabled',true);
 }else{
  expect(screen.getByLabelText('Chọn phòng')).toHaveProperty('disabled',true);
  expect(screen.getByLabelText('Chọn toà nhà')).toHaveProperty('disabled',true);
 }
 expect(busy).toHaveBeenLastCalledWith(true);
 expect(io.reply).not.toHaveBeenCalled();
});

it.each([false,true])('W4 — Quản lý: upload không tạo ảnh phải nhận bản mới sau khi hết busy, mobile=%s',async mobile=>{
 const state=await setup(mobile,false);
 // No local edit remains: an upload may fail without producing a new image.
 fireEvent.change(screen.getAllByLabelText('Ảnh test').at(-1)!,{target:{value:''}});
 fireEvent.click(screen.getAllByRole('button',{name:'Bắt đầu upload test'}).at(-1)!);
 io.rooms=io.rooms.map(room=>({...room,images:room.id==='room-a'?['server.jpg']:[]}));
 state.view.rerender(<QueryClientProvider client={new QueryClient()}>{mobile?<MobileSaleInfo/>:<SaleImagesTab/>}</QueryClientProvider>);
 expect(screen.getAllByLabelText('Ảnh test').at(-1)).toHaveProperty('value','');
 fireEvent.click(screen.getAllByRole('button',{name:'Xong upload test'}).at(-1)!);
 await waitFor(()=>expect(screen.getAllByLabelText('Ảnh test').at(-1)).toHaveProperty('value','server.jpg'));
 state.save();
 await waitFor(()=>expect(io.reply).toHaveBeenCalledTimes(1));
 expect(io.reply.mock.calls[0][0].patch.images).toEqual(['server.jpg']);
});

it.each([false,true])('W4 — Quản lý: hoàn tác nháp phải nhận bản mới đã hoãn, mobile=%s',async mobile=>{
 const state=await setup(mobile,false);
 io.rooms=io.rooms.map(room=>({...room,images:room.id==='room-a'?['server.jpg']:[]}));
 state.view.rerender(<QueryClientProvider client={new QueryClient()}>{mobile?<MobileSaleInfo/>:<SaleImagesTab/>}</QueryClientProvider>);
 expect(screen.getByRole('button',{name:'Lưu thông tin phòng'})).toHaveProperty('disabled',true);
 fireEvent.change(screen.getAllByLabelText('Ảnh test').at(-1)!,{target:{value:''}});
 await waitFor(()=>expect(screen.getAllByLabelText('Ảnh test').at(-1)).toHaveProperty('value','server.jpg'));
 expect(io.reply).not.toHaveBeenCalled();
});
