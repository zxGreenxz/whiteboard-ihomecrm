import { ZaloActionUnknownError, zaloActionErrorMessage } from '@/lib/zaloActionFeedback';
import { notifyActionError } from '@/lib/actionFeedback';
// Hồ sơ CRM LIVE của hội thoại (khách hàng / lead / HĐ / phòng) — thay cho
// snapshot jsonb `profile`. 1 roundtrip qua RPC zalo_get_crm_summary; gắn/tháo
// thủ công qua zalo_link_conversation / zalo_unlink_conversation (DB chặn
// gắn chéo công ty).
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { QK } from '@/hooks/useZaloChat';

export interface ZaloCrmSummary {
  customer?: { id: string; full_name: string; phone: string; avatar_url?: string | null; customer_type?: string | null; status?: string | null };
  lead?: { id: string; customer_name?: string | null; phone: string; status?: string | null; source?: string | null; budget_min?: number | null; budget_max?: number | null; move_in_date?: string | null; next_follow_up_date?: string | null };
  contract?: { id: string; contract_number?: string | null; status?: string | null; start_date?: string | null; end_date?: string | null; rent_price?: number | null; payment_cycle?: string | null };
  room?: { id: string; code?: string | null; name?: string | null; floor?: number | null; building_name?: string | null };
}

export function useZaloCrmSummary(conversationId?: string, linked?: boolean) {
  return useQuery({
    queryKey: ['zalo', 'crm', conversationId],
    meta: {label:'hồ sơ khách hàng của hội thoại',errorDisplay:'inline'},
    enabled: !!conversationId && !!linked,
    staleTime: 60_000,
    retry: 1,
    queryFn: async (): Promise<ZaloCrmSummary | null> => {
      const { data, error } = await supabase.rpc('zalo_get_crm_summary', {
        p_conversation_id: conversationId!,
      });
      if (error) throw error;
      return (data as unknown as ZaloCrmSummary) || null;
    },
  });
}

export function useLinkConversation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { conversationId: string; customerId?: string; leadId?: string }) => {
      const { data, error } = await supabase.rpc('zalo_link_conversation', {
        p_conversation_id: v.conversationId,
        p_customer_id: v.customerId,
        p_lead_id: v.leadId,
      });
      if (error) throw error;
      if (!data || data.id !== v.conversationId || (v.customerId ? data.customer_id !== v.customerId : data.lead_id !== v.leadId))
        throw new ZaloActionUnknownError('gắn hồ sơ CRM', {label:'Mã hội thoại',id:v.conversationId});
      return data;
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: QK.conversations });
      qc.invalidateQueries({ queryKey: ['zalo', 'crm', v.conversationId] });
      toast.success('Đã gắn hồ sơ CRM vào hội thoại');
    },
    onError: (e: Error) => { toast.error(zaloActionErrorMessage(e, 'gắn hồ sơ khách hàng')); },
  });
}

export function useUnlinkConversation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { conversationId: string }) => {
      const { data, error } = await supabase.rpc('zalo_unlink_conversation', {
        p_conversation_id: v.conversationId,
      });
      if (error) throw error;
      if (!data || data.id !== v.conversationId || data.customer_id !== null || data.lead_id !== null)
        throw new ZaloActionUnknownError('tháo liên kết CRM', {label:'Mã hội thoại',id:v.conversationId});
      return data;
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: QK.conversations });
      qc.invalidateQueries({ queryKey: ['zalo', 'crm', v.conversationId] });
      toast.success('Đã tháo liên kết hồ sơ');
    },
    onError: (e: Error) => { toast.error(zaloActionErrorMessage(e, 'tháo liên kết hồ sơ khách hàng')); },
  });
}

export type CrmSearchKind = 'all' | 'customer' | 'lead';
export interface CustomerHit { kind: 'customer' | 'lead'; id: string; full_name: string; phone: string | null }

export function useSearchCustomers(term: string, orgId: string | null, kind: CrmSearchKind = 'all') {
  const q = term.trim().replace(/[%_*,()"\\]/g, '').trim();
  return useQuery({
    queryKey: ['zalo', 'customer-search', orgId, q, kind],
    meta: {label:'hồ sơ CRM theo tên hoặc số điện thoại',errorDisplay:'inline'},
    enabled: !!orgId && term.trim().length >= 2,
    staleTime: 30_000,
    retry: 1,
    queryFn: async (): Promise<CustomerHit[]> => {
      if (q.length < 2) return [];
      const [customers, leads] = await Promise.all([
        kind === 'lead' ? null : supabase.from('customers').select('id, full_name, phone')
          .eq('organization_id', orgId!).is('deleted_at', null)
          .or(`full_name.ilike.%${q}%,phone.ilike.%${q}%`)
          .order('updated_at', { ascending: false }).order('id').limit(20),
        kind === 'customer' ? null : supabase.from('leads').select('id, customer_name, phone')
          .eq('organization_id', orgId!).is('deleted_at', null)
          .or(`customer_name.ilike.%${q}%,phone.ilike.%${q}%`)
          .order('updated_at', { ascending: false }).order('id').limit(20),
      ]);
      if (customers?.error) throw customers.error;
      if (leads?.error) throw leads.error;
      if ((customers && !customers.data) || (leads && !leads.data)) throw new Error('Chưa tải đủ hồ sơ CRM.');
      return [
        ...(customers?.data ?? []).map(row => ({ ...row, kind: 'customer' as const })),
        ...(leads?.data ?? []).map(row => ({ id: row.id, full_name: row.customer_name, phone: row.phone, kind: 'lead' as const })),
      ];
    },
  });
}
