import { isUuid, readSendFacts } from './send-facts.js';

/** Mã các tin nguồn để hỏi database; null khi danh sách hỏng (checkForwardSources từ chối). */
export function forwardSourceIds(job) {
  const ids = job.payload?.source_message_ids;
  return Array.isArray(ids) && ids.length && ids.length <= 12 && ids.every(isUuid) ? ids : null;
}

// A forwarding job carries row IDs, never a browser-supplied URL or type.
// `forward` = section `forward` of readSendFacts: the source rows plus their account and conversation.
export function checkForwardSources(job, forward) {
  const ids = job.payload?.source_message_ids;
  const targets = job.payload?.message_ids;
  const captionId = job.payload?.caption_message_id;
  if (!Array.isArray(ids) || !ids.length || ids.length > 12 || new Set(ids).size !== ids.length
      || ids.some(id => typeof id !== 'string' || !id)
      || !Array.isArray(targets) || targets.length !== ids.length + (captionId ? 1 : 0)
      || new Set(targets).size !== targets.length || targets[0] !== job.message_id
      || (captionId && (typeof captionId !== 'string' || targets.at(-1) !== captionId))
      || ids.some(id => targets.includes(id))) throw new Error('Nguồn chuyển tiếp hoặc số tin đích không hợp lệ');
  if (!forward) throw new Error('FORWARD_DATABASE: không đọc được tin nguồn');
  const rows = ids.map(id => forward.rows.find(row => row.id === id.toLowerCase()));
  if (rows.some(data => !data || data.organization_id !== job.organization_id || data.hidden_at
      || !['sent', 'delivered', 'seen'].includes(data.status)
      || !['image', 'video', 'voice', 'file'].includes(data.msg_type)
      || typeof data.media_url !== 'string' || !data.media_url.trim())) {
    throw new Error('Tin nguồn không còn khả dụng hoặc ngoài phạm vi công ty');
  }
  const first = rows[0];
  if (rows.some(row => row.account_id !== first.account_id || row.conversation_id !== first.conversation_id
      || row.msg_type !== first.msg_type) || (rows.length > 1 && first.msg_type !== 'image')) {
    throw new Error('Chỉ chuyển tiếp một media hoặc một nhóm ảnh cùng hội thoại');
  }
  if (captionId && !((first.msg_type === 'image' && rows.length > 1) || (first.msg_type === 'file' && rows.length === 1))) {
    throw new Error('Chú thích riêng không phù hợp loại media');
  }
  const account = forward.accounts.find(row => row.id === first.account_id);
  const conv = forward.conversations.find(row => row.id === first.conversation_id);
  if (!account || !conv || account.organization_id !== job.organization_id
      || conv.organization_id !== job.organization_id || conv.account_id !== account.id) {
    throw new Error('Hội thoại nguồn ngoài phạm vi công ty');
  }
  return rows;
}

// Read again at delivery time so deleted/hidden/recalled sources cannot be sent.
export async function readForwardSources(job, db) {
  const ids = forwardSourceIds(job);
  const facts = ids ? await readSendFacts(job, { forward: ids }, db) : {};
  if (facts.error) throw new Error(`FORWARD_DATABASE: không đọc được tin nguồn: ${facts.error}`);
  return checkForwardSources(job, facts.forward);
}
