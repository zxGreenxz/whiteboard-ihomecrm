// Bảng lương — UI primitives (port từ Claude Design kit common.jsx).
import React, { useState, useEffect, useRef } from "react";

const prefersReduced =
  typeof window !== "undefined" && window.matchMedia
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;

// count-up tới target
export function useCountUp(target: number, deps?: any[]): number {
  const [val, setVal] = useState(prefersReduced ? target : 0);
  const ref = useRef(prefersReduced ? target : 0);
  const set = (v: number) => { ref.current = v; setVal(v); };
  useEffect(() => {
    if (prefersReduced) { set(target); return; }
    let raf = 0;
    let start: number | undefined;
    let done = false;
    const from = ref.current;
    const dur = 900;
    const step = (t: number) => {
      if (done) return;
      if (!start) start = t;
      const p = Math.min((t - start) / dur, 1);
      const e = 1 - Math.pow(1 - p, 3);
      set(from + (target - from) * e);
      if (p < 1) raf = requestAnimationFrame(step);
      else { done = true; set(target); }
    };
    raf = requestAnimationFrame(step);
    const fb = setTimeout(() => { if (!done) { done = true; set(target); } }, dur + 160);
    return () => { cancelAnimationFrame(raf); clearTimeout(fb); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps || [target]);
  return val;
}

export function Modal({ onClose, children, wide }: { onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="sal-modalback" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className={"sal-modal" + (wide ? " sal-modal--wide" : "")}>{children}</div>
    </div>
  );
}

export function tint(tone: string): React.CSSProperties {
  return { background: `hsl(var(--status-${tone}-bg))`, color: `hsl(var(--status-${tone}-fg))` };
}
