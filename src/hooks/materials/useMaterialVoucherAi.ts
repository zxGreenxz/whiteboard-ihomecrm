import type { FlowVoucher, MaterialAiReading, MaterialMatchData } from '@/types/materialFlow';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useOrganization } from '@/contexts/OrganizationContext';
import {
  clearVoucherAi, isVoucherAiForced, readMaterialVoucher, setVoucherAiState, subscribeVoucherAi,
  usefulWithoutImage, voucherAiCacheKey, voucherAiSnapshot, voucherAiState,
} from '@/lib/materials/aiVoucher';
export { useMaterialAiBatch, type MaterialAiBatch } from './useMaterialAiBatch';

export interface MaterialVoucherAi {
  status: 'idle' | 'reading' | 'cached' | 'done' | 'failed' | 'off';
  reading: MaterialAiReading | null;
  error: string | null;
  retry: () => void;
}

const emptySnapshot = () => null;

export function useMaterialVoucherAi(
  voucher: FlowVoucher | null,
  data: MaterialMatchData | undefined,
  options: { enabled?: boolean } = {},
): MaterialVoucherAi {
  const { selectedOrganizationId } = useOrganization();
  const enabled = options.enabled !== false && !!selectedOrganizationId;
  const key = enabled && voucher && data ? voucherAiCacheKey(voucher, selectedOrganizationId) : null;
  const subscribe = useCallback((listener: () => void) => subscribeVoucherAi(key, listener), [key]);
  const external = useSyncExternalStore(
    subscribe,
    () => voucherAiSnapshot(key, voucher),
    emptySnapshot,
  );
  const retry = useCallback(() => {
    if (key) clearVoucherAi(key);
  }, [key]);
  useEffect(() => {
    if (!key || !voucher || !data || external || voucherAiState(key)) return;
    if (!isVoucherAiForced(key) && !voucher.attachments?.length && usefulWithoutImage(voucher, data)) {
      setVoucherAiState(key, { status: 'off', result: null, error: null });
      return;
    }
    void readMaterialVoucher(voucher, data, selectedOrganizationId).catch(() => {
      // Lỗi đã nằm trong trạng thái chung, mọi nơi đang mở phiếu đều thấy.
    });
  }, [data, external, key, selectedOrganizationId, voucher]);

  if (!key || !external) {
    return { status: !enabled && voucher && data ? 'off' : 'idle', reading: null, error: null, retry };
  }
  const status = voucherAiState(key) ? external.status : 'cached';
  return { status, reading: external.result?.reading ?? null, error: external.error, retry };
}
