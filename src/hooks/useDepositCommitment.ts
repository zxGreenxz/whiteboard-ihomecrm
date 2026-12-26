import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';
import type { ContractWithRelations } from '@/types/contract';
import { useContract } from '@/hooks/useContracts';

const receipt = z.object({
  id: z.string().guid(), total_deposit: z.number().int().nonnegative(),
  deposit_paid: z.number().nullable(), updated_at: z.string().datetime({ offset: true }),
});

type DepositChange = {
  p_contract_id: string; p_expected_updated_at: string; p_new_total: number; p_reason: string; p_key: string;
};

async function changeCommitment(args: DepositChange) {
  // S0 bỏ ép kiểu sau khi sinh lại kiểu RPC cho cả đoàn.
  const client = supabase as unknown as {
    rpc(name: 'adjust_contract_deposit_commitment_v1', values: DepositChange): PromiseLike<{
      data: unknown; error: { code: string } | null;
    }>;
  };
  const { data, error } = await client.rpc('adjust_contract_deposit_commitment_v1', args);
  if (error) {
    if (error.code === 'PT409') throw new Error('Vừa có người đổi hợp đồng. Tải lại để kiểm tra.');
    if (error.code === '42501') throw new Error('Bạn không có quyền sửa mức cọc này.');
    if (error.code === '55000') throw new Error('Hồ sơ không còn cho phép sửa tiền cọc. Tải lại để kiểm tra.');
    if (error.code === 'PGRST202') throw new Error('Chưa có chức năng sửa tiền cọc trên máy chủ. Vui lòng thử lại sau.');
    throw new Error('Chưa xác nhận được kết quả sửa tiền cọc. Tải lại để kiểm tra trước khi thử lại.');
  }
  const parsed = receipt.safeParse(data);
  if (!parsed.success || parsed.data.id !== args.p_contract_id || parsed.data.total_deposit !== args.p_new_total) {
    throw new Error('Chưa xác nhận được mức cọc vừa lưu. Tải lại để kiểm tra.');
  }
}

export function useDepositCommitment(contract: ContractWithRelations, onRefresh: (fresh: ContractWithRelations) => void) {
  const client = useQueryClient();
  const { refetch } = useContract(contract.id);
  const pending = useRef<{ intent: string; key: string } | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    const { data, isError } = await refetch();
    if (isError || !data || data.id !== contract.id || !data.updated_at || data.room_id !== contract.room_id ||
        data.status !== contract.status) {
      setError('Chưa cập nhật được hợp đồng. Đóng và mở lại để kiểm tra.');
      return false;
    }
    setError('');
    onRefresh(data);
    void client.invalidateQueries({ queryKey: ['contract-settlement', 'lifecycle'] });
    return true;
  }, [client, contract.id, contract.room_id, contract.status, onRefresh, refetch]);

  // Phiếu trùng mở trong thẻ Thu chi riêng để không mất bản đang điền.
  useEffect(() => {
    const handleFocus = () => { void reload(); };
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, [reload]);

  const save = async (total: number, reason: string) => {
    if (!contract.updated_at) { setError('Chưa đọc được phiên bản hợp đồng. Tải lại để kiểm tra.'); return false; }
    const args = { p_contract_id: contract.id, p_expected_updated_at: contract.updated_at,
      p_new_total: total, p_reason: reason.trim() };
    const intent = JSON.stringify(args);
    if (pending.current?.intent !== intent) pending.current = { intent, key: crypto.randomUUID() };
    setError('');
    try {
      await changeCommitment({ ...args, p_key: pending.current.key });
      await Promise.all([
        client.invalidateQueries({ queryKey: ['contracts'], refetchType: 'none' }),
        client.invalidateQueries({ queryKey: ['contract-exit-early-terms'] }),
      ]);
      if (!await reload()) return false;
      pending.current = null;
      void client.invalidateQueries({ queryKey: ['contracts'] });
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Chưa xác nhận được mức cọc. Tải lại để kiểm tra.');
      return false;
    }
  };
  return { save, reload, error };
}
