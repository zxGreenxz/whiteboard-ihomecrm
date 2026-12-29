import type { Scope } from './queries';
import type { BillState } from './automatic';
import type { BillClock } from './billTime';

// Chỉ giữ trạng thái trong phiên web. Không lưu nội dung hoặc URL ảnh trong cache truy vấn.
type Listener = (id: string, state: BillState, clock?: BillClock) => void;
type Wake = (ids: string[]) => void;
type Run = { wake?: Wake; listeners: Map<Listener, string[]> };
const jobs = new Map<string, Run>();
const key = (s: Scope) => [s.org, s.actor, s.permissions].join(':');

function job(s: Scope): Run {
  const k = key(s);
  if (!jobs.has(k)) jobs.set(k, { listeners: new Map() });
  return jobs.get(k)!;
}

function forget(s: Scope, run: Run) {
  if (!run.wake && !run.listeners.size && jobs.get(key(s)) === run) jobs.delete(key(s));
}

export function listenBills(s: Scope, ids: string[], listener: Listener) {
  if (!ids.length) return;
  const run = job(s);
  run.listeners.set(listener, ids);
  run.wake?.(ids);
  return () => { run.listeners.delete(listener); forget(s, run); };
}

export function registerBills(s: Scope, wake: Wake) {
  const run = job(s);
  run.wake = wake;
  if (run.listeners.size) wake([...run.listeners.values()].flat());
  return {
    emit: (id: string, state: BillState, clock?: BillClock) => {
      if (run.wake === wake) run.listeners.forEach((ids, f) => {
        if (!ids.includes(id)) return;
        if (clock) f(id, state, clock);
        else f(id, state);
      });
    },
    stop: () => {
      if (run.wake === wake) delete run.wake;
      forget(s, run);
    },
  };
}
