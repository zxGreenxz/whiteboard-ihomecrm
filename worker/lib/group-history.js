// The cloud endpoint serves at most 50 messages, regardless of the requested
// history count. Only a provider cursor may be used to fetch the next page.
export async function groupHistory(api, threadId, count) {
  const byId = new Map();
  const seen = new Set();
  let cursor, isOld = false;
  for (let i = 0; i < Math.ceil(count / 50) + 2 && byId.size < count; i++) {
    let page;
    try { page = await api.getCloudMessage(threadId, cursor, { isOld }); }
    catch (error) {
      if (error?.code === -69) break;
      throw error;
    }
    if (page?.error || !Array.isArray(page?.groupMsgs)) throw new Error('Zalo chưa trả được lịch sử nhóm');
    for (const m of page.groupMsgs) {
      const id = m.data?.msgId;
      if (id && String(id) !== '0') byId.set(String(id), m);
    }
    if (!Number(page.hasMore) || !page.lastMsgId || (!page.groupMsgs.length && Number(page.isFiltered))) break;
    cursor = String(page.lastMsgId);
    isOld = !!Number(page.isOld);
    const next = isOld + '/' + cursor;
    if (seen.has(next) || cursor === '0') break;
    seen.add(next);
  }
  return [...byId.values()].sort((a, b) => Number(a.data.ts) - Number(b.data.ts)).slice(-count);
}
