import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { diffTile, markOf, pushChange, type TileChange, type TileMark } from './changeTracker';
import { lookupActors } from './changeActors';
import { TILE_IDS, type TileId, type TileModel } from './types';

/**
 * Sổ thay đổi của Bảng chính.
 *
 * Mỗi ô báo mô hình mới nhất lên đây sau mỗi lần đọc xong. Mốc và các thay đổi CHƯA XEM được giữ
 * trong sessionStorage theo người dùng + công ty + phạm vi: đi sang trang khác rồi quay lại, hoặc
 * bấm F5, vẫn thấy chuyện gì đã đổi trong lúc vắng mặt.
 */
const rowRef = z.object({ kind: z.enum(['room', 'contract', 'invoice', 'voucher']), id: z.string() });
const markSchema = z.object({
  at: z.number(), value: z.number(), partial: z.boolean(),
  landlordSeparated: z.boolean().optional(),
  rows: z.record(z.string(), z.object({
    label: z.string(), amount: z.number().optional(), refs: z.array(rowRef).optional(), path: z.string().optional(),
  })),
});
const changeSchema = z.object({
  key: z.string(), tileId: z.enum(TILE_IDS), at: z.number(), since: z.number(), kind: z.enum(['count', 'money']), unit: z.string(),
  from: z.number(), to: z.number(), text: z.string(), refs: z.array(rowRef), path: z.string().optional(),
  actor: z.string().optional(), mine: z.boolean().optional(), seen: z.boolean(),
});
const storeSchema = z.object({
  marks: z.partialRecord(z.enum(TILE_IDS), markSchema),
  changes: z.partialRecord(z.enum(TILE_IDS), z.array(changeSchema)),
});
interface Store {
  marks: Partial<Record<TileId, TileMark>>;
  changes: Partial<Record<TileId, TileChange[]>>;
}

/** Mốc cũ hơn ngần này thì lấy mốc mới: so với hôm qua sẽ thành một loạt tin không ai cần. */
const MARK_LIFETIME_MS = 12 * 60 * 60 * 1000;

function load(key: string): Store {
  try {
    const raw = sessionStorage.getItem(key);
    const parsed = raw ? storeSchema.safeParse(JSON.parse(raw)) : null;
    if (parsed?.success) return parsed.data;
  } catch { /* Bộ nhớ phiên bị chặn hoặc hỏng: coi như lần mở đầu tiên. */ }
  return { marks: {}, changes: {} };
}

function save(key: string, store: Store): void {
  try {
    sessionStorage.setItem(key, JSON.stringify(store));
  } catch { /* Hết chỗ hoặc bị chặn: bảng vẫn chạy, chỉ mất phần nhớ qua F5. */ }
}

export interface BoardChanges {
  changesOf: (id: TileId) => readonly TileChange[];
  /** Ô vừa đọc xong; `at` là lúc bảng nhìn thấy số này. */
  report: (id: TileId, model: TileModel, at: number) => void;
  markSeen: (id: TileId) => void;
}

const NO_CHANGES: readonly TileChange[] = [];

/** `me`: người đang xem, để tin do chính họ làm được ghi là «Bạn». */
export function useBoardChanges(scopeKey: string, me: string): BoardChanges {
  const client = useQueryClient();
  const storageKey = `bang-chinh:moc:${scopeKey}`;
  const [opening] = useState(() => load(storageKey));
  const [changes, setChanges] = useState<Store['changes']>(opening.changes);
  const store = useRef<Store>(opening);
  const activeKey = useRef(storageKey);

  // Layout effect chạy trước mọi effect thường của các ô, nên ô báo số ngay lượt này đã vào đúng kho mới.
  useLayoutEffect(() => {
    if (activeKey.current === storageKey) return;
    activeKey.current = storageKey;
    store.current = load(storageKey);
    setChanges(store.current.changes);
  }, [storageKey]);

  const commit = useCallback((next: Store) => {
    store.current = next;
    save(activeKey.current, next);
    setChanges(next.changes);
  }, []);

  const report = useCallback((id: TileId, model: TileModel, at: number) => {
    // Báo muộn của phạm vi vừa rời đi thì bỏ, không so nhầm hai phạm vi.
    if (activeKey.current !== storageKey) return;
    const current = store.current;
    const previous = current.marks[id];
    const mark = markOf(model, at);
    // Tin chưa xem tính theo tổng cũ không thể nối vào số riêng của công ty, và ngược lại.
    if (previous && !!previous.landlordSeparated !== !!mark.landlordSeparated) {
      commit({
        marks: { ...current.marks, [id]: mark },
        changes: { ...current.changes, [id]: [] },
      });
      return;
    }
    if (!previous || at - previous.at > MARK_LIFETIME_MS) {
      store.current = { ...current, marks: { ...current.marks, [id]: mark } };
      save(storageKey, store.current);
      return;
    }
    const change = diffTile(id, previous, model, at);
    if (!change) {
      store.current = { ...current, marks: { ...current.marks, [id]: mark } };
      save(storageKey, store.current);
      return;
    }
    commit({
      marks: { ...current.marks, [id]: mark },
      changes: { ...current.changes, [id]: pushChange(current.changes[id] ?? [], change) },
    });
    // Tên người làm chỉ là phần thêm: tra không ra thì tin vẫn đứng nguyên, không có tên.
    void lookupActors(client, change, me).then((actor) => {
      if (!actor || activeKey.current !== storageKey) return;
      const list = store.current.changes[id] ?? [];
      if (!list.some((item) => item.key === change.key)) return;
      commit({
        ...store.current,
        changes: { ...store.current.changes, [id]: list.map((item) => (item.key === change.key ? { ...item, actor: actor.name, mine: actor.mine } : item)) },
      });
    });
  }, [client, commit, me, storageKey]);

  const markSeen = useCallback((id: TileId) => {
    const list = store.current.changes[id];
    if (!list?.some((change) => !change.seen)) return;
    commit({ ...store.current, changes: { ...store.current.changes, [id]: list.map((change) => ({ ...change, seen: true })) } });
  }, [commit]);

  const changesOf = useCallback((id: TileId) => changes[id] ?? NO_CHANGES, [changes]);
  return useMemo(() => ({ changesOf, report, markSeen }), [changesOf, report, markSeen]);
}
