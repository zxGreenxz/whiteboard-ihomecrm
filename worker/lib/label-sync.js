// Source of truth is the membership returned by getLabels for ONE logged-in nick.
// Never erase all tags as a staging step. A replay after a failed batch only writes the diff.
export function labelSnapshot(raw) {
  if (!Array.isArray(raw?.labelData)) throw new Error('Zalo chưa trả về danh sách nhãn');
  const labels = new Map();
  const members = new Map();
  for (const label of raw.labelData) {
    const id = Number(label?.id);
    if (!/^\d+$/.test(String(label?.id)) || !Number.isSafeInteger(id) || labels.has(id)
      || !Array.isArray(label.conversations)) throw new Error('Dữ liệu nhãn Zalo chưa đầy đủ');
    labels.set(id, label);
    for (const value of label.conversations) {
      if (typeof value !== 'string' || !/^g?\d+$/i.test(value)) throw new Error('Mã hội thoại trong nhãn không hợp lệ');
      const thread = value.replace(/^g/i, '');
      const member = members.get(thread) ?? { group: false, ids: new Set() };
      if (/^g/i.test(value)) member.group = true;
      member.ids.add(id);
      members.set(thread, member);
    }
  }
  return { labels, members };
}

async function directory(db, orgId, accountId) {
  const rows = new Map();
  let after;
  for (;;) {
    let q = db.from('zalo_conversations').select('id,thread_id,thread_type,label_ids')
      .eq('organization_id', orgId).eq('account_id', accountId).order('id').limit(500);
    if (after) q = q.gt('id', after);
    const { data, error } = await q;
    if (error || !Array.isArray(data)) throw new Error('Chưa đọc được danh bạ để đối chiếu nhãn');
    for (const row of data) rows.set(row.thread_id, row);
    if (!data.length) return rows;
    after = data.at(-1).id;
  }
}

// A Zalo label may also contain people outside getAllFriends. Only insert a
// provider-confirmed identity. Never overwrite a conversation arriving concurrently.
async function importLabelContacts(api, db, scope, members, rows, check) {
  const missing = [...members].filter(([thread, item]) => !item.group && !rows.has(thread));
  const verified = [];
  for (let i = 0; i < missing.length; i += 20) {
    check();
    const ids = missing.slice(i, i + 20).map(([thread]) => thread);
    const result = await api.getUserInfo(ids);
    const profiles = new Map(Object.values(result?.changed_profiles ?? {})
      .filter(p => typeof p?.userId === 'string').map(p => [p.userId, p]));
    for (const thread of ids) {
      const person = profiles.get(thread);
      const name = person?.displayName || person?.zaloName;
      if (!name || person.isActive === 0) continue;
      verified.push({ ...scope, thread_id: thread, thread_type: 'user', peer_zalo_uid: thread,
        peer_name: name, peer_avatar_url: person.avatar || null });
    }
  }
  for (let i = 0; i < verified.length; i += 100) {
    check();
    const { error } = await db.from('zalo_conversations').upsert(verified.slice(i, i + 100),
      { onConflict: 'account_id,thread_id', ignoreDuplicates: true });
    if (error) throw new Error('Chưa lưu được người trong nhãn Zalo');
  }
  return missing.length > 0;
}

export async function syncAccountLabels(api, db, accountId, ownerId, orgId, { snapshot, active = () => true } = {}) {
  if (!orgId || !accountId || !ownerId) throw new Error('Thiếu phạm vi đồng bộ nhãn');
  const check = () => { if (!active()) throw new Error('stale_session'); };
  check();
  const { labels, members } = snapshot ?? labelSnapshot(await api.getLabels());
  const scope = { user_id: ownerId, organization_id: orgId, account_id: accountId };
  let rows = await directory(db, orgId, accountId);
  if (await importLabelContacts(api, db, scope, members, rows, check)) rows = await directory(db, orgId, accountId);
  const metadata = [...labels].map(([id, label], index) => ({
    ...scope, label_id: id, name: label.text || 'Nhãn ' + id,
    color: label.color || null, emoji: label.emoji || null, sort_order: label.offset ?? index,
  }));
  if (metadata.length) {
    check();
    const { error } = await db.from('zalo_labels').upsert(metadata, { onConflict: 'account_id,label_id' });
    if (error) throw new Error('Chưa lưu được danh sách nhãn Zalo');
  }
  const batches = new Map();
  let tagged = 0;
  for (const [thread, row] of rows) {
    const item = members.get(thread);
    if (item?.group && row.thread_type !== 'group') throw new Error('Loại hội thoại Zalo không khớp');
    const ids = [...(item?.ids ?? [])].sort((a, b) => a - b);
    if (ids.length) tagged++;
    const key = JSON.stringify(ids);
    if (key === JSON.stringify(row.label_ids ?? [])) continue;
    const batch = batches.get(key) ?? { ids, targets: [] };
    batch.targets.push(row.id);
    batches.set(key, batch);
  }
  // Add/update memberships first. Only clear obsolete ones after other writes succeeded.
  const ordered = [...batches.values()].sort((a, b) => b.ids.length - a.ids.length);
  for (const { ids, targets } of ordered) {
    for (let i = 0; i < targets.length; i += 100) {
      check();
      const part = targets.slice(i, i + 100);
      const { data, error } = await db.from('zalo_conversations').update({ label_ids: ids })
        .eq('organization_id', orgId).eq('account_id', accountId).in('id', part).select('id');
      if (error || data?.length !== part.length) throw new Error('Chưa gắn đủ nhãn. Hãy đồng bộ lại.');
    }
  }
  check();
  let remove = db.from('zalo_labels').delete().eq('organization_id', orgId).eq('account_id', accountId);
  if (labels.size) remove = remove.not('label_id', 'in', '(' + [...labels.keys()].join(',') + ')');
  const { error } = await remove;
  if (error) throw new Error('Chưa cập nhật được nhãn cũ');
  return { label_count: labels.size, tagged_count: tagged, missing_count: members.size - tagged };
}
