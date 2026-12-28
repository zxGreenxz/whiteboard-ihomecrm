// Điện thoại: nút quay lại (hoặc vuốt mép màn) chỉ đóng lớp nổi trên cùng, không văng khỏi trang. Mỗi lớp đang mở là một nấc
// trong lịch sử trình duyệt. Không thêm bớt nấc theo từng lần mở, đóng mà so số lớp với số nấc sau khi vẽ xong, nên đóng menu
// rồi mở ngay hộp khác trong cùng một cú chạm cũng không lệch.
import { useEffect, useLayoutEffect, useRef } from 'react';

const KEY = 'czLevels';
/** Trình duyệt lùi xong mà không báo (hiếm) thì sau chừng này coi như đã lùi. Máy yếu có lúc báo muộn, chờ ít quá thì cuộc vừa mở bị lùi mất. */
export const STUCK_MS = 2000;

const levels: { close: () => void }[] = [];
/** Chỉ trang Chat Zalo trên điện thoại mới giữ lịch sử; hộp mở lẻ ở nơi khác thì không đụng tới. */
let hosted = false;
/** Đang tự lùi, lượt báo sắp tới không phải do người dùng bấm. */
let going = false;
let afterGoing: (() => void) | undefined;
let settling: number | undefined;
let stuck: number | undefined;

function inHistory(): number {
  const state: unknown = window.history.state;
  const value = typeof state === 'object' && state !== null && KEY in state ? (state as Record<string, unknown>)[KEY] : 0;
  return typeof value === 'number' ? value : 0;
}

function settle(): void {
  if (!hosted || going) return;
  const have = inHistory();
  // Giữ nguyên phần react-router ghi trong history.state; chỉ thêm khoá của trang.
  for (let level = have + 1; level <= levels.length; level += 1) window.history.pushState({ ...(window.history.state as object | null), [KEY]: level }, '');
  if (levels.length < have) { expectPop(); window.history.go(levels.length - have); }
}
function settleSoon(): void {
  window.clearTimeout(settling);
  settling = window.setTimeout(settle, 0);
}
function arrived(): void {
  going = false;
  window.clearTimeout(stuck);
  const next = afterGoing;
  afterGoing = undefined;
  next?.();
  settleSoon();
}
function expectPop(): void {
  going = true;
  window.clearTimeout(stuck);
  stuck = window.setTimeout(arrived, STUCK_MS);
}
function onPop(): void {
  if (going) { arrived(); return; }
  // Đóng từ trên xuống. Lớp đang gửi dở hoặc còn phải hỏi lại thì vẫn mở, lượt so sau đó dựng lại nấc cho nó.
  levels.slice(inHistory()).reverse().forEach(level => level.close());
  settleSoon();
}

/** Trang gọi một lần để nút quay lại hiểu các lớp nổi. */
export function useBackLevels(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    hosted = true;
    window.addEventListener('popstate', onPop);
    settleSoon(); // quay lại trang từ nơi khác: nấc cũ của lớp đã đóng thì bỏ
    return () => {
      hosted = false;
      going = false;
      afterGoing = undefined;
      window.clearTimeout(settling);
      window.clearTimeout(stuck);
      window.removeEventListener('popstate', onPop);
    };
  }, [enabled]);
}

/** Một lớp nổi đang mở trên điện thoại. */
export function useBackLevel(active: boolean, close: () => void): void {
  const latest = useRef(close);
  useLayoutEffect(() => { latest.current = close; });
  useLayoutEffect(() => {
    if (!active) return;
    const level = { close: () => latest.current() };
    levels.push(level);
    settleSoon();
    return () => { levels.splice(levels.indexOf(level), 1); settleSoon(); };
  }, [active]);
}

/**
 * Đổi màn từ trong một lớp nổi (ví dụ bấm «Mở chat» ở kết quả gửi). Bỏ nấc của lớp đó trước, không thì màn mới chỉ thay được nấc
 * của lớp và bấm quay lại sẽ hiện ra màn cũ nằm dưới. Lớp nào vẫn còn mở thì lượt so sau dựng lại nấc cho nó. `dropViews` là số
 * màn của trang cũng phải bỏ trước khi đổi.
 */
export function changeView(change: () => void, dropViews = 0): void {
  if (going) { afterGoing = () => changeView(change, dropViews); return; }
  const steps = hosted ? inHistory() + dropViews : 0;
  if (!steps) { change(); return; }
  afterGoing = change;
  expectPop();
  window.history.go(-steps);
}

/** Lùi về màn trước của trang, bỏ luôn nấc của lớp nổi đang đóng dở (ví dụ menu vừa bấm chính việc này). */
export function backOneView(navigate: (steps: number) => void): void {
  if (!hosted) { navigate(-1); return; }
  if (going) { afterGoing = () => backOneView(navigate); return; }
  expectPop();
  navigate(-1 - inHistory());
}
