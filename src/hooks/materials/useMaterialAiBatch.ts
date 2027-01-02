import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useOrganization } from '@/contexts/OrganizationContext';
import { materialAiKey } from '@/lib/materials/aiRead';
import { MaterialAiReadError, readMaterialVoucher } from '@/lib/materials/aiVoucher';
import type { FlowVoucher, MaterialMatchData } from '@/types/materialFlow';
import { refreshMaterialFlow } from './useMaterialFlow';

interface Progress {
  running: boolean;
  done: number;
  total: number;
  failed: number;
  error: string | null;
}

export interface MaterialAiBatch extends Progress {
  start: (vouchers: readonly FlowVoucher[], data: MaterialMatchData) => void;
  stop: () => void;
}

const idle: Progress = { running: false, done: 0, total: 0, failed: 0, error: null };

interface Batch {
  organizationId: string;
  stopped: boolean;
  progress: Progress;
}

async function readNext(batch: Batch, voucher: FlowVoucher, data: MaterialMatchData): Promise<void> {
  try {
    const read = await readMaterialVoucher(voucher, data, batch.organizationId);
    if (!await read.savePromise) batch.progress.failed += 1;
  } catch (error) {
    batch.progress.failed += 1;
    if (error instanceof MaterialAiReadError) {
      if (error.off || error.kind === 'daily_cap') batch.stopped = true;
      if (error.kind === 'daily_cap') batch.progress.error = error.message;
    }
  }
  batch.progress.done += 1;
}

export function useMaterialAiBatch(): MaterialAiBatch {
  const { selectedOrganizationId } = useOrganization();
  const queryClient = useQueryClient();
  const active = useRef<Batch | null>(null);
  const slots = useRef([Promise.resolve(), Promise.resolve()]);
  const [state, setState] = useState<{ organizationId: string; progress: Progress } | null>(null);

  const publish = useCallback((batch: Batch) => {
    if (active.current === batch) setState({ organizationId: batch.organizationId, progress: { ...batch.progress } });
  }, []);

  useEffect(() => () => {
    if (active.current) active.current.stopped = true;
    active.current = null;
    setState(null);
  }, [selectedOrganizationId]);

  const start = useCallback((vouchers: readonly FlowVoucher[], data: MaterialMatchData) => {
    if (!selectedOrganizationId || active.current?.progress.running) return;
    const pending = vouchers.filter(voucher => voucher.review?.state !== 'SKIP'
      && !(voucher.review?.ai && voucher.review.ai_key === materialAiKey(voucher)));
    const batch: Batch = {
      organizationId: selectedOrganizationId, stopped: false,
      progress: { ...idle, running: true, total: pending.length },
    };
    active.current = batch;
    publish(batch);
    let cursor = 0;
    const worker = async () => {
      while (!batch.stopped && cursor < pending.length) {
        const voucher = pending[cursor++];
        if (!voucher) return;
        await readNext(batch, voucher, data);
        publish(batch);
      }
    };
    // Bấm đọc lại ngay sau khi dừng vẫn chỉ có hai phiếu đang đọc hoặc lưu.
    slots.current = slots.current.map(slot => slot.then(worker));
    void Promise.all(slots.current).then(() => {
      if (active.current !== batch) return;
      batch.progress.running = false;
      publish(batch);
      refreshMaterialFlow(queryClient);
    });
  }, [publish, queryClient, selectedOrganizationId]);

  const stop = useCallback(() => {
    const batch = active.current;
    if (!batch?.progress.running) return;
    batch.stopped = true;
    batch.progress.running = false;
    publish(batch);
  }, [publish]);

  const progress = state?.organizationId === selectedOrganizationId ? state.progress : idle;
  return { ...progress, start, stop };
}
