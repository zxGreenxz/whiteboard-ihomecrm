// Lối bấm nhanh Chi / Hoàn tác / Huỷ cho các màn ngoài trang Thu chi: gọi `chi(phieu)`, `hoanTac(phieu)` hoặc
// `huy(phieu)`, vẽ `hop` ở đâu đó trong màn.
import { Suspense, useCallback, useMemo, useState, type ReactNode } from 'react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { lazyWithRetry } from '@/lib/lazyWithRetry';
import type { ViecPhieu } from './HopPhieu';

const HopPhieu = lazyWithRetry(() => import('./HopPhieu'));

export interface PhieuCanMo {
  id: string;
  /** Công ty của phiếu nếu đã biết: chỉ để đọc phiếu nhanh hơn. */
  organizationId?: string | null;
}

export interface HopPhieuNhanh {
  /** Mở hộp Chi của phiếu: đúng hộp ở trang Thu chi. */
  chi: (phieu: PhieuCanMo) => void;
  /** Mở hộp Hoàn tác: phiếu Đã chi về lại Chưa chi, tiền về sổ. */
  hoanTac: (phieu: PhieuCanMo) => void;
  /** Mở hộp Huỷ của phiếu: đúng hộp ở trang Thu chi. */
  huy: (phieu: PhieuCanMo) => void;
  /** Vẽ trong màn gọi. null khi không có hộp nào mở. */
  hop: ReactNode;
}

/** `onChanged`: gọi sau mỗi lần đã ghi, cho màn có số riêng. Danh sách tiền chung đã tự làm mới. */
export function useHopPhieu(onChanged?: () => void): HopPhieuNhanh {
  const [mo, setMo] = useState<{ viec: ViecPhieu; phieu: PhieuCanMo } | null>(null);
  const chi = useCallback((phieu: PhieuCanMo) => setMo({ viec: 'CHI', phieu }), []);
  const hoanTac = useCallback((phieu: PhieuCanMo) => setMo({ viec: 'HOAN_TAC', phieu }), []);
  const huy = useCallback((phieu: PhieuCanMo) => setMo({ viec: 'HUY', phieu }), []);
  const dong = useCallback(() => setMo(null), []);
  return useMemo(() => ({
    chi, hoanTac, huy,
    hop: mo && (
      <Suspense fallback={
        <Dialog open onOpenChange={next => { if (!next) dong(); }}>
          <DialogContent aria-describedby={undefined}><DialogTitle>Đang mở phiếu…</DialogTitle></DialogContent>
        </Dialog>
      }>
        <HopPhieu key={`${mo.viec}:${mo.phieu.id}`} viec={mo.viec} voucherId={mo.phieu.id} organizationId={mo.phieu.organizationId} onChanged={onChanged} onClose={dong} />
      </Suspense>
    ),
  }), [chi, hoanTac, huy, dong, mo, onChanged]);
}
