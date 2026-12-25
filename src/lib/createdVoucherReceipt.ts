import {supabase} from '@/integrations/supabase/client';
import {goiThaoTac} from '@/lib/thuChi/cuaMayChu';
import type {ThuChiNut} from '@/lib/thuChi/hopDong';
import type {PhieuVuaLap} from '@/lib/thuChi/lapPhieu';

export interface CreatedVoucherReceipt extends PhieuVuaLap {
  id: string;
  voucher_id: string;
  code: string;
  approval_status: string | null;
  posting_status: string | null;
}

/** Các ô đủ để báo đúng: đã chi bao nhiêu từ sổ nào, hay còn thiếu gì. */
const COT_PHIEU = 'id,code,type,approval_status,posting_status,posting_mode,total_amount,account_id,voucher_date,attachments,account:accounts!income_expenses_account_id_fkey(name,is_virtual)' as const;
const docPhieu = () => supabase.from('income_expenses').select(COT_PHIEU);
type DongPhieuDoc = NonNullable<Awaited<ReturnType<typeof docPhieu>>['data']>[number];

/** Cảnh báo của lần chi vừa xong (vượt mức…). Hỏi không được thì thôi: tiền đã vào sổ, không báo hỏng vì thiếu lời nhắc. */
async function hoiCanhBao(rows: readonly DongPhieuDoc[]): Promise<Record<string,ThuChiNut>> {
  const daChi = rows.filter(row => row.type==='EXPENSE' && row.posting_status==='POSTED').map(row => row.id);
  let nut: Record<string,ThuChiNut> = {};
  try {
    if (daChi.length) nut = await goiThaoTac(daChi);
  } catch (error) {
    console.error('Could not read voucher warnings:',error);
  }
  return nut;
}

const bienNhan = (id: string, code: string, row: DongPhieuDoc, nut: Record<string,ThuChiNut>): CreatedVoucherReceipt => ({
  id,voucher_id:id,code:row.code ?? code,type:row.type,approval_status:row.approval_status,posting_status:row.posting_status,posting_mode:row.posting_mode,
  total_amount:row.total_amount,account_id:row.account_id,account_name:row.account?.name ?? null,account_is_virtual:row.account?.is_virtual ?? null,
  voucher_date:row.voucher_date,attachment_count:Array.isArray(row.attachments)?row.attachments.length:null,warnings:nut[id]?.warnings ?? [],
});

/** Some older writers return only an ID. A failed read is not a failed write. */
export async function readCreatedVoucherReceipt(value: unknown): Promise<CreatedVoucherReceipt> {
  const receipt = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const id = receipt.voucher_id ?? receipt.id;
  if (typeof id !== 'string' || !id) throw new TypeError('Missing created voucher receipt');
  const result: CreatedVoucherReceipt = {id,voucher_id:id,code:typeof receipt.code==='string'?receipt.code:'',approval_status:null,posting_status:null};
  try {
    const {data,error} = await docPhieu().eq('id',id).maybeSingle();
    if (!error && data) return bienNhan(id,result.code,data,await hoiCanhBao([{...data,id}]));
  } catch (error) {
    console.error('Could not read created voucher state:',error);
  }
  return result;
}

/** Mỗi lượt đọc mang tối đa chừng này mã phiếu: danh sách dài làm URL vượt giới hạn. */
const MOI_LUOT = 100;
/** Các phiếu vừa lập trong một lượt (phiếu tổng). Đọc hỏng giữa chừng thì trả những phiếu đã đọc: phiếu đã lưu xong, nơi gọi thấy thiếu so với số phiếu đã lưu thì nhắc tải lại. */
export async function readCreatedVoucherReceipts(ids: readonly string[]): Promise<CreatedVoucherReceipt[]> {
  const receipts: CreatedVoucherReceipt[] = [];
  try {
    for (let start=0; start<ids.length; start+=MOI_LUOT) {
      const {data,error} = await docPhieu().in('id',ids.slice(start,start+MOI_LUOT));
      if (error) throw error;
      const nut = await hoiCanhBao(data);
      receipts.push(...data.map(row => bienNhan(row.id,'',row,nut)));
    }
  } catch (error) {
    console.error('Could not read created voucher states:',error);
  }
  return receipts;
}
