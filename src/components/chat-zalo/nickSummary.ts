import type { ZaloAccount } from './types';

/** Tình trạng các nick, tô màu chấm tròn cạnh dòng chữ. */
export const NICK_TONE = { ok: '#1f7a52', warn: '#d97706', bad: '#d6453f' } as const;

/**
 * Dòng nhỏ dưới chữ «Chat Zalo»: mấy nick đang nối, đang xem mấy nick. Nick đã ngắt hẳn không tính vào tổng. Chương trình
 * giữ phiên Zalo dừng thì mọi nick cá nhân đều không nhận được tin, dù bảng tài khoản còn ghi «đang nối».
 */
export function nickSummary(accounts: readonly ZaloAccount[], selectedIds: readonly string[], workerOffline = false): { text: string; color: string } {
  const nicks = accounts.filter(account => account.status !== 'disconnected');
  if (!nicks.length) return { text: 'Chưa nối nick nào', color: NICK_TONE.bad };
  const live = nicks.filter(account => account.status === 'connected' && !(workerOffline && account.kind === 'personal')).length;
  const shown = nicks.filter(account => selectedIds.includes(account.id)).length;
  const color = !live ? NICK_TONE.bad : live < nicks.length ? NICK_TONE.warn : NICK_TONE.ok;
  if (!live) return { text: 'Mất kết nối', color };
  if (shown < nicks.length) return { text: `Đang xem ${shown}/${nicks.length} nick`, color };
  return { text: live < nicks.length ? `${live}/${nicks.length} nick đang nối` : `${live} nick đang nối`, color };
}
