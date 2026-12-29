import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { createOcrScanner } from '@/lib/ocr/client';
import { canUse } from '@/lib/permissionCheck';
import { useReconcile, flagKey } from '@/lib/bank-reconcile/context';
import { ledgerRoot, type Scope, useBankFlags } from '@/lib/bank-reconcile/queries';
import { registerBills } from '@/lib/bank-reconcile/billProgress';
import { compareBills, pendingBills, type Batch, type BillState } from '@/lib/bank-reconcile/automatic';
import { BankError } from '@/lib/bank-reconcile/service';
import type { BillClock } from '@/lib/bank-reconcile/billTime';

const poll = 60_000;
type Outcome = Exclude<BillState, 'linked' | 'reading'>;
type Memo = { state: Outcome; until: number };

// Chỉ nhớ dấu phiên bản, không lưu tên, đường dẫn hay số tiền. Đổi ảnh, tin,
// quyền hoặc cài đặt sẽ lấy một phiên bản khác. Lỗi mạng không phải kết luận.
function attempts(scope: Scope) {
  const key = 'mb-time-1:' + scope.org + ':' + scope.actor;
  const memo = new Map<string, Memo>();
  try {
    const entries: [string, Memo][] = JSON.parse(sessionStorage.getItem(key) ?? '[]');
    for (const [k, item] of entries) {
      if (/^[0-9a-f]{64}$/.test(k) && ['review', 'unclear', 'different'].includes(item.state) &&
        item.until > Date.now() && item.until <= Date.now() + 86_400_000) memo.set(k, item);
    }
  } catch { /* Chế độ riêng tư vẫn xử lý được trong bộ nhớ. */ }
  return {
    get(k: string) {
      const v = memo.get(k);
      return v && v.until > Date.now() ? v.state : undefined;
    },
    put(k: string, state: Outcome) {
      memo.set(k, { state, until: Date.now() + (state === 'error' ? poll * 5 : 86_400_000) });
      if (state !== 'error') {
        try { sessionStorage.setItem(key, JSON.stringify([...memo].slice(-512))); } catch { /* Tuỳ chọn. */ }
      }
    },
  };
}

type Hooks = { linked: () => void; denied: () => void };

export function startReading(scope: Scope, hooks: Hooks) {
  const memo = attempts(scope);
  // Giờ đọc để tham khảo chỉ còn trong bộ nhớ của lần mở này. Không ghi vào
  // sessionStorage. Giờ luôn đi cùng phiên bản ảnh, phiếu và báo có hiện tại.
  const observed = new Map<string, Map<string, BillClock>>();
  const focus = new Set<string>();
  const available = () => !document.hidden && navigator.onLine !== false;
  const lock = 'bank-bill:' + scope.org;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false, running = false, requested = false;
  let controller: AbortController | undefined;
  let reader: ReturnType<typeof createOcrScanner> | undefined;

  const schedule = (delay: number) => {
    clearTimeout(timer);
    if (!stopped && available()) timer = setTimeout(() => void tick(), delay);
  };
  const events = registerBills(scope, ids => {
    for (const id of ids) focus.add(id);
    if (!running) schedule(250);
    else requested = true;
  });
  const report = (g: Batch, state: BillState) => {
    for (const item of g.items) events.emit(item.id, state, observed.get(g.key)?.get(item.id));
  };
  async function process(signal: AbortSignal) {
    const list = await pendingBills(scope, signal);
    signal.throwIfAborted();
    const valid = new Set(list.map(g => g.key));
    for (const key of observed.keys()) if (!valid.has(key)) observed.delete(key);
    const priority = (g: Batch) => g.items.some(v => focus.has(v.id));
    list.sort((a, b) => Number(priority(b)) - Number(priority(a)));
    const next = list.filter(g => {
      const old = memo.get(g.key);
      if (old && priority(g)) {
        if (old !== 'error' && !observed.has(g.key)) return true;
        report(g, old);
      }
      return !old;
    });
    focus.clear();
    if (!next.length) return;
    const started = Date.now();
    for (const g of next) {
      if (!available() || signal.aborted) return;
      const clocks = new Map<string, BillClock>();
      observed.set(g.key, clocks);
      report(g, 'reading');
      try {
        reader ??= createOcrScanner({ processingTimeoutMs: 55_000 });
        const state = await compareBills(scope, g, reader, signal, (id, value) => clocks.set(id, value));
        signal.throwIfAborted();
        if (state === 'linked') hooks.linked();
        else memo.put(g.key, state);
        report(g, state);
      } catch (e) {
        signal.throwIfAborted();
        report(g, 'error');
        if (e instanceof BankError && e.code === '42501') throw e;
        if (e instanceof BankError && e.code === 'PT409') {
          hooks.linked(); // Một phiên khác có thể vừa ghép. Tải lại, không phát lại yêu cầu.
          return;
        }
        memo.put(g.key, 'error');
        if (e instanceof BankError && e.code === 'engine-unavailable') return;
      }
      // Để phiếu vừa mở và thông báo mới được ưu tiên hơn phần lịch sử.
      if (requested || Date.now() - started >= 40_000) {
        requested = true;
        return;
      }
    }
  }
  async function tick() {
    if (running || stopped || !available()) return;
    running = true;
    requested = false;
    const current = controller = new AbortController();
    try {
      if (navigator.locks) {
        await navigator.locks.request(lock, { ifAvailable: true }, async held => {
          if (held && !current.signal.aborted) await process(current.signal);
        });
      } else await process(current.signal);
    } catch (e) {
      if (!current.signal.aborted && e instanceof BankError && e.code === '42501') hooks.denied();
    } finally {
      running = false;
      if (!requested || current.signal.aborted) { reader?.dispose(); reader = undefined; }
      schedule(requested ? 1500 : poll);
    }
  }
  function visibility() {
    if (!available()) {
      clearTimeout(timer);
      controller?.abort();
      reader?.dispose();
      reader = undefined;
    } else if (running) requested = true;
    else schedule(750);
  }
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('online', visibility);
  window.addEventListener('offline', visibility);
  schedule(1500);
  return () => {
    stopped = true;
    clearTimeout(timer);
    events.stop();
    controller?.abort();
    reader?.dispose();
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('online', visibility);
    window.removeEventListener('offline', visibility);
  };
}

export default function AutoBills({ scope }: { scope: Scope }) {
  const current = useReconcile();
  const allowed = canUse(current?.rights, 'bank_reconcile', 'view') && canUse(current?.rights, 'bank_reconcile', 'confirm');
  const flags = useBankFlags(scope, allowed);
  const client = useQueryClient();
  const { org, actor, permissions } = scope;
  const f = flags.data;
  const enabled = allowed && !flags.isError && f?.enabled && f.canManage && f.aiEnabled && f.confirmEnabled && f.autoBill;
  useEffect(() => {
    if (!enabled) return;
    const s = { org, actor, permissions };
    return startReading(s, {
      linked: () => void client.invalidateQueries({ queryKey: ledgerRoot(s) }),
      denied: () => void client.invalidateQueries({ queryKey: flagKey(s), exact: true }),
    });
  }, [enabled, org, actor, permissions, client]);
  return null;
}
