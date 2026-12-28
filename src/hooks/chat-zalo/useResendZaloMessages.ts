// Gửi lại tin bị lỗi. Dựng lại từ đúng việc đã xếp hàng lần trước nên giữ đủ người được nhắc, tin được trả lời, ảnh đã tải lên
// kho. Lần trước chưa rõ kết quả thì không tự gửi: trả «unsure» để người dùng xem lại cuộc chat trong Zalo rồi mới quyết.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import type { Json } from '@/integrations/supabase/types';
import { actionErrorMessage } from '@/lib/actionFeedback';
import { hasUnconfirmedResponse } from '@/lib/operationOutcome';
import { ZaloActionFailureError } from '@/lib/zaloActionFeedback';
import { QK } from '@/hooks/useZaloChat';
import type { ZaloMessage } from '@/components/chat-zalo/types';
import { useForwardZaloMedia } from './useForwardZaloMedia';

type Bag = { [key: string]: Json | undefined };
/** Một việc gửi đã hỏng: `ids` là các tin của nó, đúng thứ tự tệp trong `payload.attachments`. */
interface FailedJob { ids: string[]; payload: Bag; unsure: boolean }
export interface ResendInput { conversationId: string; messages: ZaloMessage[]; /** Người dùng đã xem lại và vẫn muốn gửi. */ sure?: boolean }
export type ResendResult = 'sent' | 'unsure';

const MINUTE = 60_000;
const bag = (value: Json | undefined | null): Bag => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const list = (value: Json | undefined): Json[] => Array.isArray(value) ? value : [];
const texts = (value: Json | undefined): string[] => list(value).filter((item): item is string => typeof item === 'string');
const text = (value: Json | undefined): string => typeof value === 'string' ? value : '';

async function readFailedJobs(conversationId: string, messages: ZaloMessage[]): Promise<FailedJob[]> {
  const times = messages.map(message => Date.parse(message.createdAt ?? '')).filter(Number.isFinite);
  if (!times.length) return [];
  // Tin và việc gửi của nó ghi cùng một lượt nên trùng giờ; dò theo giờ để tìm được việc từ tin thứ hai trở đi của một chùm ảnh.
  const { data, error } = await supabase.from('zalo_send_queue').select('message_id, payload, result, last_error')
    .eq('conversation_id', conversationId).eq('status', 'failed').not('message_id', 'is', null)
    .gte('created_at', new Date(Math.min(...times) - MINUTE).toISOString())
    .lte('created_at', new Date(Math.max(...times) + MINUTE).toISOString())
    .order('created_at', { ascending: true }).limit(100);
  if (error) throw error;
  return data.map(row => {
    const payload = bag(row.payload);
    const ids = texts(payload.message_ids);
    return {
      ids: ids.length ? ids : row.message_id ? [row.message_id] : [], payload,
      unsure: bag(row.result).outcome === 'unknown' || !!row.last_error?.startsWith('UNKNOWN_EFFECT'),
    };
  });
}

/** Tin này nằm trong việc nào thì gửi lại đúng phần đó. Trả về các tin cũ cần ẩn đi. */
async function sendAgain(conversationId: string, job: FailedJob, failed: Set<string>, forward: ReturnType<typeof useForwardZaloMedia>['mutateAsync']): Promise<string[]> {
  const { payload, ids } = job;
  const lost = ids.filter(id => failed.has(id));
  const first = lost[0];
  if (!first) return [];
  // Mã gắn với tin cũ: mạng chập chờn mà bấm lại thì máy chủ trả đúng tin đã xếp hàng, khách không nhận hai lần.
  const once = `resend:${first}`;
  const sendText = async (body: string, extra: Bag = {}) => {
    const target = text(extra.target_msg_id);
    const quoted = target ? await supabase.from('zalo_messages').select('id').eq('conversation_id', conversationId).eq('zalo_msg_id', target).limit(1).maybeSingle() : null;
    if (quoted?.error) throw quoted.error;
    const { error } = await supabase.rpc('zalo_send_message', {
      p_conversation_id: conversationId, p_type: 'text', p_body: body, p_cli_msg_id: once,
      p_reply_to: extra.reply_to ?? undefined, p_mentions: extra.mentions ?? undefined, p_reply_to_message_id: quoted?.data?.id,
    });
    if (error) throw error;
  };

  if (payload.kind === 'forward_media') {
    const sources = texts(payload.source_message_ids).filter((_, index) => failed.has(ids[index] ?? ''));
    const caption = text(payload.caption_message_id);
    if (!sources.length) { await sendText(text(payload.caption)); return lost; }
    const { recipients: [receipt] } = await forward({ sourceMessageIds: sources, conversationIds: [conversationId], requestId: first });
    if (receipt?.status !== 'queued') throw new ZaloActionFailureError(receipt?.error ?? 'Zalo chưa nhận gửi lại tin này.');
    // Máy chủ tự gửi kèm chú thích mới, nên tin chú thích cũ cũng phải ẩn.
    return caption ? [...new Set([...lost, caption])] : lost;
  }
  if (payload.type === 'text') { await sendText(text(payload.body), payload); return lost; }
  const { error } = await supabase.rpc('zalo_send_media', {
    p_conversation_id: conversationId, p_kind: text(payload.type), p_cli_msg_id: once,
    p_media: list(payload.attachments).filter((_, index) => failed.has(ids[index] ?? '')),
    // Chú thích đi cùng ảnh đầu tiên: ảnh đó đã tới nơi thì khỏi gửi lại chú thích.
    p_caption: failed.has(ids[0] ?? '') ? text(payload.body) || undefined : undefined,
    p_sticker: payload.sticker ?? undefined,
  });
  if (error) throw error;
  return lost;
}

function canSendAgain({ payload, ids }: FailedJob): boolean {
  if (payload.kind === 'forward_media') return texts(payload.source_message_ids).length > 0;
  if (payload.type === 'text') return !!text(payload.body).trim();
  if (payload.type === 'sticker') return !!bag(payload.sticker).id;
  return ['image', 'file', 'voice'].includes(text(payload.type)) && list(payload.attachments).length === ids.length;
}

export function useResendZaloMessages() {
  const qc = useQueryClient();
  const forward = useForwardZaloMedia().mutateAsync;
  return useMutation({
    mutationFn: async ({ conversationId, messages, sure }: ResendInput): Promise<ResendResult> => {
      const failed = new Set(messages.flatMap(message => message.tick === 'failed' && message.id ? [message.id] : []));
      const jobs = (await readFailedJobs(conversationId, messages)).filter(job => job.ids.some(id => failed.has(id)));
      if (jobs.some(job => job.payload.tu_dong === true)) throw new ZaloActionFailureError('Tin này do Tự động hoá gửi nên không gửi lại từ đây được.');
      const known = new Set(jobs.flatMap(job => job.ids));
      if (!failed.size || ![...failed].every(id => known.has(id)) || !jobs.every(canSendAgain)) {
        throw new ZaloActionFailureError('Tin này không gửi lại được nữa. Bạn soạn tin mới giúp.');
      }
      if (!sure && jobs.some(job => job.unsure)) return 'unsure';
      for (const job of jobs) {
        for (const id of await sendAgain(conversationId, job, failed, forward)) {
          const { error } = await supabase.rpc('zalo_delete_message_for_me', { p_message_id: id });
          // Tin mới đã xếp hàng rồi. Tin cũ còn hiện thì bấm Gửi lại lần nữa cũng chỉ ẩn nó đi, không gửi thêm.
          if (error) console.error('zalo_resend_hide', error);
        }
      }
      return 'sent';
    },
    onSuccess: result => { if (result === 'sent') toast.success('Đang gửi lại tin.'); },
    onError: error => {
      toast.error(error instanceof ZaloActionFailureError ? error.message
        : hasUnconfirmedResponse(error) ? 'Mạng chập chờn nên chưa gửi lại được. Bấm Gửi lại lần nữa.'
        : actionErrorMessage(error, 'Chưa gửi lại được tin này'));
    },
    onSettled: (_result, _error, { conversationId }) => {
      void qc.invalidateQueries({ queryKey: QK.messages(conversationId) });
      void qc.invalidateQueries({ queryKey: QK.conversations });
    },
  });
}
