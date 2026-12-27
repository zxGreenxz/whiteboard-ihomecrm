/** Chỉ quay theo lịch sử khi mở từ chính ứng dụng. Link gửi riêng có thể mở trong tab mới. */
export function roomDetailLink(id: string, origin: 'list' | 'search') {
  return { to: '/apartments/' + encodeURIComponent(id), state: { roomOrigin: origin } };
}
