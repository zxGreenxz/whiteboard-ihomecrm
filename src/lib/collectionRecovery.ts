import { beforeWrite } from './beforeWrite';
import { findContractReceipt } from './contractCollectionRpc';
import {supabase} from '@/integrations/supabase/client';
import type {PendingCollection,CollectionScope} from './pendingCollection';
export async function collectionScopeForInvoice(userId:string,invoiceId:string):Promise<CollectionScope>{
  // Đọc trước khi gửi: mất mạng ở đây là chưa thu gì, hộp thu không khoá như lần thu chưa rõ kết quả.
  const data=await beforeWrite('thu tiền',async()=>{
    const {data:row,error}=await supabase.from('invoices').select('organization_id').eq('id',invoiceId).single();
    if(error)throw error;
    return row;
  });
  if(!data?.organization_id)throw new Error('Chưa xác định được tổ chức của hoá đơn. Tải lại hoá đơn trước khi thu tiền.');
  return {userId,invoiceId,organizationId:data.organization_id};
}
/** RLS read of the same actor/org/invoice/idempotency identity that the V5 writer commits. */
export async function lookupPendingCollection(pending:PendingCollection):Promise<unknown>{
  const {data,error}=await supabase.from('invoice_payment_collections').select('id,organization_id,invoice_id,actor_id,idempotency_key,status,applied_amount')
    .eq('organization_id',pending.organizationId).eq('invoice_id',pending.invoiceId).eq('actor_id',pending.userId).eq('idempotency_key',pending.idempotencyKey).maybeSingle();
  if(error)throw error;
  // Cả nhóm và phần đầu dùng chung khoá. Nếu bấm tờ cũ nhất, phép tra bên trên
  // cũng thấy phần đầu. Tra nhóm trước khi kết luận chỉ có một tờ.
  if (data?.status === 'REVERSED') return data;
  const group = await findContractReceipt(pending.invoiceId, pending.idempotencyKey);
  return group ?? (data ? { ...data, singleInvoice: true } : null);
}
