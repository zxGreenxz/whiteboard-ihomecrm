// Mở một màn đi qua bốn cửa nối tiếp (công ty, phiên, quyền, mã trang), mỗi cửa gắn khung chờ của riêng nó. Đồng hồ đặt ở
// đây để cả chuỗi chung một mốc: lớp sau không đếm lại 0,3 giây (đếm lại là chỗ màn trắng xen giữa hai khung).
let waitingSince = 0;
let mounted = 0;
let leftAt = Number.NEGATIVE_INFINITY;
/** Lớp sau gắn vào chậm hơn chừng này thì coi là một lần chờ khác. */
const SAME_WAIT_MS = 100;

/**
 * Đặt làm `ref` của khối bọc mang lớp `ld-page`: ghi khoảng cả chuỗi đã chờ, index.css tự trừ vào độ trễ.
 * Dùng ref để tính lúc GẮN vào trang chứ không lúc vẽ: React giữ một khung chờ vừa vẽ lại tới 0,5 giây rồi mới cho hiện.
 */
export function sharedWait(frame: HTMLElement | null): void {
  const now = performance.now();
  if (!frame) {
    mounted -= 1;
    leftAt = now;
    return;
  }
  if (mounted === 0 && now - leftAt > SAME_WAIT_MS) waitingSince = now;
  mounted += 1;
  frame.style.setProperty('--ld-waited', `${Math.round(now - waitingSince)}ms`);
}
