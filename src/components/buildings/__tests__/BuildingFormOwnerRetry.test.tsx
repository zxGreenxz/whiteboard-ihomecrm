// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BuildingWithRelations } from '@/types/building';
const io = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn(), services: vi.fn(), save: vi.fn(), load: vi.fn(), buildingGone: false }));
vi.mock('@/hooks/useBuildings', () => ({useCreateBuilding:()=>({mutateAsync:io.create,isPending:false}),useUpdateBuilding:()=>({mutateAsync:io.update,isPending:false})}));
vi.mock('@/hooks/useBuildingServices',()=>({BuildingServicesPartialError:class extends Error {},useBuildingServices:()=>({}),useUpsertBuildingServices:()=>({mutateAsync:io.services,isPending:false})}));
vi.mock('@/hooks/useServices',()=>({useServices:()=>({})}));
vi.mock('@/hooks/useDocumentTemplates',()=>({useDocumentTemplatesByType:()=>({})}));
vi.mock('../BuildingAddressSection',()=>({default:({setValue}:{setValue:(key:string,value:string)=>void})=><button type="button" onClick={()=>{for(const key of ['province','district','ward','street_address'])setValue(key,'Fixture');}}>Địa chỉ thử</button>}));
vi.mock('../BuildingGeoSection',()=>({default:()=>null}));
vi.mock('../BuildingServicesSection',()=>({default:()=>null}));
vi.mock('../CommissionTiersField',()=>({CommissionTiersField:({onChange}:{onChange:(value:{min_months:number;max_months:number;rate_percent:number}[])=>void})=><button type="button" onClick={()=>onChange([{min_months:5,max_months:6,rate_percent:55}])}>Đổi mức hoa hồng thử</button>}));
vi.mock('@/components/residence/BuildingOwnershipDocs',()=>({default:()=>null}));
vi.mock('@/contexts/OrganizationContext',()=>({useOrganization:()=>({selectedOrganizationId:'org-a'})}));
vi.mock('@/lib/authSession',()=>({getSessionUser:async()=>({id:'actor'})}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{from:()=>{
 // Đợt 9: đọc lại đúng tòa đã tạo theo mã trước khi làm tiếp (`maybeSingle`); `buildingGone` giả tòa đã bị xoá.
 const writer={select:()=>writer,in:()=>writer,eq:()=>writer,maybeSingle:async()=>({data:io.buildingGone?null:{id:'created-once',organization_id:'org-a',deleted_at:null},error:null}),is:async()=>({data:[{id:io.create.mock.results.length?'created-once':'toa-sua',organization_id:'org-a',...(io.create.mock.calls[0]?.[0]??io.update.mock.calls[0]?.[0]?.updates??{})}],error:null})};return writer;
}}}));
vi.mock('@/lib/buildingLegalOwner',async importOriginal=>({...await importOriginal<typeof import('@/lib/buildingLegalOwner')>(),loadBuildingLegalOwner:io.load,saveBuildingLegalOwner:io.save}));
import BuildingFormDialog from '../BuildingFormDialog';
import { EditBuildingDialog } from '../EditBuildingDialog';
import { seedLegacyPending, pendingKeys } from '@/hooks/__tests__/fakeRecordServer';
vi.stubGlobal('ResizeObserver',class { observe() {} unobserve() {} disconnect() {} });
beforeEach(()=>{io.buildingGone=false;localStorage.clear();localStorage.setItem('ihomecrm.selectedOrganizationId','org-a');});
afterEach(()=>{cleanup();vi.resetAllMocks();});
// Sổ nhận TK/TT của toà chỉ cài ở màn "Sổ nhận tiền" (đợt 1 sửa phiếu): form toà không được gửi hai cột này, kể cả null.
const COT_SO_NHAN = ['default_account_id_tk','default_account_id_tt'];
it('đổi cấu hình hoa hồng phải nhập lý do trước mọi bước ghi và gửi lý do cùng thay đổi',async()=>{
 io.load.mockResolvedValue(null);io.update.mockResolvedValue({id:'toa-sua'});io.services.mockResolvedValue(undefined);
 const toa={id:'toa-sua',name:'Toà sửa',code:'TS',province:'Tỉnh',district:'Quận',ward:'Phường',street_address:'1 Đường',status:'ACTIVE',has_elevator:false,commission_tiers:[{min_months:5,max_months:6,rate_percent:50}]} as unknown as BuildingWithRelations;
 render(<BuildingFormDialog open onOpenChange={vi.fn()} building={toa}/>);
 await waitFor(()=>expect((screen.getByRole('button',{name:'Lưu'}) as HTMLButtonElement).disabled).toBe(false));
 fireEvent.click(screen.getByRole('button',{name:'Đổi mức hoa hồng thử'}));
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));
 await screen.findByText('Nhập lý do cụ thể từ 8 đến 2.000 ký tự để lưu lịch sử hoa hồng.');
 expect(io.update).not.toHaveBeenCalled();expect(io.save).not.toHaveBeenCalled();expect(io.services).not.toHaveBeenCalled();
 fireEvent.change(screen.getByLabelText(/Lý do/),{target:{value:'Áp dụng mức mới theo thỏa thuận'}});
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));
 await waitFor(()=>expect(io.update).toHaveBeenCalledWith(expect.objectContaining({commissionChangeReason:'Áp dụng mức mới theo thỏa thuận',updates:expect.objectContaining({commission_tiers:[{min_months:5,max_months:6,rate_percent:55}]})})));
});
it('retries a failed owner save against the created building without creating a duplicate',async()=>{
 io.create.mockResolvedValue({id:'created-once'});io.services.mockResolvedValue(undefined);io.load.mockResolvedValue(null);
 io.save.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
 const scroll=vi.fn();HTMLElement.prototype.scrollIntoView=scroll;
 const close=vi.fn();render(<BuildingFormDialog open onOpenChange={close}/>);
 fireEvent.change(screen.getByPlaceholderText('Nhập tên toà nhà'),{target:{value:'Fixture'}});
 fireEvent.click(screen.getByText('Địa chỉ thử'));
 fireEvent.change(screen.getByLabelText('Họ tên chủ sở hữu'),{target:{value:'Chủ đúng'}});
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));
 await screen.findByText(/Tòa nhà đã lưu với ID created-once. Lần lưu tiếp theo/);
 expect(scroll.mock.contexts).toEqual([screen.getAllByRole('alert')[0]]);
 await waitFor(()=>expect(io.save).toHaveBeenCalledTimes(1));
 expect(close).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));
 await waitFor(()=>expect(close).toHaveBeenCalledWith(false));
 expect(io.create).toHaveBeenCalledTimes(1);
 expect(io.save).toHaveBeenLastCalledWith('created-once',expect.objectContaining({full_name:'Chủ đúng'}));
 for(const cot of COT_SO_NHAN)expect(Object.keys(io.create.mock.calls[0][0])).not.toContain(cot);
});
it('đọc lại chủ sở hữu sau kết quả lưu chưa rõ và bỏ qua ghi lại khi bản ghi đã khớp',async()=>{
 io.create.mockResolvedValue({id:'created-once'});io.services.mockResolvedValue(undefined);
 io.save.mockRejectedValueOnce(new Error('offline'));
 io.load.mockResolvedValue({full_name:'Chủ đúng',birth_year:null,id_number:'',id_issue_date:null,id_issue_place:'Cục Cảnh sát',permanent_address:''});
 const close=vi.fn();render(<BuildingFormDialog open onOpenChange={close}/>);
 fireEvent.change(screen.getByPlaceholderText('Nhập tên toà nhà'),{target:{value:'Fixture'}});
 fireEvent.click(screen.getByText('Địa chỉ thử'));
 fireEvent.change(screen.getByLabelText('Họ tên chủ sở hữu'),{target:{value:'Chủ đúng'}});
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));
 await screen.findByText(/Tòa nhà đã lưu với ID created-once/);
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));
 await waitFor(()=>expect(close).toHaveBeenCalledWith(false));
 expect(io.create).toHaveBeenCalledTimes(1);
 expect(io.save).toHaveBeenCalledTimes(1);
 expect(io.load).toHaveBeenCalledWith('created-once');
});
it('sửa toà không gửi sổ nhận chuyển khoản / thanh toán (không ghi đè cấu hình ở màn Sổ nhận tiền)',async()=>{
 io.load.mockResolvedValue(null);io.update.mockResolvedValue({id:'toa-sua'});io.services.mockResolvedValue(undefined);
 const toa={id:'toa-sua',name:'Toà sửa',code:'TS',province:'Tỉnh',district:'Quận',ward:'Phường',street_address:'1 Đường',status:'ACTIVE',has_elevator:false,contract_template_id:null,invoice_template_id:null,commission_tiers:[{min_months:5,max_months:6,rate_percent:50}],default_account_id_tk:'so-tk',default_account_id_tt:'so-tt'} as unknown as BuildingWithRelations;
 const close=vi.fn();render(<BuildingFormDialog open onOpenChange={close} building={toa}/>);
 expect(screen.queryByText(/Sổ quỹ T[KT] mặc định/)).toBeNull();
 expect(screen.getByText('Sổ nhận chuyển khoản / thanh toán cài ở Tài chính → Sổ quỹ → Sổ nhận tiền.')).toBeTruthy();
 const luu=screen.getByRole('button',{name:'Lưu'}) as HTMLButtonElement;
 await waitFor(()=>expect(luu.disabled).toBe(false));
 fireEvent.click(luu);
 await waitFor(()=>expect(close).toHaveBeenCalledWith(false));
 expect(io.update).toHaveBeenCalledTimes(1);
 const {id,updates}=io.update.mock.calls[0][0];
 expect(id).toBe('toa-sua');expect(updates.name).toBe('Toà sửa');
 for(const cot of COT_SO_NHAN)expect(Object.keys(updates)).not.toContain(cot);
});

// Đợt 9 (luật 5): lõi tòa chưa rõ không còn khoá form. Hook tạo tòa gửi lại đúng mã cũ (createRecordOnce) nên form chỉ việc gửi
// lại rồi làm tiếp chủ sở hữu, dịch vụ. Trước đợt 9: «core unknown keeps entered draft … and never retries core in the same form».
it('core unknown keeps the draft through close/reopen; the next Lưu re-sends the core and finishes owner and services',async()=>{
 const {RepeatableWriteUnknownError}=await import('@/lib/financialWorkflow');
 io.create.mockRejectedValueOnce(new RepeatableWriteUnknownError('tạo tòa nhà',new TypeError('Failed to fetch'))).mockResolvedValueOnce({id:'created-once'});
 io.load.mockResolvedValue(null);io.save.mockResolvedValue(undefined);io.services.mockResolvedValue(undefined);
 const scroll=vi.fn();HTMLElement.prototype.scrollIntoView=scroll;
 const close=vi.fn();const view=render(<BuildingFormDialog open onOpenChange={close}/>);
 fireEvent.change(screen.getByPlaceholderText('Nhập tên toà nhà'),{target:{value:'Tòa draft'}});fireEvent.click(screen.getByText('Địa chỉ thử'));
 fireEvent.change(screen.getByLabelText('Họ tên chủ sở hữu'),{target:{value:'Chủ đúng'}});fireEvent.click(screen.getByRole('button',{name:'Lưu'}));
 await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('Chưa xác nhận được kết quả tạo tòa nhà'));expect(close).not.toHaveBeenCalled();
 expect(scroll.mock.contexts).toEqual([screen.getByRole('alert')]);
 view.rerender(<BuildingFormDialog open={false} onOpenChange={close}/>);view.rerender(<BuildingFormDialog open onOpenChange={close}/>);
 expect((screen.getByPlaceholderText('Nhập tên toà nhà') as HTMLInputElement).value).toBe('Tòa draft');
 expect((screen.getByRole('button',{name:'Lưu'}) as HTMLButtonElement).disabled).toBe(false);
 // Ô chủ sở hữu nạp lại từ máy chủ mỗi lần mở hộp (hành vi sẵn có của form chủ sở hữu): nhập lại rồi lưu.
 fireEvent.change(screen.getByLabelText('Họ tên chủ sở hữu'),{target:{value:'Chủ đúng'}});
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));await waitFor(()=>expect(close).toHaveBeenCalledWith(false));
 expect(io.create).toHaveBeenCalledTimes(2);expect(io.create.mock.calls[1][0]).toEqual(io.create.mock.calls[0][0]);
 expect(io.save).toHaveBeenCalledWith('created-once',expect.objectContaining({full_name:'Chủ đúng'}));expect(io.services).toHaveBeenCalledTimes(1);
});
// Đợt 9: dấu «lưu tòa» bản trước (khoá create) không còn chặn gì; form chỉ nhắc kiểm tra tòa có thể đã tạo, lưu xong thì gỡ dấu.
it('legacy building-form-save marker is only a notice: saving is not blocked and the marker is removed afterwards',async()=>{
 const marker=seedLegacyPending({namespace:'building-form-save',userId:'actor',organizationId:'org-a',businessKey:'create'},new Date(Date.now()-10*60_000));
 io.create.mockResolvedValue({id:'created-once'});io.services.mockResolvedValue(undefined);io.load.mockResolvedValue(null);io.save.mockResolvedValue(undefined);
 const close=vi.fn();render(<BuildingFormDialog open onOpenChange={close}/>);
 await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('không bị chặn'));
 fireEvent.change(screen.getByPlaceholderText('Nhập tên toà nhà'),{target:{value:'Tòa dấu cũ'}});fireEvent.click(screen.getByText('Địa chỉ thử'));
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));await waitFor(()=>expect(close).toHaveBeenCalledWith(false));
 expect(io.create).toHaveBeenCalledTimes(1);expect(pendingKeys()).not.toContain(marker);
});
const toaSua={id:'toa-sua',name:'Toà sửa',code:'TS',type:'APARTMENT',status:'ACTIVE',province:'Tỉnh',district:'Quận',ward:'Phường',street_address:'1 Đường',total_floors:null,description:null,commission_tiers:[{min_months:5,max_months:6,rate_percent:50}]} as never;
// Đợt 9: hộp «Chỉnh sửa tòa» (EditBuildingDialog) không còn dấu lồng: sửa tòa đặt giá trị theo mã (cách A), kết quả chưa rõ không
// khoá, bấm Cập nhật lại gửi lại đúng thông tin; dấu bản trước của đúng tòa được gỡ sau khi lưu xong.
it('EditBuildingDialog: unknown update does not lock; the next Cập nhật re-sends and the legacy marker of that building is removed',async()=>{
 const {FinancialWorkflowError}=await import('@/lib/financialWorkflow');
 const marker=seedLegacyPending({namespace:'building-owner-form-save',userId:'actor',organizationId:'org-a',businessKey:'edit:toa-sua'},new Date(Date.now()-10*60_000));
 io.load.mockResolvedValue(null);io.update.mockRejectedValueOnce(new FinancialWorkflowError('Chưa xác nhận cập nhật tòa.','unknown',[{id:'toa-sua',label:'Tòa cần đối chiếu'}])).mockResolvedValueOnce({id:'toa-sua'});
 const close=vi.fn();render(<EditBuildingDialog open onOpenChange={close} building={toaSua}/>);
 const submit=()=>screen.getByRole('button',{name:'Cập nhật'}) as HTMLButtonElement;
 await waitFor(()=>expect(submit().disabled).toBe(false));
 fireEvent.click(submit());await waitFor(()=>expect(screen.getAllByRole('alert').map(node=>node.textContent).join(' ')).toContain('Chưa xác nhận'));
 expect(close).not.toHaveBeenCalled();expect(submit().disabled).toBe(false);
 fireEvent.click(submit());await waitFor(()=>expect(close).toHaveBeenCalledWith(false));
 expect(io.update).toHaveBeenCalledTimes(2);expect(io.update.mock.calls[1][0]).toEqual(io.update.mock.calls[0][0]);
 expect(pendingKeys()).not.toContain(marker);
});it('closing partial for reconciliation preserves the saved core ID and draft on reopening',async()=>{
 io.create.mockResolvedValue({id:'created-once'});io.services.mockResolvedValue(undefined);io.load.mockResolvedValue(null);io.save.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
 const close=vi.fn();const view=render(<BuildingFormDialog open onOpenChange={close}/>);
 fireEvent.change(screen.getByPlaceholderText('Nhập tên toà nhà'),{target:{value:'Tòa partial'}});fireEvent.click(screen.getByText('Địa chỉ thử'));fireEvent.change(screen.getByLabelText('Họ tên chủ sở hữu'),{target:{value:'Chủ đúng'}});
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));await screen.findByText(/Tòa nhà đã lưu với ID created-once/);
 fireEvent.click(screen.getByRole('button',{name:'Đóng để đối chiếu tòa đã lưu'}));view.rerender(<BuildingFormDialog open={false} onOpenChange={close}/>);view.rerender(<BuildingFormDialog open onOpenChange={close}/>);
 expect(screen.getByText(/Tòa nhà đã lưu với ID created-once/)).toBeTruthy();expect((screen.getByPlaceholderText('Nhập tên toà nhà') as HTMLInputElement).value).toBe('Tòa partial');
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));await waitFor(()=>expect(io.services).toHaveBeenCalledTimes(1));expect(io.create).toHaveBeenCalledTimes(1);
});
it('full remount resumes verified children and never creates the saved building again',async()=>{
 io.create.mockResolvedValue({id:'created-once'});io.services.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([]);io.save.mockResolvedValue(undefined);
 io.load.mockResolvedValue({full_name:'Chủ đúng',birth_year:null,id_number:'',id_issue_date:null,id_issue_place:'Cục Cảnh sát',permanent_address:''});
 const close=vi.fn();const first=render(<BuildingFormDialog open onOpenChange={close}/>);
 fireEvent.change(screen.getByPlaceholderText('Nhập tên toà nhà'),{target:{value:'Tòa reload'}});fireEvent.click(screen.getByText('Địa chỉ thử'));fireEvent.change(screen.getByLabelText('Họ tên chủ sở hữu'),{target:{value:'Chủ đúng'}});
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));await screen.findByText(/Tòa nhà đã lưu với ID created-once/);first.unmount();
 render(<BuildingFormDialog open onOpenChange={close}/>);
 fireEvent.change(screen.getByPlaceholderText('Nhập tên toà nhà'),{target:{value:'Tòa reload'}});fireEvent.click(screen.getByText('Địa chỉ thử'));fireEvent.change(screen.getByLabelText('Họ tên chủ sở hữu'),{target:{value:'Chủ đúng'}});
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));await waitFor(()=>expect(close).toHaveBeenCalledWith(false));expect(io.create).toHaveBeenCalledTimes(1);expect(io.save).toHaveBeenCalledTimes(1);expect(io.services).toHaveBeenCalledTimes(2);
});
const owned={full_name:'Chủ đúng',birth_year:null,id_number:'',id_issue_date:null,id_issue_place:'Cục Cảnh sát',permanent_address:''};
// Review đợt 9: lần lưu chủ sở hữu mất phản hồi (nhưng đã ghi) rồi hộp dựng lại; lõi tòa nhận lại theo bộ nhớ của tab. Người dùng
// chưa nhập chủ sở hữu ⇒ được nhắc nhập lại; nhập lại rồi Lưu ⇒ gửi ĐÚNG giá trị vừa nhập, không bao giờ gửi bản rỗng (xoá chủ cũ).
it('after a remount the owner is never overwritten with an empty snapshot; the re-entered owner is what gets saved',async()=>{
 io.create.mockResolvedValue({id:'created-once'});io.services.mockResolvedValue(undefined);io.load.mockResolvedValue(null);
 io.save.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(undefined);
 const close=vi.fn();const first=render(<BuildingFormDialog open onOpenChange={close}/>);
 fireEvent.change(screen.getByPlaceholderText('Nhập tên toà nhà'),{target:{value:'Tòa chủ rỗng'}});fireEvent.click(screen.getByText('Địa chỉ thử'));
 fireEvent.change(screen.getByLabelText('Họ tên chủ sở hữu'),{target:{value:'Chủ đúng'}});
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));await screen.findByText(/Tòa nhà đã lưu với ID created-once/);first.unmount();
 io.load.mockResolvedValue(owned);
 render(<BuildingFormDialog open onOpenChange={close}/>);
 fireEvent.change(screen.getByPlaceholderText('Nhập tên toà nhà'),{target:{value:'Tòa chủ rỗng'}});fireEvent.click(screen.getByText('Địa chỉ thử'));
 await waitFor(()=>expect((screen.getByRole('button',{name:'Lưu'}) as HTMLButtonElement).disabled).toBe(false));
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));await screen.findByText(/Tòa nhà đã lưu \(mã created-once\)/);
 expect(io.create).toHaveBeenCalledTimes(1);
 await waitFor(()=>expect((screen.getByRole('button',{name:'Lưu'}) as HTMLButtonElement).disabled).toBe(false));
 fireEvent.change(screen.getByLabelText('Họ tên chủ sở hữu'),{target:{value:'Chủ mới'}});
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));await waitFor(()=>expect(close).toHaveBeenCalledWith(false));
 expect(io.save).toHaveBeenLastCalledWith('created-once',expect.objectContaining({full_name:'Chủ mới'}));
 expect(io.save.mock.calls.some(call=>(call[1] as {full_name?:string}).full_name==='')).toBe(false);
});
// Review đợt 9: tòa nhớ theo tab đã bị xoá trước lần Lưu tiếp ⇒ không gắn chủ sở hữu / dịch vụ vào tòa đã xoá; tạo tòa mới.
it('a remembered building that no longer exists is not reused: a new building is created',async()=>{
 io.create.mockResolvedValue({id:'created-once'});io.services.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);io.load.mockResolvedValue(null);io.save.mockResolvedValue(undefined);
 const close=vi.fn();const first=render(<BuildingFormDialog open onOpenChange={close}/>);
 fireEvent.change(screen.getByPlaceholderText('Nhập tên toà nhà'),{target:{value:'Tòa đã xoá'}});fireEvent.click(screen.getByText('Địa chỉ thử'));
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));await screen.findByText(/Tòa nhà đã lưu với ID created-once/);first.unmount();
 io.buildingGone=true;
 render(<BuildingFormDialog open onOpenChange={close}/>);
 fireEvent.change(screen.getByPlaceholderText('Nhập tên toà nhà'),{target:{value:'Tòa đã xoá'}});fireEvent.click(screen.getByText('Địa chỉ thử'));
 await waitFor(()=>expect((screen.getByRole('button',{name:'Lưu'}) as HTMLButtonElement).disabled).toBe(false));
 fireEvent.click(screen.getByRole('button',{name:'Lưu'}));await waitFor(()=>expect(close).toHaveBeenCalledWith(false));
 expect(io.create).toHaveBeenCalledTimes(2);
});