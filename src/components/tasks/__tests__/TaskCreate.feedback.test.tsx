// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
const m=vi.hoisted(()=>({create:vi.fn(),khoVp:{id:'kho-vp',name:'Kho Văn Phòng Chung',code:'Chung, VP'}}));
vi.mock('@/hooks/useBuildings',()=>({useBuildings:(options?:{includeVirtual?:boolean})=>query(options?.includeVirtual?[m.khoVp]:[])}));
vi.mock('@/hooks/useRooms',()=>({useRooms:()=>query([])}));
// Sau migration loại việc hệ thống: «decor» nhận lại (system_key, vẫn bật); «kiemtra» là loại máy tạo mới (đang tắt).
vi.mock('@/hooks/useJobTypes',()=>({useJobTypes:()=>query([{id:'loai-sua',name:'sửa'},{id:'loai-decor',name:'decor',system_key:'decor',is_active:true},
 {id:'loai-may',name:'kiemtra',system_key:'kiem_tra_nha',is_active:false}]),useCreateJobType:()=>({isPending:false,mutateAsync:vi.fn()})}));
vi.mock('@/hooks/useJobs',()=>({useProfiles:()=>query([]),useCreateJob:()=>({isPending:false,mutateAsync:m.create})}));
vi.mock('@/hooks/useAuth',()=>({useAuth:()=>({data:{id:'u'}})}));
vi.mock('@/hooks/use-mobile',()=>({useIsMobile:()=>false}));
vi.mock('@/hooks/useMaterials',()=>({useMaterials:()=>query([])}));
vi.mock('@/hooks/useMaterialUsages',()=>({useUpsertJobMaterialUsage:()=>({mutateAsync:vi.fn()})}));
vi.mock('@/components/income-expenses/AttachmentUpload',()=>({default:()=>null}));
vi.mock('@/components/materials/MaterialUsageItemsEditor',()=>({default:()=>null,newUsageItemRow:()=>({id:'line',material_id:null,quantity:''})}));
function query(data:unknown){return {data,status:'success',fetchStatus:'idle',isLoading:false,isError:false,error:null,refetch:vi.fn()}}
import TaskCreateDialog from '../TaskCreateDialog';
afterEach(()=>{cleanup();m.create.mockReset();});
it('bản nháp việc chung tách khỏi tòa ảo, không bắt nhập phòng, tòa hoặc loại',async()=>{
 m.create.mockResolvedValue({id:'job-general'});
 render(<TaskCreateDialog open onOpenChange={vi.fn()} onSuccess={vi.fn()}/>);
 const fill=(name:RegExp,value:string)=>fireEvent.change(screen.getByRole('textbox',{name}),{target:{value}});
 fill(/Mô tả nhanh/,'tn vp sửa đèn');
 fireEvent.click(screen.getByRole('button',{name:'Việc chung'}));
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));
 expect(screen.getByRole('alert').textContent).toContain('Nhập nội dung việc chung');
 expect(m.create).not.toHaveBeenCalled();
 fill(/Nội dung việc chung/,'Tạo tài khoản Zalo 2');
 fireEvent.click(screen.getByRole('button',{name:'Theo tòa'}));
 expect((screen.getByRole('textbox',{name:/Mô tả nhanh/}) as HTMLTextAreaElement).value).toBe('tn vp sửa đèn');
 fireEvent.click(screen.getByRole('button',{name:'Việc chung'}));
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));
 await waitFor(()=>expect(m.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
   title:'Tạo tài khoản Zalo 2',description:'Tạo tài khoản Zalo 2',building_id:null,room_id:null,job_type_id:null,
   status:'IN_PROGRESS',visible_to_customer:false,
 })));
});
it('chọn loại và ngày cho việc chung, loại máy chưa bật không xuất hiện',async()=>{
 m.create.mockResolvedValue({id:'job-general-typed'});
 render(<TaskCreateDialog open onOpenChange={vi.fn()} onSuccess={vi.fn()}/>);
 fireEvent.change(screen.getByRole('textbox',{name:/Mô tả nhanh/}),{target:{value:'chung: máy in'}});
 expect((screen.getByRole('textbox',{name:/Nội dung việc chung/}) as HTMLTextAreaElement).value).toBe('máy in');
 expect(screen.queryByRole('option',{name:'kiemtra'})).toBeNull();
 fireEvent.change(screen.getByLabelText('Loại công việc'),{target:{value:'loai-sua'}});
 fireEvent.change(screen.getByLabelText('Hạn hoàn thành'),{target:{value:'2099-06-01'}});
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));
 await waitFor(()=>expect(m.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
   title:'sửa máy in',job_type_id:'loai-sua',building_id:null,room_id:null,deadline:'2099-06-01T16:59:59.999Z',
 })));
});
it('tạo nhanh trống nêu cú pháp cần nhập, đánh đỏ và focus mô tả',async()=>{
 render(<TaskCreateDialog open onOpenChange={vi.fn()} onSuccess={vi.fn()}/>);
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));const input=screen.getByRole('textbox',{name:/Mô tả nhanh/});
 await waitFor(()=>expect(input.getAttribute('aria-invalid')).toBe('true'));expect(document.activeElement).toBe(input);expect(screen.getByRole('alert').textContent).toContain('phòng');expect(m.create).not.toHaveBeenCalled();
 fireEvent.change(input,{target:{value:'201'}});expect(input.getAttribute('aria-invalid')).toBe('true');expect(screen.getByRole('alert').textContent).not.toBe('');
});
it.each(['vp','chung'])('gõ mã %s tạo được việc ở Kho Văn Phòng Chung (toà ảo)',async ma=>{
 m.create.mockResolvedValue({id:'job-1'});
 render(<TaskCreateDialog open onOpenChange={vi.fn()} onSuccess={vi.fn()}/>);
 fireEvent.change(screen.getByRole('textbox',{name:/Mô tả nhanh/}),{target:{value:`tn ${ma} sửa bóng đèn`}});
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));
 await waitFor(()=>expect(m.create).toHaveBeenCalledWith(expect.objectContaining({building_id:'kho-vp',room_id:null})));
});

it('ô chọn tay không nhận loại máy sinh chưa bật; loại nhận lại vẫn chọn được như cũ',async()=>{
 m.create.mockResolvedValue({id:'job-2'});
 render(<TaskCreateDialog open onOpenChange={vi.fn()} onSuccess={vi.fn()}/>);
 const input=screen.getByRole('textbox',{name:/Mô tả nhanh/});
 fireEvent.change(input,{target:{value:'tn vp kiemtra cửa cuốn'}});
 expect(screen.getByText('Loại công việc "kiemtra" chưa tồn tại. Bấm "Tạo nhanh" để thêm hoặc sửa lại.')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));
 await waitFor(()=>expect(input.getAttribute('aria-invalid')).toBe('true'));expect(m.create).not.toHaveBeenCalled();
 fireEvent.change(input,{target:{value:'tn vp decor ban công'}});
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));
 await waitFor(()=>expect(m.create).toHaveBeenCalledWith(expect.objectContaining({job_type_id:'loai-decor',title:'decor ban công'})));
});
