export const DA_BAT_MAY = 'recommened.calltime';

/** Chữ dùng chung cho worker (preview) và web (cả thẻ cũ chỉ có action). */
export function chuCuocGoi(card) {
  if (card?.action === 'recommened.misscall') return 'Cuộc gọi nhỡ';
  if (card?.action !== DA_BAT_MAY) return null;
  const seconds = card.durationSeconds;
  if (!Number.isSafeInteger(seconds) || seconds < 0) return 'Cuộc gọi đã bắt máy · Chưa có thời lượng';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const duration = [
    hours > 0 && `${hours} giờ`,
    seconds >= 60 && `${minutes} phút`,
    `${seconds % 60} giây`,
  ].filter(Boolean).join(' ');
  return `Cuộc gọi đã bắt máy · ${duration}`;
}
