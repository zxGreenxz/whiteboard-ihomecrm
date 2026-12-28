// Gửi lại tin bị lỗi. Dựng lại từ đúng việc đã xếp hàng lần trước nên giữ đủ người được nhắc, tin được trả lời, ảnh đã tải lên
// kho. Lần trước chưa rõ kết quả thì không tự gửi: trả «unsure» để người dùng xem lại cuộc chat trong Zalo rồi mới quyết.
// Mỗi việc chỉ gửi lại một lần, gồm mọi tin của nó còn lỗi: bấm ở tin nào của việc cũng vậy.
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
/** «failed»: việc này đã gửi lại rồi mà lượt đó cũng lỗi. */
export type ResendResult = 'sent' | 'unsure' | 'failed';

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

/** Đọc lại ngay trước khi gửi, vì màn hình có thể chậm hơn CRM: việc này còn tin nào lỗi, và đã được gửi lại lần nào chưa. */
async function readNow(conversationId: string, ids: string[]) {
  const read = () => supabase.from('zalo_messages').select('id, status').eq('conversation_id', conversationId);
  const [lost, again] = await Promise.all([
    read().in('id', ids).eq('status', 'failed').is('hidden_at', null),
    read().like('client_dedup_key', `%${ids[0]}%`),
  ]);
  if (lost.error) throw lost.error;
  if (again.error) throw again.error;
  return { lost: new Set(lost.data.map(({ id }) => id)), again: again.data.map(({ status }) => status) };
}

/** Gửi lại những tin còn lỗi của một việc. Trả về các tin cũ cần ẩn đi. */
async function sendAgain(conversationId: string, { payload, ids }: FailedJob, lost: Set<string>, forward: ReturnType<typeof useForwardZaloMedia>['mutateAsync']): Promise<string[]> {
  // Mã gắn với việc cũ, không gắn với tin còn lại trên màn: hai lượt bấm sát nhau thì máy chủ trả đúng tin đã xếp hàng.
  const [first = ''] = ids;
  const sendText = async (body: string, extra: Bag = {}) => {
    const target = text(extra.target_msg_id);
    const quoted = target ? await supabase.from('zalo_messages').select('id').eq('conversation_id', conversationId).eq('zalo_msg_id', target).limit(1).maybeSingle() : null;
    if (quoted?.error) throw quoted.error;
    const { error } = await supabase.rpc('zalo_send_message', {
      p_conversation_id: conversationId, p_type: 'text', p_body: body, p_cli_msg_id: `resend:${first}`,
      p_reply_to: extra.reply_to ?? undefined, p_mentions: extra.mentions ?? undefined, p_reply_to_message_id: quoted?.data?.id,
    });
    if (error) throw error;
  };

  if (payload.kind === 'forward_media') {
    const sources = texts(payload.source_message_ids).filter((_, index) => lost.has(ids[index] ?? ''));
    if (!sources.length) { await sendText(text(payload.caption)); return [...lost]; }
    // Máy chủ tự dựng lại chú thích từ tin gốc, nên có chú thích thì phải gửi lại nguyên cả việc: thiếu một phần là khách nhận
    // lại chú thích đã xoá, hoặc nhận ảnh mà mất chú thích.
    if (payload.caption_message_id && !ids.every(id => lost.has(id))) {
      throw new ZaloActionFailureError('Tin này có phần đã xoá hoặc đã tới nơi nên không gửi lại riêng phần còn lại được. Bạn soạn tin mới giúp.');
    }
    const { recipients: [receipt] } = await forward({ sourceMessageIds: sources, conversationIds: [conversationId], requestId: first });
    if (receipt?.status !== 'queued') throw new ZaloActionFailureError(receipt?.error ?? 'Zalo chưa nhận gửi lại tin này.');
    return [...lost];
  }
  if (payload.type === 'text') { await sendText(text(payload.body), payload); return [...lost]; }
  const { error } = await supabase.rpc('zalo_send_media', {
    p_conversation_id: conversationId, p_kind: text(payload.type), p_cli_msg_id: `resend:${first}`,
    p_media: list(payload.attachments).filter((_, index) => lost.has(ids[index] ?? '')),
    // Chú thích đi cùng ảnh đầu tiên: ảnh đó đã tới nơi thì khỏi gửi lại chú thích.
    p_caption: lost.has(first) ? text(payload.body) || undefined : undefined,
    p_sticker: payload.sticker ?? undefined,
  });
  // Trùng mã: người khác vừa bấm gửi lại đúng việc này, tin mới đã xếp hàng rồi.
  if (error && error.code !== '23505') throw error;
  return [...lost];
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
      const results: ResendResult[] = [];
      for (const job of jobs) {
        const { lost, again } = await readNow(conversationId, job.ids);
        if (!lost.size && !again.length) continue;
        for (const id of again.length ? lost : await sendAgain(conversationId, job, lost, forward)) {
          const { error } = await supabase.rpc('zalo_delete_message_for_me', { p_message_id: id });
          // Tin mới đã xếp hàng rồi. Tin cũ còn hiện thì bấm Gửi lại lần nữa cũng chỉ ẩn nó đi, không gửi thêm.
          if (error) console.error('zalo_resend_hide', error);
        }
        results.push(again.includes('failed') ? 'failed' : 'sent');
      }
      if (!results.length) throw new ZaloActionFailureError('Tin này không còn lỗi nữa nên không gửi lại. Bạn xem lại cuộc chat.');
      return results.includes('failed') ? 'failed' : 'sent';
    },
    onSuccess: result => {
      if (result === 'sent') toast.success('Đang gửi lại tin.');
      if (result === 'failed') toast.error('Tin này đã được gửi lại rồi, nhưng lần đó cũng bị lỗi. Bạn xem tin mới hơn ở phía dưới, cần thì gửi lại từ tin đó.');
    },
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
