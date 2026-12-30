// Gom mọi nguồn dò của màn Chốt lợi nhuận thành việc và trạng thái của từng nhà. Trong lúc tải lại vẫn giữ kết quả của lần dò
// trước để danh sách không nháy, nhưng `checking` bật nên không ai chốt được trên kết quả cũ.
import { useEffect, useMemo, useState } from 'react';
import { useProfitCloseMarks } from '@/hooks/useProfitCloseMarks';
import { useProfitLockChecks } from '@/hooks/useProfitLockChecks';
import type { ProfitClosePreview, ProfitClosePreviewRow } from '@/hooks/useShareholderProfit';
import { describeTotalGroupExpansion, expandTotalGroupSelection, type TotalGroupPeerMap } from '@/lib/profitClose';
import { closeHouseState, closeTasksOf, withMarks, type CloseHouseState, type MarkedTask } from '@/lib/profitCloseTasks';
import { closeReviewIssues, type ProfitReviewIssue } from '@/lib/profitLockPrecheck';

type ReviewRow = Pick<ProfitClosePreviewRow, 'building_id' | 'building_name' | 'shareholder_percent_total' | 'house_pool_amount'
  | 'house_pool_percent' | 'is_stale'> & {
  revenue: number | null; expense: number | null; current_snapshot: { status: string } | null;
};

export interface CloseHouse {
  id: string;
  name: string;
  locked: boolean;
  tasks: MarkedTask[];
  /** Dòng dò trước khi gom việc. Không cộng với số phiếu bị chặn. */
  reviewCount: number;
  incompleteFees: string[];
  state: CloseHouseState;
  /** Các nhà ghi cùng một lượt: chính nó và nhà chung nhóm lương đang hiện. */
  scope: string[];
  mateNames: string[];
}

const NO_HOUSES: ReadonlyMap<string, CloseHouse> = new Map();
const isLocked = (row: ReviewRow) => row.current_snapshot?.status === 'LOCKED';

/** Nhóm lương phải chốt cùng lúc. Nêu rõ nhà nào đang làm cả nhóm chưa chốt được. */
export function closeGroupMessage(
  ids: readonly string[], rows: readonly ReviewRow[], peers: TotalGroupPeerMap, preview: ProfitClosePreview | undefined,
): string {
  const { added } = expandTotalGroupSelection(ids, peers);
  const known = new Map(rows.map(r => [r.building_id, r]));
  const hidden = added.filter(id => !known.has(id));
  const locked = added.filter(id => known.has(id) && isLocked(known.get(id)!));
  const blocking = hidden.length ? hidden : ids.some(id => known.has(id) && !isLocked(known.get(id)!)) ? locked : [];
  if (!blocking.length) return '';
  const group = describeTotalGroupExpansion(ids, blocking, peers);
  const rule = group?.ruleLabels ? ` “${group.ruleLabels}”` : '';
  const managed = (preview?.settlement_buildings ?? []).filter(r => hidden.includes(r.building_id));
  if (managed.length) return `Nhóm lương${rule} gồm cả nhà vận hành hộ ${managed.map(r => r.building_name).join(', ')}. Tách quy tắc lương trong Cổ đông & tỷ lệ trước khi chốt.`;
  if (!hidden.length) {
    const names = locked.map(id => known.get(id)!.building_name).join(', ');
    return `${names} chung nhóm lương${rule} và đã chốt rồi. Mở khoá ${names}, rồi chốt cả nhóm cùng lúc.`;
  }
  const names = (preview?.rows ?? []).filter(r => hidden.includes(r.building_id)).map(r => r.building_name).join(', ');
  return `Nhóm lương${rule} còn thiếu ${names || group?.peerNames || 'nhà cùng nhóm'}. Mở bộ lọc Tất cả toà nhà để chốt cả nhóm cùng lúc.`;
}

export function useProfitCloseReview({ organizationId, period, rows, preview, peers, peerAccessDenied, enabled }: {
  organizationId: string;
  period: string;
  /** Mọi nhà đang hiện, đã chốt lẫn chưa chốt. */
  rows: readonly ReviewRow[];
  preview: ProfitClosePreview | undefined;
  peers: TotalGroupPeerMap;
  peerAccessDenied: boolean;
  enabled: boolean;
}) {
  const targetBuildingIds = useMemo(() => enabled ? rows.map(r => r.building_id) : [], [enabled, rows]);
  const checks = useProfitLockChecks({
    organizationId, period, targetBuildingIds, recurringExpenses: preview?.recurring_expenses, enabled,
  });
  const { query: marks, mutation } = useProfitCloseMarks(organizationId, period, enabled);
  const active = enabled && targetBuildingIds.length > 0;
  const ready = active && !checks.isLoading && (checks.isError || !!checks.checks);

  // Kết quả dò là mảng mới sau mỗi lần vẽ. So bằng chuỗi để danh sách việc chỉ dựng lại khi nội dung đổi.
  const scopeKey = `${organizationId}:${period}`;
  const live = ready ? JSON.stringify([scopeKey, closeReviewIssues(rows, checks.checks, checks.rows, checks.issues, checks.unreadableIds), checks.errors ?? []]) : '';
  const [last, setLast] = useState('');
  useEffect(() => { if (live) setLast(live); }, [live]);
  const shown = live || last;
  const found = useMemo(() => {
    if (!shown) return null;
    const [key, issues, errors] = JSON.parse(shown) as [string, ProfitReviewIssue[], string[]];
    return key === scopeKey ? { issues, errors } : null;
  }, [shown, scopeKey]);

  const errors = [...(found?.errors ?? [])];
  if (active && checks.isError && !errors.length) errors.push('Chưa đối chiếu được chi cố định và số thu chi.');
  if (active && peerAccessDenied) errors.push('Chưa có quyền xem nhóm lương. Máy chủ sẽ kiểm tra lại nhóm khi chốt.');
  const incomplete = errors.length > 0;
  const firstCheck = !found || (!marks.data && !marks.isError);

  const houses = useMemo(() => {
    if (!active) return NO_HOUSES;
    const tasks = new Map(rows.map(row => {
      const id = row.building_id;
      const issues = found?.issues.filter(i => i.buildingId === id) ?? [];
      const salaryScope = expandTotalGroupSelection([id], peers).buildingIds;
      const items = closeTasksOf({
        period, issues, salaryScope,
        blockers: (preview?.blocking_vouchers ?? []).filter(v => v.building_id === id),
        groupMessage: isLocked(row) ? '' : closeGroupMessage([id], rows, peers, preview),
      });
      return [id, {
        items: withMarks(id, items, marks.data ?? []), salaryScope, reviewCount: issues.length,
        incompleteFees: issues.filter(i => i.fee?.incomplete).map(i => i.label),
      }];
    }));
    return new Map(rows.map((row): [string, CloseHouse] => {
      const { items, salaryScope, reviewCount, incompleteFees } = tasks.get(row.building_id)!;
      const scope = salaryScope.filter(id => tasks.has(id));
      const mates = scope.filter(id => id !== row.building_id);
      return [row.building_id, {
        id: row.building_id, name: row.building_name, locked: isLocked(row), tasks: items, scope, reviewCount, incompleteFees,
        mateNames: rows.filter(r => mates.includes(r.building_id)).map(r => r.building_name),
        state: closeHouseState({
          locked: isLocked(row), checking: firstCheck, tasks: items, mates: mates.map(id => tasks.get(id)!.items),
          incomplete: incomplete || scope.some(id => tasks.get(id)!.incompleteFees.length > 0),
        }),
      }];
    }));
  }, [active, rows, preview, peers, period, found, marks.data, firstCheck, incomplete]);

  return {
    houses,
    errors,
    /** Chưa có kết quả mới nhất: đang tải, tải lại, hoặc chưa đọc được các xác nhận đã lưu. */
    checking: active && (!ready || !marks.data || marks.isError || marks.isFetching || mutation.isPending),
    marksFailed: active && marks.isError,
    historyIncomplete: active && !!checks.checks?.fixedFees.historyIncomplete,
    operatedBuildingIds: checks.operatedBuildingIds,
    mark: mutation.mutate,
    marking: mutation.isPending,
    refresh: () => { checks.refresh?.(); void marks.refetch(); },
  };
}
