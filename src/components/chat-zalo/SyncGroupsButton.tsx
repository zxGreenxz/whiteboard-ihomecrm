import { RefreshCw } from 'lucide-react';
import { useSyncZaloGroups, useZaloOrgId } from '@/hooks/useZaloChat';
import type { ZaloAccount } from './types';
import Ic from './ui/Ic';

interface Props {
  account: ZaloAccount;
  /** Là một dòng việc trong bảng của nick. Bỏ trống là nút chữ đứng dưới danh sách chọn người. */
  row?: boolean;
}

/** Lấy lại danh bạ, nhóm và nhãn của một nick. Cả ba về cùng một lượt vì nhãn có thể chứa nhóm mới vào. */
export default function SyncGroupsButton({ account, row }: Props) {
  const org = useZaloOrgId();
  const sync = useSyncZaloGroups(account);
  const online = account.kind === 'personal' && account.status === 'connected';
  const props = {
    disabled: !org || !online || sync.isPending, 'aria-busy': sync.isPending, onClick: () => sync.mutate(),
    title: online ? undefined : 'Nối nick này trước rồi mới đồng bộ được',
  };
  const spin = sync.isPending ? 'xoay' : undefined;
  if (row) {
    return (
      <button type="button" className="viec" {...props}>
        <Ic icon={RefreshCw} className={spin} />
        <span className="gi">{sync.isPending ? 'Đang đồng bộ nhóm và nhãn' : 'Đồng bộ nhóm và nhãn'}</span>
        {!online && <span className="phu">Cần nối nick trước</span>}
      </button>
    );
  }
  return (
    <button type="button" className="nut chu day" style={{ marginTop: 8 }} {...props}>
      <Ic icon={RefreshCw} size="sm" className={spin} />{sync.isPending ? 'Đang đồng bộ nhóm từ Zalo' : 'Đồng bộ nhóm từ Zalo'}
    </button>
  );
}
