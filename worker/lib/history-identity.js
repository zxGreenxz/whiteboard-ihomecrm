// All historical sources share the phone fallback identity check.
export async function withoutClientCopies(db, scope, globalRows, check = () => {}) {
  // A later scan can supply a global ID for a previously client-only
  // message. Include hidden rows in this lookup and leave them untouched.
  const candidates = new Set(globalRows.filter(r => r.cli_msg_id).map(r =>
    'phone:' + r.zalo_raw?.uidFrom + ':' + r.cli_msg_id));
  const fallback = new Set();
  if (candidates.size) {
    const conversations = [...new Set(globalRows.map(r => r.conversation_id))];
    let cursor = null;
    for (;;) {
      check();
      let query = scope(db.from('zalo_messages').select('id,conversation_id,client_dedup_key'))
        .in('conversation_id', conversations).is('zalo_msg_id', null)
        .like('client_dedup_key', 'phone:%').order('id').limit(1000);
      if (cursor) query = query.gt('id', cursor);
      const {data: existing, error} = await query.abortSignal(AbortSignal.timeout(30_000));
      if (error) throw new Error('database');
      for (const r of existing) {
        if (candidates.has(r.client_dedup_key)) fallback.add(r.conversation_id + '/' + r.client_dedup_key);
      }
      if (existing.length < 1000) break;
      cursor = existing.at(-1).id;
    }
  }
  return globalRows.filter(r =>
    !fallback.has(r.conversation_id + '/phone:' + r.zalo_raw?.uidFrom + ':' + r.cli_msg_id));
}
