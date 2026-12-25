import { describe, expect, it, vi } from 'vitest';
import { readRoomLabels, refreshWorkZalo, roomAlias, serialDirectory } from '../lib/work-zalo.js';
import { syncAccountLabels } from '../lib/label-sync.js';
vi.mock('../lib/label-sync.js', async original => ({
  ...await original(),
  syncAccountLabels: vi.fn(async () => ({ missing_count: 0 })),
}));

const page = entries => ({ items: entries.map(([userId, alias]) => ({ userId, alias })) });
const source = () => ({
  getLabels: async () => ({ labelData: [
    { id: 1, text: '123ABC', conversations: ['1', '2', 'g3', '4', '5'] },
    { id: 2, text: 'Khác', conversations: ['4'] },
  ] }),
  getAliasList: vi.fn(async () => page([['1','An - 01 - 123ABC'], ['3','Nhóm 01-123ABC'], ['6','Cũ 01-123ABC']])),
});
const rpc = (binding = 'current') => ({
  rpc: vi.fn((_, params) => ({
    abortSignal: async () => ({ data: params.p_rows ? { matched: 1 } : { binding } }),
  })),
});
describe('Danh bạ nguồn việc', () => {
  it('đọc số 0 ở đầu, mã tầng, mặt bằng, ghi chú cuối và chặn trường hợp mơ hồ', () => {
    for (const room of ['01','101','MB','MB02','G01','L04']) {
      expect(roomAlias('An – ' + room + ' - 123abc (ở ghép)')).toEqual({ room, building:'123ABC' });
    }
    for (const value of ['101','Trúc 123ABC','A 101-123ABC B 201-999XY',null,'0101010101-123ABC']) {
      expect(roomAlias(value)).toBeNull();
    }
  });
  it('giữ cả liên hệ thiếu tên, bỏ nhóm, đa nhãn và liên hệ đã rời thẻ, duyệt hết trang', async () => {
    const api = source();
    api.getAliasList.mockResolvedValueOnce(page(Array.from({ length:100 }, (_, i) => [String(100+i),'Z'])));
    expect(await readRoomLabels(api, () => true)).toEqual([
      { thread:'1',label:1,tag:'123ABC',alias:'An - 01 - 123ABC',room:'01',building:'123ABC' },
      { thread:'2',label:1,tag:'123ABC' }, { thread:'5',label:1,tag:'123ABC' },
    ]);
    expect(api.getAliasList).toHaveBeenLastCalledWith(100,2);
  });
  it('chỉ dùng đúng phiên và lần gán, không tải alias của nick chưa bật', async () => {
    const api = source(), session = { api, ownId:'7', ownerId:'owner' }, db = rpc(null);
    await refreshWorkZalo(db,'o','a',session,()=>true,1);
    expect(api.getAliasList).not.toHaveBeenCalled();
    const enabled = rpc();
    expect(await refreshWorkZalo(enabled,'o','a',session,()=>true,400000)).toEqual({ matched:1 });
    expect(enabled.rpc.mock.calls[2][1]).toMatchObject({ p_org:'o',p_account:'a',p_binding:'current',p_uid:'7' });
    await refreshWorkZalo(enabled,'o','a',session,()=>true,410000);
    expect(enabled.rpc).toHaveBeenCalledTimes(3);
  });
  it('mất phiên, lỗi API hoặc trùng trang giữa chừng không công bố danh bạ một phần', async () => {
    for (const issue of ['duplicate','logout','offline']) {
      let live = true;
      const db = rpc(), api = source();
      api.getAliasList.mockImplementation(async () => {
        if (issue === 'offline') throw Error('offline');
        if (issue === 'logout') live = false;
        return issue === 'duplicate' ? page([['1','A'],['1','B']]) : page([]);
      });
      const session = { api, ownId:'7', ownerId:'owner' };
      await expect(refreshWorkZalo(db,'o','a',session,()=>live)).rejects.toThrow();
      expect(db.rpc).toHaveBeenCalledTimes(1);
      expect(session.labelStamp).toBeUndefined();
    }
  });
  it('mỗi lượt chỉ đọc nhãn một lần, ghi cả thay đổi thẻ và tên trước khi gửi liên hệ', async () => {
    const api = source(), db = rpc(), session = { api, ownId:'7', ownerId:'owner' };
    const raw = await api.getLabels();
    api.getLabels = vi.fn(async () => structuredClone(raw));
    syncAccountLabels.mockClear();
    const run = i => refreshWorkZalo(db,'o','a',session,()=>true,i * 1_000_000);
    await run(1);
    await run(2);
    expect(syncAccountLabels).toHaveBeenCalledOnce();
    raw.labelData[0].conversations = ['2','4'];
    await run(3);
    raw.labelData[0].text = '234XYZ';
    await run(4);
    expect(api.getLabels).toHaveBeenCalledTimes(4);
    expect(syncAccountLabels).toHaveBeenCalledTimes(3);
    const args = syncAccountLabels.mock.calls.at(-1);
    expect(args.slice(0,5)).toEqual([api, db, 'a', 'owner', 'o']);
    expect(args[5].snapshot.labels.get(1).text).toBe('234XYZ');
    expect(args[5].snapshot.members.has('1')).toBe(false);
    expect(db.rpc.mock.calls.at(-1)[1].p_rows).toEqual([{ thread:'2', label:1, tag:'234XYZ' }]);
    expect(syncAccountLabels.mock.invocationCallOrder.at(-1)).toBeLessThan(db.rpc.mock.invocationCallOrder.at(-1));
  });
  it('không ghi nhãn khi đã đổi lần gán và không chồng lên lần đồng bộ thủ công', async () => {
    const api = source(), db = rpc('new'), session = { api, ownId:'7', ownerId:'owner' };
    const run = () => refreshWorkZalo(db,'o','a',session,()=>true,1);
    await serialDirectory('a', run);
    expect(api.getAliasList).not.toHaveBeenCalled();
    db.rpc.mockImplementationOnce(() => ({ abortSignal: async () => ({ data: {binding:'old'} }) }));
    syncAccountLabels.mockClear();
    await expect(run()).rejects.toThrow('stale_binding');
    expect(syncAccountLabels).not.toHaveBeenCalled();
    expect(db.rpc.mock.calls.every(([, p]) => p.p_rows === null)).toBe(true);
  });
  it('không ghi nhận đã xong khi nhãn lỗi hoặc thiếu hồ sơ, đồng bộ lại cùng dữ liệu', async () => {
    const api = source(), db = rpc(), session = { api, ownId:'7', ownerId:'owner' };
    const run = i => refreshWorkZalo(db,'o','a',session,()=>true,i * 1_000_000);
    syncAccountLabels.mockClear().mockRejectedValueOnce(Error('partial')).mockResolvedValueOnce({missing_count:1});
    await expect(run(1)).rejects.toThrow('partial');
    expect(db.rpc.mock.calls.every(([, p]) => p.p_rows === null)).toBe(true);
    await run(2);
    await run(3);
    expect(syncAccountLabels).toHaveBeenCalledTimes(3);
  });
});
