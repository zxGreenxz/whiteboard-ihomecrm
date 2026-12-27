// Logical identities are stable across ordering and retries. An album is sent as
// one Zalo post, but each of its media receipts must be undone separately by SQL.
export const ROOM_DIVIDER = '\\--------------------------------/';
const roomKey = part => /^room:[^:]+/.exec(part)?.[0];
const plain = text => text?.replace(/(?:^|\n)@all\s*$/, '').trim();

export function roomParts(room) {
  const key = 'room:' + room.roomId;
  return [{ key, body: room.body }, ...(room.anh.length ? [
    { key: key + ':album', anh: room.anh },
    { key: key + ':divider', body: ROOM_DIVIDER },
  ] : [])];
}

// Keep working on other rooms when an interrupted send has no receipt. Neither
// replay nor recall that room, even if the interrupted job was just one photo.
export function retainedParts(entries, conversation) {
  const keys = new Set();
  const blocked = new Set();
  for (const row of entries ?? []) {
    if (row.conv !== conversation) continue;
    keys.add(row.part);
    if (row.uncertain && roomKey(row.part)) blocked.add(roomKey(row.part));
  }
  return { keys, blocked };
}

export function changedPosts(posted, conv, plan, currentRoomIds) {
  const changes = [];
  const { blocked } = retainedParts(posted, conv.id);
  const rooms = new Map(plan.tinPhong.map(t => ['room:' + t.roomId, t]));
  for (const old of posted) {
    if (old.conv !== conv.id || old.uncertain || old.account !== conv.account_id) continue;
    const key = roomKey(old.part);
    if (key) {
      if (blocked.has(key)) continue;
      const room = rooms.get(key);
      // A room outside the detail cap or a photo that failed to load is not a deletion.
      if (!room) {
        if (!currentRoomIds.has(key.slice(5))) changes.push(old.id);
        continue;
      }
      if (room.loiAnh) continue;
      const next = roomParts(room).find(m => m.key === old.part);
      if (!next) {
        if (old.part === key + ':album' || old.part === key + ':divider') changes.push(old.id);
      } else if (next.anh) {
        // Paths contain a hash of the media bytes. Signed URLs and timestamps do not.
        if (Array.isArray(old.paths) && old.paths.length &&
            JSON.stringify(old.paths) !== JSON.stringify(next.anh.map(a => a.path))) changes.push(old.id);
      } else if (typeof old.body === 'string' && next.body !== old.body) changes.push(old.id);
    } else if (old.part === 'table_image') {
      if (plan.anhBang) changes.push(old.id);
    } else if (old.part === (plan.buildingId ? 'contact' : 'link') && plan.vanBanMoDau &&
        typeof old.body === 'string' && plain(old.body) !== plain(plan.vanBanMoDau)) {
      changes.push(old.id);
    }
  }
  return changes;
}

// Clone only the per-conversation selection: the rendered posts are shared by
// all groups in one scope. Retained messages consume neither time slots nor quota.
export function pendingPost(plan, retained, conversation) {
  const { keys, blocked } = retainedParts(retained, conversation);
  const tinPhong = [];
  for (const room of plan.tinPhong) {
    if (blocked.has('room:' + room.roomId)) continue;
    if (room.loiAnh) {
      tinPhong.push(room);
      continue;
    }
    const parts = roomParts(room).filter(m => !keys.has(m.key));
    if (parts.length) tinPhong.push({ ...room, parts, soTinDuKien: parts.length });
  }
  const khoi = ['room_details', 'table_image', 'link'].filter(k => plan.khoi.includes(k)
    && !keys.has(k === 'link' && plan.buildingId ? 'contact' : k));
  return { ...plan, khoi, tinPhong, hasDetails: plan.tinPhong.length > 0,
    chiTietBiCat: plan.chiTietBiCat || blocked.size > 0 };
}
