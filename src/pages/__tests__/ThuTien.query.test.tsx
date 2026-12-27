// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
type QueryFixture = { isFetching?: boolean; data: unknown; status: string; fetchStatus: string; isLoading: boolean; isError: boolean; error: unknown; refetch: ReturnType<typeof vi.fn> };
const h=vi.hoisted(()=>({transfer: '', error:vi.fn(), info:vi.fn(), afterSave:vi.fn(), success:vi.fn(), collect:vi.fn(), invoices:{} as QueryFixture,buildings:{} as QueryFixture,collectors:{} as QueryFixture}));
vi.mock('react-router-dom',()=>({useLocation:()=>({state:{transfer:h.transfer}}),useNavigate:()=>vi.fn(),useSearchParams:()=>[new URLSearchParams(),vi.fn()]}));
vi.mock('@/hooks/useThuTienBuildings',()=>({useThuTienBuildings:()=>h.buildings}));
vi.mock('@/hooks/useCollectionReport',()=>({useInvoiceItemsLite:()=>({data:[]}),useThuTienInvoices:()=>h.invoices}));
vi.mock('@/hooks/useInvoiceCollectors',()=>({useInvoiceCollectors:()=>h.collectors}));
vi.mock('@/hooks/useMyPermissions',()=>({useMyPermissions:()=>({data:{}})}));
const quyen = vi.hoisted(() => vi.fn((_module: string, _action: string) => true));
vi.mock('@/lib/permissionPages',()=>({canUse:(_perms:unknown, module:string, action:string)=>quyen(module,action)}));
vi.mock('@/hooks/useCashHandovers',()=>({useCashHandoverList:()=>({actionCount:0})}));
vi.mock('@/hooks/usePersistedState',async()=>{const {useState}=await import('react');return {usePersistedState:(_key:string,value:unknown)=>useState(value)};});
vi.mock('@/components/thu-tien/BuildingPills',()=>({BuildingPills:({onChange}:{onChange:(id:string)=>void})=><button onClick={()=>onChange('second')}>Nhà khác</button>}));
vi.mock('@/components/thu-tien/CollectSummaryBar',()=>({CollectSummaryBar:()=> <div>Tổng tiền theo dữ liệu</div>}));
vi.mock('@/components/thu-tien/TimeFilter',()=>({TimeFilter:({onChange}:{onChange:(value:string)=>void})=><button onClick={()=>onChange('date')}>Chọn ngày</button>}));
vi.mock('@/components/thu-tien/DatePanel',()=>({DatePanel:()=>null}));
vi.mock('@/components/thu-tien/StatusFilter',()=>({StatusFilter:()=>null}));
vi.mock('@/components/thu-tien/RoomCellGrid',()=>({RoomCellGrid:({list,emptyMessage,emptyIcon,onOpen}:{list:unknown[];onOpen:(i:unknown)=>void;emptyMessage:string;emptyIcon:string})=> <><div>Danh sách thu tiền</div>{list.length>1&&<button onClick={()=>onOpen(list[1])}>Phòng khác</button>}{list.length===0&&<p>{emptyIcon} {emptyMessage}</p>}</>}));

vi.mock('sonner',()=>({toast:{error:h.error,info:h.info,success:h.success}}));
vi.mock('@/lib/bank-reconcile/context',()=>({useReconcile:()=>({org:'o',actor:'u',afterSave:h.afterSave})}));
vi.mock('@/components/bank-reconcile/IncomingDraft',async()=>{
  const {useEffect}=await import('react');
  return {default:function DraftFixture({open}:{open:(month:string,building:string,draft:unknown)=>void}){
    useEffect(()=>{
      clearCollection(h.transfer);
      open('2026-12','b',{invoiceId:'i',org:'o',actor:'u',amount:100,paid:0,method:'TK'});
    },[open]);
    return null;
  }};
});
vi.mock('@/hooks/useQuickCollect',()=>({useQuickCollect:()=>({collect:h.collect,receiving:{loading:false,error:null,books:{TM:[],TK:[],TT:[]}},
  receivingBlockFor:()=>null,changeAccountNameFor:()=>'',isCollecting:false})}));
vi.mock('@/hooks/useDeletePayment',()=>({useDeletePayment:()=>({isPending:false})}));
vi.mock('@/components/thu-chi/useHopPhieu',()=>({useHopPhieu:()=>({hop:null})}));
vi.mock('@/hooks/useCollectionTenders',()=>({fetchRecentInvoiceCollections:async()=>[]}));
vi.mock('@/hooks/useUpdateInvoiceNote',()=>({useUpdateInvoiceNote:()=>({})}));
vi.mock('@/hooks/useInvoices',()=>({useInvoice:()=>({})}));
vi.mock('@/lib/receiptUpload',()=>({}));
vi.mock('@/lib/paymentRecordRpc',()=>({deriveInvoiceDepositDue:()=>0}));
vi.mock('@/components/thu-tien/InvoiceDetailCard',()=>({InvoiceDetailCard:({invoice}:{invoice:{id:string}})=><div>Hoá đơn {invoice.id}</div>}));
vi.mock('@/components/thu-tien/CollectKeypad',()=>({CollectKeypad:()=>null}));
vi.mock('@/components/thu-tien/CollectPayForm',async()=>{
  const {useEffect}=await import('react');
  return {CollectPayForm:({initial,onChange}:{initial?:unknown,onChange:(value:unknown)=>void})=>{
    useEffect(()=>{
      const id=setTimeout(()=>onChange({total:100,canSubmit:true,payload:{
        lines:[{method:'TK',amount:100,accountId:'a'}],paymentDate:'2026-12-25',changeAmount:0,keepAsCredit:false
      }}),0);
      return ()=>clearTimeout(id);
    },[onChange]);
    return <div>{initial?'Có điền sẵn':'Chưa điền'}</div>;
  }};
});
import {clearCollection,prepareCollection} from '@/lib/bank-reconcile/transfer';
vi.mock('@/components/thu-tien/CollectionReport',()=>({CollectionReport:()=>null}));
vi.mock('@/components/thu-tien/HandoverSheet',()=>({HandoverSheet:()=>null}));
vi.mock('@/components/cashbooks/ChuyenTienDialog',()=>({
  default:({open,onOpenChange}:{open:boolean;onOpenChange:(value:boolean)=>void})=>open
    ? <button onClick={()=>onOpenChange(false)}>Đóng hộp chuyển nội bộ</button> : null,
}));
vi.mock('@/components/thu-tien/ManagePanel',()=>({ManagePanel:()=>null}));
vi.mock('@/components/thu-tien/room-lifecycle/RoomLifecycleSheet',()=>({RoomLifecycleSheet:()=>null}));
vi.mock('@/components/invoices/InvoiceRoundingReportButton',()=>({default:()=>null}));
import ThuTien from '../ThuTien';
const ready=(data:unknown)=>({data,isError:false,isLoading:false,status:'success',fetchStatus:'idle',error:null,refetch:vi.fn()});
beforeEach(()=>{vi.clearAllMocks();h.transfer="";h.invoices=ready([]);h.buildings=ready([]);h.collectors=ready({});});
afterEach(()=>{ cleanup(); quyen.mockReturnValue(true); });
it('chuyển nội bộ mở và đóng riêng, cạnh nút bàn giao tiền mặt', async () => {
  render(<ThuTien/>);
  expect(screen.getByTitle('Bàn giao tiền mặt')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Chuyển tiền nội bộ'}));
  fireEvent.click(await screen.findByText('Đóng hộp chuyển nội bộ'));
  expect(screen.queryByText('Đóng hộp chuyển nội bộ')).toBeNull();
  expect(h.collect).not.toHaveBeenCalled();
});
it.each([
  ['view', false],
  ['create', true],
] as const)('thiếu quyền %s của Thu chi, hiện nút chuyển tiền nội bộ là %s', (thieu, hien) => {
  quyen.mockImplementation((module,action)=>module!=='income_expenses'||action!==thieu);
  render(<ThuTien/>);
  expect(screen.getByTitle('Bàn giao tiền mặt')).toBeTruthy();
  expect(!!screen.queryByRole('button',{name:'Chuyển tiền nội bộ'})).toBe(hien);
});
it.each(['invoices','buildings','collectors'] as const)('blocks incomplete totals when %s cannot load',async key=>{
 h.invoices=ready([{id:'invoice',building_id:'b',status:'APPROVED',payments:[],total_amount:100,paid_amount:0,remaining_amount:100}]);
 h[key]={...ready(undefined),isError:true,status:'error',error:new Error('Failed to fetch')};
 render(<ThuTien/>);
 expect(screen.queryByText('Tổng tiền theo dữ liệu')).toBeNull();
 expect(screen.queryByText('Danh sách thu tiền')).toBeNull();
 fireEvent.click(screen.getAllByRole('button',{name:'Tải lại'})[0]);
 await waitFor(()=>expect(h[key].refetch).toHaveBeenCalled());
});
it('renders a genuinely empty month without requiring the disabled collectors query',()=>{h.collectors={...ready(undefined),status:'pending'};render(<ThuTien/>);expect(screen.getByText('Danh sách thu tiền')).toBeTruthy();expect(screen.queryByRole('alert')).toBeNull();});

it('không báo đã thu đủ theo ngày khi hóa đơn kỳ trước chỉ được tất toán qua nợ chuyển kỳ', () => {
  h.buildings = ready([{id:'b',name:'Tòa mẫu'}]);
  h.invoices = ready([{
    id:'nguon',building_id:'b',room:{ name: '101' },status:'PAID',
    total_amount:500_000,paid_amount:500_000,remaining_amount:0,payments:[],
  }]);
  render(<ThuTien/>);
  expect(screen.queryByText(/nợ chuyển kỳ/i)).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Chọn ngày'}));
  expect(screen.queryByText(/thu xong toàn bộ/i)).toBeNull();
  expect(screen.getByText(/Không có hóa đơn khớp/)).toBeTruthy();
  expect(screen.getByText(/nợ chuyển kỳ/i)).toBeTruthy();
});

const current = {id:'i',organization_id:'o',building_id:'b',status:'APPROVED',payments:[],total_amount:100,paid_amount:0,remaining_amount:100};
function handoff(rows:unknown[], fetching = false) {
  h.buildings=ready([{id:'b',name:'Tòa mẫu'}]);
  h.invoices={...ready(rows),isFetching:fetching};
  if (fetching) h.buildings=ready([{id:'b',name:'Tòa mẫu'},{id:'second',name:'Tòa phụ'}]);
  h.transfer=prepareCollection({org:'o',actor:'u',permissions:1},'a','t','2026-12-25',{
    invoiceId:'i',buildingId:'b',roomId:'r',roomName:'Mẫu',contractId:'c',canOpen:true,count:1,reason:'crm:confirmed_payer',customerName:null
  })!;
  return render(<ThuTien/>);
}
it.each([false,true])('giữ ngăn thật sau khi mở từ đối soát và tải lại, chưa rõ kết quả %s',async unknown=>{
  h.collect.mockResolvedValue(unknown?{ok:[],failures:[{outcomeUnknown:true,message:'Chưa xác nhận được kết quả thu tiền.'}]}:{ok:['i'],failures:[]});
  const app=handoff([current]);
  await screen.findByText('Có điền sẵn');
  await waitFor(()=>expect((screen.getByRole('button',{name:/^Thu /}) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button',{name:/^Thu /}));
  await waitFor(()=>expect(h.collect).toHaveBeenCalledOnce());
  h.invoices=ready([{...current,paid_amount:100,status:'PAID',remaining_amount:0,payments:[
    {id:'p',collection_id:'c',amount:100,payment_date:'2026-12-25',reversed_at:null}]}]);
  app.rerender(<ThuTien/>);
  expect(await screen.findByText('Đã thu đủ')).toBeTruthy();
  expect(screen.getByRole('button',{name:'Huỷ lần thu gần nhất'})).toBeTruthy();
  if(unknown) expect(screen.getByText(/Chưa xác nhận được kết quả thu tiền/)).toBeTruthy();
});
it('nợ thay đổi thì vẫn mở ngăn, không tự sửa tiền',async()=>{
  handoff([{...current,paid_amount:5,remaining_amount:95}]);
  await screen.findByText('Chưa điền');
  expect(h.info).toHaveBeenCalledWith(expect.stringContaining('Số còn nợ vừa thay đổi'));
});
it('báo thiếu hóa đơn và đóng',async()=>{
  handoff([]);
  await waitFor(()=>expect(h.error).toHaveBeenCalledWith(expect.stringContaining('Không tìm thấy hóa đơn')));
  expect(screen.queryByText('Có điền sẵn')).toBeNull();
});

it('lỗi afterSave sau ghi không trở thành lỗi thu', async () => {
  h.afterSave.mockImplementationOnce(() => { throw new Error('fixture'); });
  h.collect.mockResolvedValue({ok:['i'],failures:[],transfers:[]});
  handoff([current]);
  await screen.findByText('Có điền sẵn');
  const submit = screen.getByRole('button',{name:/^Thu /}) as HTMLButtonElement;
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
  await waitFor(() => expect(h.afterSave).toHaveBeenCalledOnce());
  expect(h.success).toHaveBeenCalledOnce();
  expect(h.collect).toHaveBeenCalledOnce();
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each(['phòng','kỳ','nhà'])('bỏ bàn giao khi tự đổi %s trong lúc tải danh sách', async action => {
  const rows = [current,{...current,id:'j'}];
  const app=handoff(rows,true);
  await waitFor(()=>expect((app.container.querySelector('input[type=month]') as HTMLInputElement).value).toBe('2026-12'));
  await waitFor(()=>expect(screen.getByText('Phòng khác')).toBeTruthy());
  if (action==='kỳ') fireEvent.change(app.container.querySelector('input[type=month]')!, {target:{value:'2026-11'}});
  else fireEvent.click(screen.getByText(action==='phòng'?'Phòng khác':'Nhà khác'));
  h.invoices=ready(rows);
  app.rerender(<ThuTien/>);
  expect(screen.queryByText('Có điền sẵn')).toBeNull();
  expect(h.error).not.toHaveBeenCalled();
  if(action==='phòng') expect(screen.getByText('Chưa điền')).toBeTruthy();
});

it('mở từ một món nợ trên Bảng chính thì hiện luôn hoá đơn đó; sang trang khác rồi quay lại thì không', () => {
  sessionStorage.setItem('flt:thu-tien:invoice', '"i"');
  h.buildings = ready([{id:'b',name:'Tòa mẫu'}]);
  h.invoices = ready([{ ...current, id: 'j' }, current]);
  const first = render(<ThuTien/>);
  expect(screen.getByText('Hoá đơn i')).toBeTruthy();
  first.unmount();
  render(<ThuTien/>);
  expect(screen.queryByText(/^Hoá đơn /)).toBeNull();
});
