// Tên gợi nhớ chỉ dùng trong danh bạ có thẻ của đúng nick, không đưa vào yêu cầu AI.
import { createHash } from 'node:crypto';
import { labelSnapshot, syncAccountLabels } from './label-sync.js';

// Không cho lần đăng nhập, bấm đồng bộ và quét nền áp nhãn khác thời điểm lên cùng nick.
const directorySyncs = new Map();
export async function serialDirectory(account, run) {
  const previous = directorySyncs.get(account) ?? Promise.resolve();
  const task = previous.then(run, run);
  directorySyncs.set(account, task);
  try { return await task; }
  finally { if (directorySyncs.get(account) === task) directorySyncs.delete(account); }
}

export function roomAlias(alias) {
  if (typeof alias !== 'string') return null;
  // Tên có thể chứa dấu gạch. Mã ở cuối, đôi khi có ghi chú trong ngoặc.
  const matches = [...alias.normalize('NFC').toUpperCase().matchAll(
    /(?:^|[\s–—-])([A-Z]{0,3}\d{1,4}|MB)\s*[-–—]\s*(\d{1,5}[A-Z]{1,6}\d{0,2})(?=$|[\s(])/gu,
  )];
  if (matches.length !== 1) return null;
  const [, room, building] = matches[0];
  return { room, building };
}

export async function readRoomLabels(api, active, snapshot) {
  const { labels, members } = snapshot ?? labelSnapshot(await api.getLabels());
  const seen = new Set(), rows = new Map();
  for (const [thread, member] of members) {
    if (member.group || member.ids.size !== 1) continue;
    const [label] = member.ids;
    const tag = labels.get(label).text;
    if (typeof tag === 'string' && tag.trim()) rows.set(thread, { thread, label, tag });
  }
  for (let page = 1; page <= 200; page++) {
    if (!active()) throw Error('stale_session');
    const { items } = await api.getAliasList(100, page);
    if (!Array.isArray(items)) throw Error('invalid_page');
    for (const item of items) {
      const thread = item?.userId;
      if (typeof thread !== 'string' || !/^\d+$/.test(thread) || seen.has(thread)) throw Error('invalid_alias');
      seen.add(thread);
      const row = rows.get(thread);
      if (!row || typeof item.alias !== 'string') continue;
      const alias = item.alias.trim();
      if (alias && alias.length <= 200) Object.assign(row, { alias }, roomAlias(alias));
    }
    if (items.length < 100) return [...rows.values()];
  }
  throw Error('incomplete_directory');
}

// Không chồng lượt hoặc xoá kết quả lần trước khi mất kết nối giữa các trang.
export async function refreshWorkZalo(db, org, account, session, active, now = Date.now()) {
  if (directorySyncs.has(account) || session.nextRoomCheck > now) return;
  return serialDirectory(account, () => publishRoomLabels(db, org, account, session, active, null, now));
}

// Nếu vừa tải danh bạ đầy đủ, tái sử dụng đúng nhãn đã ghi thay vì gọi Zalo lần nữa.
export async function publishRoomLabels(db, org, account, session, active, saved, now = Date.now()) {
  if (!org || !session.ownId || !session.ownerId || !active()) return;
  session.nextRoomCheck = now + 5 * 60_000;
  const call = async (binding, rows) => {
    if (!active()) throw Error('stale_session');
    const { data, error } = await db.rpc('work_ai_zalo_contacts_v1', {
      p_org: org, p_account: account, p_uid: String(session.ownId), p_binding: binding, p_rows: rows,
    }).abortSignal(AbortSignal.timeout(20000));
    if (error) throw Error('work_directory_unavailable');
    return data;
  };
  const scope = await call(null, null);
  if (!scope?.binding || !active()) return;
  const api = saved?.api ?? session.api;
  const snapshot = saved?.snapshot ?? labelSnapshot(await api.getLabels());
  const rows = await readRoomLabels(api, active, snapshot);
  // Gồm cả tên, màu, thứ tự nhãn và toàn bộ thành viên. Chỉ nhớ mã so sánh trong phiên này.
  const stamp = createHash('sha256').update(JSON.stringify([scope.binding, ...snapshot.labels])).digest('hex');
  let receipt = saved?.receipt;
  if (!saved && session.labelStamp !== stamp) {
    // Lần gán có thể đã thay đổi trong khi đọc nhiều trang tên gợi nhớ.
    if ((await call(null, null))?.binding !== scope.binding) throw Error('stale_binding');
    delete session.labelStamp;
    receipt = await syncAccountLabels(api, db, account, session.ownerId, org, { snapshot, active });
  }
  const result = await call(scope.binding, rows);
  if (!Number.isInteger(result?.matched)) throw Error('stale_binding');
  // Thiếu hồ sơ thì thử xác minh lại ở lượt sau dù phía Zalo chưa đổi thành viên.
  if (!receipt?.missing_count) session.labelStamp = stamp;
  session.nextRoomCheck = now + 15 * 60_000;
  return result;
}
