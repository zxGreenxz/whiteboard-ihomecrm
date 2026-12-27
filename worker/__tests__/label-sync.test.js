import { expect, it, vi } from 'vitest';
import { syncAccountLabels } from '../lib/label-sync.js';
import { refreshWorkZalo } from '../lib/work-zalo.js';

function database(initial, failWrite = false) {
  const rows = [...initial];
  const metadata = [];
  const writes = [];
  function from(table) {
    let after = '';
    let targets;
    let patch;
    const scope = {};
    const q = {
      select: () => q, order: () => q, limit: () => q, delete: () => q, not: () => q,
      gt: (_, id) => { after = id; return q; },
      eq: (key, value) => { scope[key] = value; return q; },
      in: (key, ids) => { expect(key).toBe('id'); targets = ids; return q; },
      update: value => { patch = value; return q; },
      upsert: async (values, opts) => {
        for (const row of values) expect(row).toMatchObject({ account_id: 'nick', organization_id: 'org', user_id: 'owner' });
        if (table === 'zalo_labels') metadata.push(...values);
        else {
          expect(opts.ignoreDuplicates).toBe(true);
          for (const row of values) rows.push({ id: 'new-' + row.thread_id, label_ids: [], ...row });
        }
        return { error: null };
      },
      then(resolve) {
        expect(scope).toEqual({ account_id: 'nick', organization_id: 'org' });
        if (table === 'zalo_labels') return resolve({ error: null });
        if (!patch) return resolve({ data: rows.filter(r => r.id > after).slice(0, 500) });
        if (failWrite) return resolve({ data: [] });
        const matched = rows.filter(row => targets.includes(row.id));
        for (const row of matched) { writes.push(row.id); Object.assign(row, patch); }
        return resolve({ data: matched });
      },
    };
    return q;
  }
  return { from, rows, metadata, writes };
}

const run = (db, api) => syncAccountLabels(api, db, 'nick', 'owner', 'org');
it('đổi nhãn ngay trên Zalo, cập nhật CRM bằng đúng dữ liệu trước RPC phòng', async () => {
  const db = database([
    { id:'1',thread_id:'1',thread_type:'user',label_ids:[9] },
    { id:'2',thread_id:'2',thread_type:'user',label_ids:[8] },
    { id:'3',thread_id:'3',thread_type:'group',label_ids:[] },
  ]);
  const api = {
    getLabels:vi.fn(async () => ({ labelData:[{ id:8,text:'123QA',conversations:['1','g3'] }] })),
    getAliasList:async () => ({ items:[{ userId:'1',alias:'An - 101 - 123QA' }] }),
  };
  db.rpc = vi.fn((_, params) => ({ abortSignal:async () => {
    if (!params.p_rows) return { data:{ binding:'current' } };
    expect(db.rows.map(r => r.label_ids)).toEqual([[8],[],[8]]);
    expect(db.metadata).toMatchObject([{ label_id:8,name:'123QA' }]);
    expect(params.p_rows).toMatchObject([{ label:8,thread:'1',building:'123QA',room:'101' }]);
    return { data:{matched:1} };
  } }));
  const session = { api,ownerId:'owner',ownId:'7' };
  await expect(refreshWorkZalo(db,'org','nick',session,()=>true)).resolves.toMatchObject({matched:1});
  expect(api.getLabels).toHaveBeenCalledOnce();
});

it('mất phiên lúc xác minh khách ngoài danh bạ không ghi dữ liệu cho phiên mới', async () => {
  const db = database([]);
  let active = true;
  const api = {
    getLabels:async () => ({ labelData:[{id:8,text:'123QA',conversations:['1']}] }),
    getUserInfo:async () => {
      active = false;
      return { changed_profiles:{ x:{userId:'1',displayName:'QA'} } };
    },
  };
  await expect(syncAccountLabels(api,db,'nick','owner','org',{active:()=>active})).rejects.toThrow('stale_session');
  expect(db.metadata).toEqual([]);
  expect(db.rows).toEqual([]);
});

const getLabels = async () => ({ labelData: [
  { id: 8, text: 'Nhãn A', conversations: ['720', '1234567890123456789', 'g999', '720'] },
  { id: 9, text: 'Nhãn B', conversations: ['720'] },
  { id: 10, text: 'Trống', conversations: [] },
] });

it('pages the whole directory, imports verified non-friends and never clears the account before applying labels', async () => {
  const people = Array.from({ length: 720 }, (_, i) => ({
    id: String(i + 1).padStart(4, '0'), thread_id: String(i + 1), thread_type: 'user', label_ids: [],
  }));
  people[0].label_ids = [12];
  const db = database([...people, { id: '0999', thread_id: '999', thread_type: 'group', label_ids: [] }]);
  const api = { getLabels, getUserInfo: vi.fn(async ([id]) => ({
    changed_profiles: { [id]: { userId: id, displayName: 'Người ngoài danh bạ' } },
  })) };
  const result = await run(db, api);
  expect(result).toEqual({ label_count: 3, tagged_count: 3, missing_count: 0 });
  expect(api.getUserInfo).toHaveBeenCalledWith(['1234567890123456789']);
  expect(db.writes.at(-1)).toBe('0001');
  expect(db.rows[719].label_ids).toEqual([8, 9]);
  expect(db.rows[720].label_ids).toEqual([8]);
  expect(db.rows.at(-1)).toMatchObject({ thread_id: '1234567890123456789', label_ids: [8] });
  db.writes.length = 0;
  await expect(run(db, api)).resolves.toEqual(result);
  expect(db.writes).toEqual([]);
  expect(api.getUserInfo).toHaveBeenCalledOnce();
});

it('reports an unmatched identity without inventing people or accepting unrelated profiles', async () => {
  const db = database([]);
  const api = { getLabels, getUserInfo: async () => ({ changed_profiles: { x: { userId: '1', displayName: 'Khác' } } }) };
  await expect(run(db, api)).resolves.toMatchObject({ missing_count: 3, tagged_count: 0 });
  expect(db.rows).toEqual([]);
});

it('rejects partial payloads before changing existing labels and detects a short write', async () => {
  const db = database([{ id: '1', thread_id: '123', label_ids: [1] }], true);
  for (const raw of [{}, { labelData: [{ id: 9 }] }, { labelData: [{ id: 8, conversations: [123] }] }]) {
    await expect(run(db, { getLabels: async () => raw })).rejects.toThrow();
  }
  expect(db.metadata).toEqual([]);
  await expect(run(db, { getLabels: async () => ({ labelData: [] }) })).rejects.toThrow('Chưa gắn đủ');
  expect(db.rows[0].label_ids).toEqual([1]);
});
