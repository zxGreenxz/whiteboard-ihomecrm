import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { startMoneyBatch } from '@/lib/moneyBatch';
import { useOrganization } from '@/contexts/OrganizationContext';
import { useAuth } from '@/hooks/useAuth';
import { fetchMyPermissions, useMyPermissions } from '@/hooks/useMyPermissions';
import { fetchFinanceV2ClientFlags, LEGACY_ROUTES, useFinanceV2Routes } from '@/lib/financeV2Route';
import { quickExpenseReason, quickExpenseBatchReason, quickExpenseBatchTargets, sameQuickExpenseBatchMembership, sameQuickExpenseBatchSnapshot, sameQuickExpenseSnapshot, type QuickExpenseContext, type QuickExpenseResult } from '@/lib/quickExpense';
import { loadIncomeExpenseBatch, readIncomeExpenseBatchMembership } from '@/hooks/useVoucherDetail';
import { todayISO } from '@/lib/collect';
import { FinancialWorkflowError, workflowErrorMessage } from '@/lib/financialWorkflow';
import { validatePostFinanceExecutionInput } from '@/lib/incomeExpensePostingValidation';
import { loadIncomeExpenseDetails } from '@/lib/incomeExpenseDetailRpc';
import { quickExpenseAttachmentKeys, runQuickExpenseQueue } from '@/lib/quickExpenseQueue';
import { loadIncomeExpenseDetail, withDetailReadDeadline } from './detailRead';
import { createQuickExpenseBatchEvidenceSession, useApproveAndPostIncomeExpenseV2, useCustodianCashbooksV2, useInvalidateMoney } from './financeV2Mutations';
import { incomeExpensesListQuery } from './queries';
import { useCommissionManagerOptions } from '@/hooks/useCommissionManager';
import { commissionNeedsPayRoute } from '@/lib/commissionPayRoute';
import { readSalarySourceParts } from '@/lib/rentSupportSalary';
import type { IncomeExpenseBatchSummary, IncomeExpenseFilters, IncomeExpenseWithRelations } from './types';

const rejectQuickExpense = (message: string) => new FinancialWorkflowError(message, 'failure', []);

export function useQuickExpense(scopeKey: string, readReady = true) {
  const { selectedOrganizationId } = useOrganization();
  const { data: user } = useAuth();
  const permissions = useMyPermissions();
  const routes = useFinanceV2Routes();
  const books = useCustodianCashbooksV2(!!selectedOrganizationId);
  const payrollStaff = useCommissionManagerOptions(selectedOrganizationId);
  const writer = useApproveAndPostIncomeExpenseV2({ deferFeedback: true });
  const invalidate = useInvalidateMoney();
  const queryClient = useQueryClient();
  const scope = JSON.stringify([selectedOrganizationId, user?.id, scopeKey]);
  const currentScope = useRef(scope);
  const generation = useRef(0);
  if (currentScope.current !== scope) generation.current++;
  currentScope.current = scope;
  // A tab/filter changes the next selection, not the operation already started.
  // Losing the actor/organization or the page owner still stops further writes.
  const identity = JSON.stringify([selectedOrganizationId, user?.id]);
  const currentIdentity = useRef(identity);
  const executionGeneration = useRef(0);
  if (currentIdentity.current !== identity) executionGeneration.current++;
  currentIdentity.current = identity;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [collecting, setCollecting] = useState(false);
  const [activeIds, setActiveIds] = useState<string[]>([]);
  const activeId = activeIds[0] ?? null;
  const [activeBatchId, setActiveBatchId] = useState<string | null>(null);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [selection, setSelection] = useState<{ scope: string; rows: IncomeExpenseWithRelations[] }>({ scope, rows: [] });
  const [results, setResults] = useState<QuickExpenseResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const checksError = permissions.isError || routes.isError || books.isError
    ? 'Chưa kiểm tra được quyền hoặc sổ quỹ. Hãy thử lại trước khi chi nhanh.' : null;
  const retryChecks = async () => { await Promise.all([permissions.refetch(), routes.refetch(), books.refetch()]); };
  const blocked = useRef(new Set<string>());
  const selected = selection.scope === scope ? selection.rows : [];
  useEffect(() => { setSelection({ scope, rows: [] }); }, [scope]);
  const resetSelection = useCallback(() => {
    generation.current++;
    setSelection(old => ({ ...old, rows: [] }));
  }, []);
  const ctx: QuickExpenseContext = {
    organizationId: selectedOrganizationId, permissions: permissions.data,
    routes: routes.getOrg(selectedOrganizationId), cashbookIds: new Set(books.data?.map(b => b.id)), payrollStaff: payrollStaff.data,
    ready: readReady && !!user?.id && permissions.isSuccess && !permissions.isFetching && routes.isSuccess && !routes.isFetching && books.isSuccess && !books.isFetching,
  };
  const reason = (v: IncomeExpenseWithRelations) => blocked.current.has(`${v.organization_id}:${v.id}`)
    ? 'Chưa xác nhận kết quả lần chi trước. Cần đối chiếu phiếu trước khi tiếp tục.' : checksError ?? quickExpenseReason(v, ctx);
  const batchReason = (batch: IncomeExpenseBatchSummary) => checksError ?? quickExpenseBatchReason(batch, ctx, reason);
  const clear = () => { if (!lock.current) setSelection({ scope, rows: [] }); };
  const toggle = (v: IncomeExpenseWithRelations, checked: boolean) => {
    if (lock.current || (checked && reason(v))) return;
    setSelection(old => {
      const rows = old.scope === scope ? old.rows.filter(r => r.id !== v.id) : [];
      return { scope, rows: checked ? [...rows, v] : rows };
    });
  };
  const togglePage = (rows: IncomeExpenseWithRelations[], checked: boolean) => {
    if (lock.current) return;
    const ids = new Set(rows.map(v => v.id));
    setSelection(old => ({ scope, rows: [
      ...(old.scope === scope ? old.rows.filter(v => !ids.has(v.id)) : []),
      ...(checked ? rows.filter(v => !reason(v)) : []),
    ] }));
  };

  async function selectAll(filters: IncomeExpenseFilters, search?: string) {
    if (lock.current || !ctx.ready || !selectedOrganizationId) return;
    lock.current = true;
    const startedGeneration = generation.current;
    setCollecting(true); setError(null);
    try {
      const rows: IncomeExpenseWithRelations[] = [];
      const seen = new Set<string>();
      let total: number | undefined;
      for (let page = 1; ; page++) {
        if (!mounted.current || generation.current !== startedGeneration) return;
        const result = await incomeExpensesListQuery(filters, { page, pageSize: 100 }, search, selectedOrganizationId).queryFn();
        if (total !== undefined && total !== result.totalCount) throw rejectQuickExpense('Danh sách vừa thay đổi. Vui lòng chọn lại.');
        total = result.totalCount;
        for (const row of result.data) {
          if (seen.has(row.id)) throw rejectQuickExpense('Danh sách vừa thay đổi. Vui lòng chọn lại.');
          seen.add(row.id);
          if (!reason(row)) rows.push(row);
        }
        if (seen.size === total) break;
        if (!result.data.length || seen.size > total) throw rejectQuickExpense('Chưa tải đủ danh sách phiếu. Vui lòng thử lại.');
      }
      if (mounted.current && generation.current === startedGeneration) setSelection({ scope, rows });
    } catch (e) { setError(workflowErrorMessage(e, 'chọn tất cả phiếu')); }
    finally { lock.current = false; setCollecting(false); }
  }

  async function run(rows: IncomeExpenseWithRelations[], batch?: IncomeExpenseBatchSummary) {
    if (lock.current || !rows.length || !ctx.ready) return;
    if (batch) {
      const invalid = batchReason(batch);
      if (invalid) { setError(invalid); return; }
    }
    lock.current = true;
    const startedGeneration = executionGeneration.current;
    setBusy(true); setError(null); setResults([]);
    setActiveBatchId(batch?.id ?? null);
    const targets = [...new Map((batch ? quickExpenseBatchTargets(batch) : rows).map(v => [v.id, v])).values()];
    setProgress({ done: 0, total: targets.length });
    const outcome: (QuickExpenseResult | undefined)[] = new Array(targets.length);
    const record = (index: number, result: QuickExpenseResult) => {
      outcome[index] = result;
      const completed = outcome.filter((row): row is QuickExpenseResult => !!row);
      setResults(completed); setProgress({ done: completed.length, total: targets.length });
      reads.progress();
    };
    // Individual selections may also contain children sharing one saved image.
    const prepareEvidence = createQuickExpenseBatchEvidenceSession();
    // Màn đang mở chỉ tải lại một lần khi cả loạt xong, không tải lại sau từng phiếu.
    const reads = startMoneyBatch(queryClient);
    try {
      const [freshPermissions, freshRoutes, freshBooks] = await Promise.all([
        fetchMyPermissions(selectedOrganizationId), fetchFinanceV2ClientFlags(), books.refetch(),
      ]);
      if (freshBooks.error || !freshBooks.data) throw freshBooks.error ?? rejectQuickExpense('Chưa đọc được quyền sổ quỹ.');
      const freshCtx: QuickExpenseContext = { ...ctx, ready: true, permissions: freshPermissions,
        routes: freshRoutes.get(selectedOrganizationId ?? '') ?? LEGACY_ROUTES,
        cashbookIds: new Set(freshBooks.data.map(b => b.id)) };
      if (batch) {
        const freshBatch = await withDetailReadDeadline(loadIncomeExpenseBatch(batch.id, selectedOrganizationId!));
        if (!freshBatch || !sameQuickExpenseBatchSnapshot(batch, freshBatch)) throw rejectQuickExpense('Phiếu tổng hoặc danh sách phiếu con vừa thay đổi. Vui lòng tải lại trước khi chi nhanh.');
        const invalid = quickExpenseBatchReason(freshBatch, freshCtx);
        if (invalid) throw rejectQuickExpense(invalid);
      }
      let stopped = false;
      const postedOn = todayISO();
      await runQuickExpenseQueue(targets, {
        concurrency: 3,
        attachmentKeys: quickExpenseAttachmentKeys,
        shouldStop: () => stopped || !mounted.current || executionGeneration.current !== startedGeneration,
        skip: (target, index) => record(index, {
          id: target.id, label: target.code || target.name, status: 'skipped',
          message: 'Chưa gửi lệnh: đã dừng đợt xử lý hoặc tài khoản/công ty đã thay đổi.',
        }),
        run: async (target, index) => {
          const result: QuickExpenseResult = { id: target.id, label: target.code || target.name, status: 'skipped', message: '' };
          setActiveIds(old => [...old, target.id]);
          try {
            if (stopped || !mounted.current || executionGeneration.current !== startedGeneration) throw rejectQuickExpense('Chưa gửi lệnh: đã dừng đợt xử lý hoặc tài khoản/công ty đã thay đổi.');
            if (blocked.current.has(`${target.organization_id}:${target.id}`)) throw rejectQuickExpense('Chưa xác nhận lần chi trước. Cần đối chiếu phiếu.');
            const fresh = await withDetailReadDeadline(loadIncomeExpenseDetail(target.id, target.organization_id));
            if (!fresh || !sameQuickExpenseSnapshot(target, fresh)) throw rejectQuickExpense('Phiếu vừa thay đổi. Tải lại và kiểm tra trước khi chọn lại.');
            const invalid = quickExpenseReason(fresh, freshCtx);
            if (invalid) throw rejectQuickExpense(invalid);
            // Phiếu có hỗ trợ tiền nhà: người hưởng nằm ở nguồn đã xác nhận, tên trên phiếu có thể khác.
            if (commissionNeedsPayRoute(fresh) && (await withDetailReadDeadline(readSalarySourceParts([fresh.id]))).has(fresh.id)) {
              throw rejectQuickExpense('Hoa hồng có hỗ trợ tiền nhà: mở phiếu, bấm Duyệt để kiểm người nhận và cách trả.');
            }
            if (stopped || !mounted.current || executionGeneration.current !== startedGeneration) throw rejectQuickExpense('Chưa gửi lệnh chi: đợt đã dừng hoặc tài khoản/công ty đã thay đổi.');
            const evidence = await prepareEvidence(fresh);
            if (evidence.skipped.length || !evidence.evidenceIds.length) throw rejectQuickExpense('Chưa dùng được toàn bộ ảnh/chứng từ đã lưu. Hãy kiểm tra chứng từ của phiếu.');
            // Adoption is separate from money posting. Recheck attachments and the
            // snapshot afterwards; never silently use new attachments added meanwhile.
            // The authoritative snapshot RPC contains versions, attachments and
            // amounts. Labels/supplements are not needed a second time. Membership
            // is independent, so read both in parallel after evidence preparation.
            const [snapshots, membership] = await Promise.all([
              withDetailReadDeadline(loadIncomeExpenseDetails(selectedOrganizationId!, [target.id])),
              batch ? withDetailReadDeadline(readIncomeExpenseBatchMembership(batch.id, selectedOrganizationId!)) : Promise.resolve(null),
            ]);
            const afterEvidence = snapshots[0];
            if (!afterEvidence || !sameQuickExpenseSnapshot(fresh, afterEvidence)) throw rejectQuickExpense('Phiếu vừa thay đổi khi kiểm tra chứng từ. Vui lòng chọn lại.');
            if (stopped || !mounted.current || executionGeneration.current !== startedGeneration) throw rejectQuickExpense('Chưa gửi lệnh chi: đợt đã dừng hoặc tài khoản/công ty đã thay đổi.');
            const input = { subjectKind: 'VOUCHER' as const, subjectId: fresh.id, organizationId: fresh.organization_id,
              cashbookId: fresh.account_id!, postedOn, evidenceIds: evidence.evidenceIds,
              expectedExecutionRevision: 0, expectedApprovalVersion: fresh.approval_version,
              expectedPostingVersion: fresh.posting_version, idempotencyKey: crypto.randomUUID() };
            const validation = validatePostFinanceExecutionInput(input);
            if (!validation.ok) throw rejectQuickExpense(Object.values(validation.errors).join(' '));
            if (batch) {
              if (!membership || !sameQuickExpenseBatchMembership(batch, membership)) throw rejectQuickExpense('Danh sách phiếu trong đợt vừa thay đổi. Đã dừng phần chưa chi; hãy tải lại và kiểm tra kết quả.');
            }
            await writer.mutateAsync(input);
            result.status = 'success'; result.message = 'Đã duyệt và chi.';
          } catch (e) {
            // Stop new submissions on a batch failure/unknown result. Already sent
            // requests must finish and be reported before the shared lock is released.
            if (batch) stopped = true;
            if (e instanceof FinancialWorkflowError && e.outcome !== 'failure') {
              result.status = 'unknown'; stopped = true;
              blocked.current.add(`${target.organization_id}:${target.id}`);
            }
            result.message = workflowErrorMessage(e, 'duyệt và chi nhanh');
          } finally {
            setActiveIds(old => old.filter(id => id !== target.id));
          }
          record(index, result);
          return result.status === 'success';
        },
      });
      // A retry always requires a deliberate fresh selection; successes cannot
      // remain in the batch, and uncertain outcomes remain blocked by the writer.
      setSelection(old => old.scope === scope ? { scope, rows: [] } : old);
    } catch (e) { setError(workflowErrorMessage(e, 'duyệt và chi nhanh')); }
    finally { invalidate(); void reads.end(); lock.current = false; setBusy(false); setActiveIds([]); setActiveBatchId(null); }
  }
  const runBatch = (batch: IncomeExpenseBatchSummary) => run(batch.vouchers, batch);
  return { reason, batchReason, runBatch, activeBatchId, busy, collecting, activeId, activeIds, progress, selected, results, error: error ?? checksError,
    checksError, retryChecks, ready: ctx.ready, toggle, togglePage, clear, resetSelection, selectAll, run };
}

export type QuickExpenseActions = ReturnType<typeof useQuickExpense>;
