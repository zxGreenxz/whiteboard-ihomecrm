// @vitest-environment jsdom
import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen,fireEvent,waitFor} from '@testing-library/react';
const receiptUpload = vi.hoisted(() => vi.fn());
vi.mock('@/lib/receiptUpload', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/receiptUpload')>(), uploadReceiptToStorage: receiptUpload,
}));
const h=vi.hoisted(()=>({record:vi.fn(),recent:vi.fn(),close:vi.fn(),accounts:[{id:'book',name:'Sổ thu',is_virtual:false,organization_id:'org'},{id:'change',name:'Sổ Thối',is_virtual:true,organization_id:'org'}],books:{collectorUserId:'u1',personalCashBook:{id:'book',name:'Sổ thu'},TK:[],TT:[]}}));
vi.mock('@/hooks/useInvoicePayments',()=>({useRecordPaymentRPC:()=>({mutateAsync:h.record,isPending:false})}));
vi.mock('@/hooks/useAccounts',()=>({useAccounts:()=>({data:h.accounts})}));
vi.mock('@/hooks/useAuth',()=>({useAuth:()=>({data:{id:'u1'}})}));
vi.mock('@/hooks/useReceivingCashbooks',async original=>({...await original<typeof import('@/hooks/useReceivingCashbooks')>(),useReceivingCashbooks:()=>({data:h.books,isError:false})}));
vi.mock('@/hooks/useCollectionTenders',()=>({fetchRecentInvoiceCollections:h.recent}));
vi.mock('@/hooks/useClipboardImagePaste',()=>({useClipboardImagePaste:()=>({})}));
import RecordPaymentDialog from '../RecordPaymentDialog';
import {NotSentError} from '@/lib/beforeWrite';
import {PriorCollectionSettledError} from '@/lib/pendingCollection';
const invoice={id:'invoice',organization_id:'org',building_id:'b1',invoice_number:'HD01',total_amount:100000,paid_amount:0,invoice_items:[],payments:[],contract_id:'contract'};
beforeEach(()=>{vi.stubGlobal('ResizeObserver',class {observe(){} unobserve(){} disconnect(){}});vi.clearAllMocks();h.record.mockReset();h.recent.mockResolvedValue([]);HTMLElement.prototype.scrollIntoView=vi.fn();});
afterEach(cleanup);
const show=()=>render(<RecordPaymentDialog open onOpenChange={h.close} invoice={invoice as never}/>);
it('kéo ảnh vào ô chứng từ rồi gỡ ảnh không gửi lệnh thanh toán', async () => {
  URL.createObjectURL = vi.fn(() => 'blob:receipt');
  URL.revokeObjectURL = vi.fn();
  show();
  const zone = screen.getByRole('button', { name: 'Chọn ảnh chứng từ thanh toán' });
  const file = new File(['image'], 'keo-tha.jpg', { type: 'image/jpeg' });
  expect(fireEvent.dragOver(zone)).toBe(false);
  expect(fireEvent.drop(zone, { dataTransfer: { files: [file] } })).toBe(false);
  expect(await screen.findByText(file.name)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Gỡ ảnh chứng từ' }));
  expect(screen.queryByText(file.name)).toBeNull();
  expect(h.record).not.toHaveBeenCalled();
});
it('dư lớn có thể sửa, đổi số phải hỏi lại, gửi lại đúng lần lỗi không hỏi hay đổi khoá', async () => {
  h.record.mockRejectedValueOnce({ code: 'P0001', message: 'Từ chối thu' });
  h.recent.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  show();
  const amount = screen.getByLabelText('Tiền khách đưa *');
  const submit = screen.getByRole('button', { name: 'Ghi nhận thanh toán' });
  fireEvent.change(amount, { target: { value: '2000000000' } });
  fireEvent.click(submit);
  fireEvent.click(await screen.findByRole('button', { name: 'Sửa lại' }));
  expect(h.recent).not.toHaveBeenCalled();
  expect(h.record).not.toHaveBeenCalled();
  fireEvent.click(submit);
  fireEvent.click(await screen.findByRole('button', { name: 'Đúng, khách đưa 2 tỷ' }));
  expect(await screen.findByText(/Chưa kiểm tra được các khoản thu gần đây/)).toBeTruthy();
  fireEvent.change(amount, { target: { value: '5000000' } });
  fireEvent.click(submit);
  fireEvent.click(await screen.findByRole('button', { name: 'Đúng, khách đưa 5 triệu' }));
  await waitFor(() => expect(h.record).toHaveBeenCalledOnce());
  fireEvent.click(submit);
  await waitFor(() => expect(h.record).toHaveBeenCalledTimes(2));
  expect(h.record.mock.calls[1][0]).toEqual(h.record.mock.calls[0][0]);
  expect(h.recent).toHaveBeenCalledTimes(2);
});
it('giữ ảnh khi tải lỗi, chỉ ghi tiền một lần sau khi tải lại thành công', async () => {
  URL.createObjectURL = vi.fn(() => 'blob:receipt');
  const file = new File(['image'], 'bien-lai.jpg', { type: 'image/jpeg' });
  receiptUpload.mockRejectedValueOnce(new Error('Upload failed')).mockResolvedValueOnce('https://storage.test/receipt.webp');
  show();
  const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
  fireEvent.change(input, { target: { files: [file] } });
  const submit = screen.getByRole('button', { name: 'Ghi nhận thanh toán' });
  fireEvent.click(submit);
  expect(await screen.findByText(/Chưa gửi lệnh thu tiền/)).toBeTruthy();
  expect(h.record).not.toHaveBeenCalled();
  expect(screen.getByText(file.name)).toBeTruthy();
  fireEvent.click(submit);
  await waitFor(() => expect(h.record).toHaveBeenCalledOnce());
  expect(h.record.mock.lastCall?.[0].receipt_image_url).toBe('https://storage.test/receipt.webp');
});
it('D06 tiền không hợp lệ focus đúng ô và aria-invalid, không gửi',async()=>{
 show();const amount=screen.getByLabelText('Tiền khách đưa *');
 fireEvent.change(amount,{target:{value:'0'}});fireEvent.click(screen.getByRole('button',{name:'Ghi nhận thanh toán'}));
 await waitFor(()=>expect(document.activeElement).toBe(amount));expect(amount.getAttribute('aria-invalid')).toBe('true');expect(h.record).not.toHaveBeenCalled();
});
it('D08 đọc recent lỗi không cho bỏ qua',async()=>{
 h.recent.mockRejectedValueOnce(new TypeError('Failed to fetch'));show();
 fireEvent.click(screen.getByRole('button',{name:'Ghi nhận thanh toán'}));
 expect(await screen.findByText(/Chưa kiểm tra được các khoản thu gần đây/)).toBeTruthy();
 expect(screen.queryByRole('button',{name:'Vẫn thu tiếp'})).toBeNull();expect(h.record).not.toHaveBeenCalled();expect(h.close).not.toHaveBeenCalled();
});
it('D05 timeout sau gửi giữ form và khóa gửi tiếp',async()=>{
 h.record.mockRejectedValueOnce(new TypeError('Failed to fetch'));show();
 fireEvent.click(screen.getByRole('button',{name:'Ghi nhận thanh toán'}));
 expect(await screen.findByText(/Chưa xác nhận được kết quả thu tiền/)).toBeTruthy();
 expect((screen.getByRole('button',{name:'Ghi nhận thanh toán'}) as HTMLButtonElement).disabled).toBe(true);
 expect(h.record).toHaveBeenCalledOnce();expect(h.close).not.toHaveBeenCalled();
});
it('mất mạng trước khi gửi: nói chưa gửi, sửa số tiền rồi bấm lại được mà không phải tải lại hoá đơn',async()=>{
 h.record.mockRejectedValueOnce(new NotSentError('thu tiền',{message:'TypeError: Load failed',code:''}));show();
 const submit=screen.getByRole('button',{name:'Ghi nhận thanh toán'}) as HTMLButtonElement;
 fireEvent.click(submit);
 expect(await screen.findByText(/^Chưa gửi lệnh thu tiền: mất kết nối/)).toBeTruthy();
 expect(submit.disabled).toBe(false);
 fireEvent.change(screen.getByLabelText('Tiền khách đưa *'),{target:{value:'50000'}});fireEvent.click(submit);
 await waitFor(()=>expect(h.record).toHaveBeenCalledTimes(2));
 expect(h.record.mock.calls[1][0].tenders[0].gross_amount).toBe(50000);
});
it('đã chọn «Vẫn thu tiếp» mà mất mạng trước khi gửi: bấm lại dò và hỏi lại, vì người khác có thể vừa thu',async()=>{
 h.recent.mockResolvedValue([{id:'c1',invoice_id:'invoice',status:'ACTIVE',actor_id:'x',gross_amount:100000,created_at:new Date(Date.now()-60_000).toISOString(),collector_name:'Hiển'}]);
 h.record.mockRejectedValueOnce(new NotSentError('thu tiền',{message:'TypeError: Load failed',code:''}));show();
 const submit=screen.getByRole('button',{name:'Ghi nhận thanh toán'});
 fireEvent.click(submit);
 fireEvent.click(await screen.findByRole('button',{name:'Vẫn thu tiếp'}));
 expect(await screen.findByText(/^Chưa gửi lệnh thu tiền: mất kết nối/)).toBeTruthy();
 fireEvent.click(submit);
 expect(await screen.findByRole('button',{name:'Vẫn thu tiếp'})).toBeTruthy();
 expect(h.record).toHaveBeenCalledOnce();expect(h.recent).toHaveBeenCalledTimes(2);
});
// Codex soát lượt 3 (29/12/2026): lời đồng ý chỉ cho đúng lượt gửi đó, mọi kiểu chưa gửi được đều phải dò lại.
it('đã chọn «Vẫn thu tiếp» mà tải ảnh hỏng: lần sau dò lại và hỏi lại; ảnh tải xong rồi thì không tải lần nữa',async()=>{
 URL.createObjectURL=vi.fn(()=>'blob:receipt');
 const saved='https://storage.test/receipt.webp';
 receiptUpload.mockRejectedValueOnce(new Error('Upload failed')).mockResolvedValueOnce(saved);
 h.recent.mockResolvedValue([{id:'c1',invoice_id:'invoice',status:'ACTIVE',actor_id:'x',gross_amount:100000,created_at:new Date(Date.now()-60_000).toISOString(),collector_name:'Hiển'}]);
 h.record.mockRejectedValueOnce(new NotSentError('thu tiền',{message:'TypeError: Load failed',code:''}));show();
 fireEvent.change(document.querySelector<HTMLInputElement>('input[type=file]')!,{target:{files:[new File(['image'],'bien-lai.jpg',{type:'image/jpeg'})]}});
 const submit=screen.getByRole('button',{name:'Ghi nhận thanh toán'});
 const agree=async()=>{fireEvent.click(submit);fireEvent.click(await screen.findByRole('button',{name:'Vẫn thu tiếp'}));};
 await agree();expect(await screen.findByText(/^Chưa gửi lệnh thu tiền\. Kiểm tra kết nối/)).toBeTruthy();
 expect(h.record).not.toHaveBeenCalled();
 await agree();expect(await screen.findByText(/^Chưa gửi lệnh thu tiền: mất kết nối/)).toBeTruthy();
 await agree();await waitFor(()=>expect(h.record).toHaveBeenCalledTimes(2));
 expect(h.recent).toHaveBeenCalledTimes(3);expect(receiptUpload).toHaveBeenCalledTimes(2);
 expect(h.record.mock.calls.map(([request])=>request.receipt_image_url)).toEqual([saved,saved]);
});
// Đợt 2 (24/11/2026): đối chiếu kết luận lần thu trước đã ghi thì hộp khoá như khi chưa rõ kết quả; đã bị hoàn tác
// thì không khoá để người dùng thu lại.
it('lần thu trước còn hiệu lực: báo đã ghi kèm mã và khoá gửi tiếp',async()=>{
 h.record.mockRejectedValueOnce(new PriorCollectionSettledError('Lần thu trước của hoá đơn này đã được ghi (mã col-1). Không thu thêm.','col-1',false));show();
 fireEvent.click(screen.getByRole('button',{name:'Ghi nhận thanh toán'}));
 expect(await screen.findByText(/đã được ghi \(mã col-1\)/)).toBeTruthy();
 expect((screen.getByRole('button',{name:'Ghi nhận thanh toán'}) as HTMLButtonElement).disabled).toBe(true);
});
it('lần thu trước đã bị hoàn tác: báo rõ, không khoá gửi tiếp',async()=>{
 h.record.mockRejectedValueOnce(new PriorCollectionSettledError('Lần thu trước của hoá đơn này đã được ghi rồi bị hoàn tác (mã col-1).','col-1',true));show();
 fireEvent.click(screen.getByRole('button',{name:'Ghi nhận thanh toán'}));
 expect(await screen.findByText(/bị hoàn tác \(mã col-1\)/)).toBeTruthy();
 expect((screen.getByRole('button',{name:'Ghi nhận thanh toán'}) as HTMLButtonElement).disabled).toBe(false);
});
