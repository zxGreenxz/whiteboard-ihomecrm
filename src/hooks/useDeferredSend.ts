// Gửi chậm vài giây để có nút «Hoàn tác» khi máy chủ không cho quyết lại (vd decide_job_postpone_v1 trả PT409 cho lần
// thứ hai). Bấm ⇒ hẹn gửi; Hoàn tác trong lúc chờ ⇒ huỷ hẹn, không gọi máy chủ. Rời màn (gỡ component) hoặc đóng / ẩn
// trang ⇒ gửi ngay mọi hẹn còn lại, không để mất quyết định.
import { useCallback, useEffect, useRef, useState } from "react";

export const UNDO_DELAY_MS = 5000;

export function useDeferredSend<T>(send: (item: T) => void, delayMs = UNDO_DELAY_MS) {
  const sendRef = useRef(send);
  sendRef.current = send;
  const pending = useRef(new Map<string, { item: T; timer: ReturnType<typeof setTimeout> }>());
  const [waiting, setWaiting] = useState<readonly string[]>([]);
  const mounted = useRef(true);

  const sync = () => {
    if (mounted.current) setWaiting([...pending.current.keys()]);
  };
  const fire = useCallback((key: string) => {
    const entry = pending.current.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.current.delete(key);
    sync();
    sendRef.current(entry.item);
  }, []);

  const schedule = useCallback(
    (key: string, item: T) => {
      const old = pending.current.get(key);
      if (old) clearTimeout(old.timer);
      pending.current.set(key, { item, timer: setTimeout(() => fire(key), delayMs) });
      sync();
    },
    [delayMs, fire],
  );

  const undo = useCallback((key: string) => {
    const entry = pending.current.get(key);
    if (!entry) return false;
    clearTimeout(entry.timer);
    pending.current.delete(key);
    sync();
    return true;
  }, []);

  useEffect(() => {
    mounted.current = true;
    const flushAll = () => {
      for (const key of [...pending.current.keys()]) fire(key);
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") flushAll();
    };
    window.addEventListener("pagehide", flushAll);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", flushAll);
      document.removeEventListener("visibilitychange", onHide);
      mounted.current = false;
      flushAll();
    };
  }, [fire]);

  return { schedule, undo, waiting };
}
