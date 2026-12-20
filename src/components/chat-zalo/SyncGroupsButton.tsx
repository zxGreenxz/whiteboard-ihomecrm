import { RefreshCw, Tags } from 'lucide-react';
import { useSyncZaloGroups, useZaloOrgId } from '@/hooks/useZaloChat';
import type { ZaloAccount } from './types';

export default function SyncGroupsButton({ account, showLabels = false }: { account: ZaloAccount; showLabels?: boolean }) {
  const org = useZaloOrgId();
  const sync = useSyncZaloGroups(account);
  const online = account.kind === 'personal' && account.status === 'connected';
  // Both entry points refresh one account directory. A label may contain a newly joined group.
  const props = {
    className: 'inline-flex min-h-9 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-50',
    title: online ? `Cập nhật danh bạ, nhóm và nhãn của ${account.name}` : 'Kết nối nick Zalo để đồng bộ',
    disabled: !org || !online || sync.isPending,
    onClick: () => sync.mutate(),
  };
  return <div className="flex flex-wrap items-center" aria-busy={sync.isPending}>
    <button type="button" {...props}>
      <RefreshCw size={13} className={sync.isPending ? 'animate-spin' : undefined} />
      {sync.isPending ? 'Đang đồng bộ…' : 'Đồng bộ nhóm'}
    </button>
    {showLabels && <button type="button" {...props}>
      <Tags size={13} /> Đồng bộ nhãn
    </button>}
  </div>;
}
