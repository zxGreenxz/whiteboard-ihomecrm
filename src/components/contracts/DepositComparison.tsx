import { useCallback, useState } from 'react';
import { useOrganization } from '@/contexts/OrganizationContext';
import { useContractLifecycle } from '@/hooks/useContractLifecycle';
import { useAccounts } from '@/hooks/useAccounts';
import { useIsCompanyOwner } from '@/hooks/useIsCompanyOwner';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { useDepositCommitment } from '@/hooks/useDepositCommitment';
import { canUse } from '@/lib/permissionPages';
import { vnTodayISO } from '@/lib/vnDate';
import type { ContractWithRelations } from '@/types/contract';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

const money = (n: number) => n.toLocaleString('vi-VN') + 'đ';
export const excessDeposit = (c: ContractWithRelations) => Number(c.deposit_paid ?? 0) > Number(c.total_deposit ?? 0);

// Bảng hợp đồng giữ bản lúc mở. Chỉ thay bằng bản vừa đọc của cùng hợp đồng,
// không để một bản cũ trong hộp che khuất cập nhật mới của trang chi tiết.
export function useComparedContract(original: ContractWithRelations) {
  const [fresh, setFresh] = useState<ContractWithRelations | null>(null);
  const [saving, setSaving] = useState(false);
  const refresh = useCallback((next: ContractWithRelations) => setFresh(next), []);
  const contract = fresh?.id === original.id && fresh.updated_at && original.updated_at &&
    Date.parse(fresh.updated_at) >= Date.parse(original.updated_at) ? fresh : original;
  return { contract, saving, refresh, setSaving };
}

type Props = ReturnType<typeof useComparedContract> & { returned: boolean; disabled?: boolean; supportAmount?: number };

export function DepositComparison(props: Props) {
  if (Number(props.contract.deposit_paid ?? 0) === Number(props.contract.total_deposit ?? 0)) return null;
  return <Comparison key={props.contract.id} {...props} />;
}

function Comparison({ contract, returned, disabled, saving, refresh, setSaving, supportAmount = 0 }: Props) {
  const { selectedOrganizationId } = useOrganization();
  const lifecycle = useContractLifecycle({
    organizationId: selectedOrganizationId, roomId: contract.room_id, targetContractId: contract.id,
    subject: { kind: 'movement' }, businessDate: vnTodayISO(),
  });
  const deposit = lifecycle.data?.target?.deposit;
  // Số trên hợp đồng có thể còn cộng cả phiếu đã duyệt nhưng bút toán đã đảo.
  // Hiện riêng lý do bị loại, không cộng lần nữa và không giấu chứng cứ.
  const evidence = deposit && [
    ...deposit.evidence.map(row => ({ ...row, excludeReason: null })),
    ...(deposit.excluded ?? []).map(row => ({ ...row, date: row.voucherDate })),
  ];
  const internal = (row: NonNullable<typeof evidence>[number]) =>
    row.bucket === 'RECOGNIZED_HISTORICAL' || ('isVirtual' in row && row.isVirtual);
  const accounts = useAccounts({ history: true });
  const owner = useIsCompanyOwner();
  const permissions = useMyPermissions();
  const canEdit = returned ? owner.data === true : canUse(permissions.data, 'contracts', 'edit', contract.room?.building_id);
  const adjustment = useDepositCommitment(contract, refresh);
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const valid = /^\d+$/.test(amount) && Number.isSafeInteger(Number(amount)) && Number(amount) !== contract.total_deposit
    && reason.trim().length >= 5;
  const excess = excessDeposit(contract);
  const offset = returned && supportAmount > 0 && (contract.total_deposit ?? 0) - (contract.deposit_paid ?? 0) === supportAmount;
  const offerEdit = !offset && (returned || excess);
  async function apply() {
    if (!offerEdit || !canEdit || !valid || saving || disabled) return;
    setSaving(true);
    try {
      if (await adjustment.save(Number(amount), reason)) {
        setEditing(false); setAmount(''); setReason('');
      }
    } finally { setSaving(false); }
  }
  return <section aria-label="So tiền cọc" className="min-w-0 space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
    <h3 className="font-semibold">So tiền cọc</h3>
    <p>Cọc ghi trên hợp đồng <strong>{money(contract.total_deposit ?? 0)}</strong></p>
    <p>{offset ? 'Cọc còn lại' : 'Cọc đã thu'} <strong>{money(contract.deposit_paid ?? 0)}</strong></p>
    {offset ? <p>Đã cấn {money(supportAmount)} sang hợp đồng mới</p> : excess ? <>
      <p>Đã thu dôi {money((contract.deposit_paid ?? 0) - (contract.total_deposit ?? 0))}. Kiểm tra phiếu và mức cọc trước khi bỏ cọc.</p>
      {(!evidence?.length || evidence.some(row => !internal(row))) && <p>Phiếu cọc ghi trùng? <a className="font-medium text-sky-900 underline" target="_blank"
        rel="noopener noreferrer" href="/income-expense">Vào Thu chi</a>, tìm mã phiếu bên dưới rồi bấm Huỷ.</p>}
      {returned && <p className="font-medium">Huỷ phiếu xong thì không lùi được lần báo khách đi này nữa.</p>}
    </> : <p>Mới thu {money(contract.deposit_paid ?? 0)}, chỉ giữ hoặc trả được phần đã thu.</p>}
    {lifecycle.isLoading ? <p>Đang kiểm tra phiếu cọc…</p>
      : lifecycle.isError || !evidence ? <p role="alert">Chưa tải được phiếu cọc. <button type="button" onClick={() => void lifecycle.refetch()}>Thử lại</button></p>
      : <>
        {deposit?.hasUnreadLinkedVouchers && <p>Chưa đọc được hết phiếu cọc liên kết của hợp đồng này. Kiểm tra quyền xem phiếu.</p>}
        {accounts.isError && <p role="alert">Chưa tải được tên sổ. <button type="button" onClick={() => void accounts.refetch()}>Thử lại</button></p>}
        {!evidence.length && <p>Chưa thấy phiếu cọc để đối chiếu.</p>}
        {evidence.map(row => {
          const combinedTotal = row.direction === 'IN' && row.voucherTotal !== row.amount ? row.voucherTotal : null;
          const reversed = row.direction === 'IN' && (row.excludeReason === 'đã đảo bút toán'
            || ('verification' in row && row.verification === 'reversed'));
          return <div key={row.voucherId} className="break-words rounded bg-white p-2">
            <a className="block text-sky-900" target="_blank" rel="noopener noreferrer"
              href={'/income-expense/voucher/' + row.voucherId}>
              <span className="font-medium underline">Xem phiếu</span> · {row.code || 'Chưa rõ mã'} ·{' '}
              {row.date?.split('-').reverse().join('/') || 'Chưa rõ ngày'} ·{' '}
              {accounts.data?.find(a => a.id === row.accountId)?.name || 'Chưa rõ sổ'} ·{' '}
              {combinedTotal != null
                ? `cọc ${money(row.amount)} trong phiếu thu ${money(combinedTotal)}`
                : (row.direction === 'OUT' ? '−' : '') + money(row.amount)}
              {!reversed && row.excludeReason && <span className="block font-medium text-amber-900">
                Không tính vào cọc đã đối chiếu ({row.excludeReason === 'chưa ghi sổ' ? 'chưa vào sổ' : row.excludeReason})
              </span>}
              {row.bucket === 'RECOGNIZED_HISTORICAL' && ' (ghi nhận lịch sử)'}
            </a>
            {internal(row) && <p>Phiếu nội bộ, trang Thu chi không hiện. Bấm Xem phiếu.</p>}
            {combinedTotal != null && <p>Huỷ phiếu này là huỷ cả các khoản khác trong phiếu.</p>}
            {reversed && <p>Đang cộng trong Cọc đã thu, nhưng phiếu đã bị đảo trong sổ. Kiểm tra trước khi sửa mức cọc.</p>}
          </div>;
        })}
      </>}
    {offerEdit && canEdit && !editing && <Button type="button" size="sm" variant="outline" disabled={disabled || saving}
      onClick={() => setEditing(true)}>Sửa tiền cọc trên hợp đồng</Button>}
    {offerEdit && !canEdit && <p>{returned ? 'Chỉ chủ sửa được khi khách đã trả phòng.' : 'Nhờ người có quyền sửa hợp đồng kiểm tra mức cọc.'}</p>}
    {offerEdit && editing && canEdit && <div className="space-y-2">
      <label className="block">Mức cọc mới (đ)<Input inputMode="numeric" value={amount}
        onChange={event => setAmount(event.target.value)} disabled={saving || disabled} /></label>
      {amount && !/^\d+$/.test(amount) && <p>Nhập số nguyên từ 0 trở lên.</p>}
      {/^[0-9]+$/.test(amount) && <p>Mức mới {money(Number(amount))}. Số tiền đã thu giữ nguyên.</p>}
      <label className="block">Lý do điều chỉnh (ít nhất 5 ký tự)<Textarea value={reason} maxLength={2000}
        onChange={event => setReason(event.target.value)} disabled={saving || disabled} /></label>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={!valid || saving || disabled} onClick={() => void apply()}>Lưu mức cọc</Button>
        <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => setEditing(false)}>Đóng</Button>
      </div>
    </div>}
    {adjustment.error && <p role="alert">{adjustment.error} <button className="underline" type="button" onClick={() => void adjustment.reload()}>Tải lại</button></p>}
  </section>;
}
