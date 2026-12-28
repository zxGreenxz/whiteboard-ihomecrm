import type { ExitKind } from './contractExitCases';

export const EXIT_KIND_LABELS: Record<ExitKind, string> = {
  NATURAL_EXPIRY: 'Hết hạn hợp đồng',
  EARLY_RETURN: 'Trả phòng trước hạn',
  FORFEIT: 'Bỏ cọc',
};
