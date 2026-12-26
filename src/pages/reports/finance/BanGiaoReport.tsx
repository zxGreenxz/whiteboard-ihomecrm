import { formatHandoverAmount as fmt } from '@/lib/amountDisplay';
import { HandoverStat } from './HandoverStat';
import {focusFirstError} from '@/lib/formErrors';
import {friendlyError} from '@/lib/friendlyError';
import {voucherFailureMessage,voucherOutcomeUnknown} from '@/lib/voucherFeedback';
import {FinancialPendingError} from '@/lib/financialPending';
import {FinancialWorkflowError} from '@/lib/financialWorkflowError';
import { QueryRegion } from "@/components/errors/QueryRegion";
// =============================================
// Báo cáo Bàn giao tiền & Đối soát sổ — cho CHỦ theo dõi:
//  - Theo TỪNG sổ: đã thu / đã chi (kỳ) · đã bàn giao cho chủ · CÒN PHẢI NỘP
//    (= số dư hiện tại). Sổ chuyển khoản (tkHiep) có nút "Chốt số" (đối soát).
//  - Danh sách phiên bàn giao trong kỳ (thu − chi = thực nộp).
// Dữ liệu: RPC cashbook_settlement_report_v2 (useSettlementReport), theo công ty đang chọn.
// =============================================

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, HandCoins, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import MainLayout from '@/components/layout/MainLayout';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { DateRangePicker } from '@/components/reports/DateRangePicker';
import { format, startOfMonth } from 'date-fns';
import { useSettlementReport, type SettlementAccount } from '@/hooks/useSettlementReport';
import { usePersistedDateRange } from '@/hooks/usePersistedState';
import { useProposeReconciliation } from '@/hooks/useReconciliations';
import { fmtDateTime } from '@/lib/handover';
import { useOpenedOnce } from '@/lib/openedWith';
import { useStaffUsers } from '@/hooks/useStaffUsers';
import { useAuth } from '@/hooks/useAuth';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { canUse } from '@/lib/permissionPages';

const toDate = (d: Date) => format(d, 'yyyy-MM-dd');
const fmtDay = (d?: string | null) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '');

export default function BanGiaoReport() {
  const [dateRange, setDateRange] = usePersistedDateRange('flt:rpt-ban-giao:dateRange', {
    from: startOfMonth(new Date()),
    to: new Date(),
  });
  const from = dateRange?.from ? toDate(dateRange.from) : '';
  const to = dateRange?.to ? toDate(dateRange.to) : '';

  const settlementReportQuery = useSettlementReport(from, to);
  const { data, isLoading } = settlementReportQuery;
  const { data: perms } = useMyPermissions();
  const canReconcile = canUse(perms, 'reports_finance', 'reconcile');

  const accounts = data?.accounts ?? [];
  const sessions = data?.sessions ?? [];

  const totals = useMemo(() => {
    return accounts.reduce(
      (t, a) => ({
        collected: t.collected + a.period_collected,
        spent: t.spent + a.period_spent,
        handed: t.handed + a.period_handed_over,
        balance: t.balance + a.current_balance,
      }),
      { collected: 0, spent: 0, handed: 0, balance: 0 },
    );
  }, [accounts]);

  // Bảng chính mở trang này từ một sổ: có quyền thì mở luôn hộp Chốt số, không thì kéo tới đúng dòng.
  const openedId = useOpenedOnce('flt:rpt-ban-giao:account');
  const [reconFor, setReconFor] = useState<SettlementAccount | null>(null);
  const opened = accounts.find((a) => a.account_id === openedId);
  const openedRow = useRef<HTMLTableRowElement>(null);
  const shown = useRef(false);
  // Hộp Chốt số điền sẵn số đếm theo số dư, nên phải chờ số mới về chứ không lấy số còn nhớ từ lần trước.
  const ready = !!perms && !settlementReportQuery.isFetching;
  useEffect(() => {
    if (!opened || !ready || shown.current) return;
    shown.current = true;
    openedRow.current?.scrollIntoView?.({ block: 'center' });
    // Người dùng đã tự mở hộp của sổ khác trong lúc chờ thì để yên, kẻo số vừa gõ nằm sang sổ này.
    if (canReconcile) setReconFor((current) => current ?? opened);
  }, [opened, ready, canReconcile]);

  return (
    <MainLayout>
      <div className="space-y-4">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Link to="/reports/finance" className="hover:text-primary">Báo cáo tài chính</Link>
          <ChevronRight className="h-4 w-4" />
          <span className="text-foreground font-medium">Bàn giao tiền & Đối soát sổ</span>
        </div>

        <div className="flex items-center gap-2">
          <HandCoins className="h-7 w-7 text-primary" />
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Bàn giao tiền & Đối soát sổ</h1>
            <p className="text-sm text-muted-foreground">
              Theo từng sổ: đã thu · đã chi · đã bàn giao · còn phải nộp (số dư hiện tại).
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <DateRangePicker value={dateRange} onChange={setDateRange} />
        </div>

        <QueryRegion label="báo cáo bàn giao và đối soát" queries={[settlementReportQuery]} skeleton="cards" rows={4}>
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
          <HandoverStat label="Đã thu (kỳ)" value={totals.collected} tone="text-emerald-700" />
          <HandoverStat label="Đã chi (kỳ)" value={totals.spent} tone="text-red-700" />
          <HandoverStat label="Đã bàn giao cho chủ (kỳ)" value={totals.handed} tone="text-blue-700" />
          <HandoverStat label="Đang giữ (số dư hiện tại)" value={totals.balance} />
        </div>

        {/* Bảng theo sổ */}
        <div className="rounded-md border bg-card overflow-x-auto">
          <Table phoneCards>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead className="border-r font-semibold">Sổ quỹ</TableHead>
                <TableHead className="border-r font-semibold">Người giữ</TableHead>
                <TableHead className="border-r text-right font-semibold">Đã thu (kỳ)</TableHead>
                <TableHead className="border-r text-right font-semibold">Đã chi (kỳ)</TableHead>
                <TableHead className="border-r text-right font-semibold">Đã bàn giao</TableHead>
                <TableHead className="border-r text-right font-semibold">Còn phải nộp</TableHead>
                <TableHead className="text-right font-semibold">Đối soát</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <TableRow key={i}><TableCell colSpan={7}><Skeleton className="h-6 w-full" /></TableCell></TableRow>
                ))
              ) : accounts.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-center py-8 text-muted-foreground">
                    Không có sổ quỹ nào có phát sinh trong kỳ.
                  </TableCell>
                </TableRow>
              ) : (
                accounts.map((a, idx) => (
                  <TableRow key={a.account_id} ref={a === opened ? openedRow : undefined}
                    className={a === opened ? 'bg-primary/10' : idx % 2 === 1 ? 'bg-muted/20' : ''}>
                    <TableCell className="border-r font-medium">
                      {a.name}
                      {a.is_bank && <Badge variant="outline" className="ml-2 text-[10px]">Chuyển khoản</Badge>}
                    </TableCell>
                    <TableCell className="border-r">{a.owner_name ?? '—'}</TableCell>
                    <TableCell className="border-r text-right tabular-nums text-emerald-700">{fmt(a.period_collected)}</TableCell>
                    <TableCell className="border-r text-right tabular-nums text-red-700">{fmt(a.period_spent)}</TableCell>
                    <TableCell className="border-r text-right tabular-nums text-blue-700">{fmt(a.period_handed_over)}</TableCell>
                    <TableCell className="border-r text-right tabular-nums font-semibold">
                      <span className={a.current_balance < 0 ? 'text-red-700' : ''}>{fmt(a.current_balance)}</span>
                    </TableCell>
                    <TableCell className="text-right">
                      {a.last_reconciliation ? (
                        <div className="text-[11px] text-muted-foreground leading-tight">
                          <span className="inline-flex items-center gap-1 text-emerald-700">
                            <CheckCircle2 className="h-3 w-3" /> {fmtDay(a.last_reconciliation.as_of_date)}
                          </span>
                          {a.last_reconciliation.diff !== 0 && (
                            <div className={a.last_reconciliation.diff < 0 ? 'text-red-600' : 'text-amber-600'}>
                              lệch {fmt(a.last_reconciliation.diff)}
                            </div>
                          )}
                        </div>
                      ) : null}
                      {canReconcile && (
                        <Button size="sm" variant="outline" className="mt-1 h-7 text-xs" onClick={() => setReconFor(a)}>
                          Chốt số
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>

        {/* Phiên bàn giao trong kỳ */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Phiên bàn giao trong kỳ ({sessions.length})</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            {sessions.length === 0 ? (
              <p className="text-sm text-muted-foreground py-2">Chưa có phiên bàn giao nào hoàn tất trong kỳ.</p>
            ) : (
              <Table phoneCards>
                <TableHeader>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableHead className="border-r font-semibold">Mã</TableHead>
                    <TableHead className="border-r font-semibold">Người giao → nhận</TableHead>
                    <TableHead className="border-r text-right font-semibold">Đã thu</TableHead>
                    <TableHead className="border-r text-right font-semibold">Đã chi</TableHead>
                    <TableHead className="border-r text-right font-semibold">Thực nộp</TableHead>
                    <TableHead className="text-right font-semibold">Nhận lúc</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sessions.map((s, idx) => (
                    <TableRow key={(s.code ?? '') + idx} className={idx % 2 === 1 ? 'bg-muted/20' : ''}>
                      <TableCell className="border-r font-mono text-xs">{s.code}</TableCell>
                      <TableCell className="border-r text-sm">
                        {s.giver_name} → {s.receiver_name}
                        {s.from_account ? <span className="text-muted-foreground"> · {s.from_account}</span> : ''}
                      </TableCell>
                      <TableCell className="border-r text-right tabular-nums text-emerald-700">{fmt(s.gross)}</TableCell>
                      <TableCell className="border-r text-right tabular-nums text-red-700">{s.expense ? fmt(s.expense) : '—'}</TableCell>
                      <TableCell className="border-r text-right tabular-nums font-semibold">{fmt(s.net)}</TableCell>
                      <TableCell className="text-right text-xs text-muted-foreground">{fmtDateTime(s.confirmed_at)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </QueryRegion>
      </div>

      {/* "Chốt số" đối soát SỐ DƯ HIỆN TẠI → as_of = hôm nay (khớp cơ sở số dư
          hệ thống), KHÔNG dùng `to` của khoảng lọc báo cáo. */}
      {reconFor && (
        <ReconcileDialog account={reconFor} asOf={toDate(new Date())} onClose={() => setReconFor(null)} />
      )}
    </MainLayout>
  );
}

// ── Dialog "Chốt số / đối soát" 1 sổ ─────────────────────────────────
export function ReconcileDialog({
  account, asOf, onClose,
}: { account: SettlementAccount; asOf: string; onClose: () => void }) {
  const { data: currentUser } = useAuth();
  const staffQuery=useStaffUsers();
  const {data:staff=[]}=staffQuery;
  const proposeMut = useProposeReconciliation();

  const [counted, setCounted] = useState<string>(String(Math.round(account.current_balance)));
  const [note, setNote] = useState('');
  const [counterparty, setCounterparty] = useState('');
  const root=useRef<HTMLDivElement>(null);
  const [countedError,setCountedError]=useState<string|null>(null);
  const [submitError,setSubmitError]=useState<string|null>(null);

  const countedText=counted.replace(/[.,\s]/g,'');
  const countedNum=countedText.trim() && /^-?\d+$/.test(countedText)?Number(countedText):NaN;
  const diff = countedNum - account.current_balance;

  const submit = async () => {
    if(staffQuery.isError||staffQuery.isLoading) return;
    if(!Number.isFinite(countedNum)) {const message='Nhập số dư thực tế bằng số; nhập 0 nếu sổ đã hết tiền.';setCountedError(message);void focusFirstError({counted:message},{root:root.current});return;}
    setCountedError(null);setSubmitError(null);
    try {
      const res = await proposeMut.mutateAsync({
        accountId: account.account_id,
        asOf: asOf || format(new Date(), 'yyyy-MM-dd'),
        countedBalance: countedNum,
        counterpartyId: counterparty || null,
        note,
      });
      toast.success(
        res.status === 'CONFIRMED'
          ? `Đã chốt số sổ ${account.name} — lệch ${fmt(res.diff)}`
          : `Đã gửi đối soát sổ ${account.name} — chờ xác nhận`,
      );
      onClose();
    } catch (e) {
      // Câu của bộ chống ghi trùng (đang chờ kết quả, có thể đã tạo ở lần gửi trước kèm mã) hiện nguyên văn.
      const pendingNotice=e instanceof FinancialPendingError||e instanceof FinancialWorkflowError;
      const message=pendingNotice?voucherFailureMessage(e,'ghi nhận đối soát sổ'):friendlyError(e,'Chưa ghi nhận được đối soát',{operation:'ghi nhận đối soát sổ',financial:true,rules:[
        {message:'Bạn không có quyền đối soát sổ này',description:'Bạn chưa có quyền đối soát sổ này. Nhờ chủ sổ kiểm tra quyền.'},
        {message:'Không tìm thấy sổ quỹ',description:'Sổ quỹ không còn khả dụng. Tải lại danh sách sổ để kiểm tra.'},
      ]}).description;
      // Chưa rõ kết quả: lần bấm sau gửi lại đúng mã yêu cầu cũ (đợt 10a), máy chủ trả lại đề nghị đã tạo thay vì tạo thêm.
      const hint=!pendingNotice&&voucherOutcomeUnknown(e)?' Bấm lại để gửi lại: hệ thống nhận ra đề nghị vừa gửi nên không tạo thêm.':'';
      setSubmitError(message+hint);toast.error(message);
    }
  };

  const others = staff.filter((u: any) => u.id !== currentUser?.id);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent ref={root} className="max-w-md">
        <DialogHeader>
          <DialogTitle>Chốt số / đối soát — {account.name}</DialogTitle>
          <DialogDescription>
            Ghi nhận số dư đã đối chiếu thực tế. Không dịch chuyển tiền — chỉ xác nhận con số.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="rounded-md bg-muted/40 px-3 py-2 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Số dư hệ thống</span>
              <span className="font-semibold tabular-nums">{fmt(account.current_balance)}</span>
            </div>
          </div>

          <div>
            <Label htmlFor="reconciliation-counted" className="text-xs">Số đếm/đối chiếu thực tế</Label>
            <Input
              id="reconciliation-counted" name="counted" aria-invalid={!!countedError} aria-describedby={countedError?"reconciliation-counted-error":undefined}
              inputMode="numeric"
              value={counted}
              onChange={(e) => setCounted(e.target.value)}
              className="tabular-nums"
            />
            {countedError&&<p id="reconciliation-counted-error" role="alert" className="text-xs text-destructive">{countedError}</p>}
            <div className={`mt-1 text-xs ${diff === 0 ? 'text-muted-foreground' : diff < 0 ? 'text-red-600' : 'text-amber-600'}`}>
              Lệch: {Number.isFinite(diff)?fmt(diff):"Chưa nhập số dư hợp lệ"} {diff !== 0 ? '(đếm − hệ thống)' : '· khớp'}
            </div>
          </div>

          {/* ĐỢT 6 — ĐÃ GỠ ô "Chốt số & KHOÁ SỔ".
              Nó gọi create_opening_adjustment, mà Đợt 3 đã REVOKE khỏi
              `authenticated` (ACL còn mỗi postgres). Hệ quả runtime: bấm xong
              thì propose_reconciliation ĐÃ ghi một dòng cashbook_reconciliations,
              rồi RPC thứ hai trả 42501 → toast đỏ, dialog không đóng, bấm lại là
              ghi thêm một dòng rác nữa. Sổ thì KHÔNG hề bị khoá.
              Tệ hơn: nó khoá TRƯỚC khi bên kia đồng ý, ngược hẳn quyết định #6.
              Khoá sổ giờ là kết quả của nghi thức hai bên ở /finance/cashbooks
              (propose_cashbook_closing_v1 → confirm_cashbook_closing_v1). */}
          <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            Đây chỉ là <b>ghi nhận con số đã đối chiếu</b> — không khoá sổ và không
            dịch chuyển tiền. Muốn <b>chốt sổ &amp; bàn giao quỹ</b> (khoá kỳ vĩnh
            viễn, cần cả hai bên ký), làm ở màn <b>Sổ quỹ</b>.
          </p>

          <div>
            <Label className="text-xs">Người xác nhận cùng (không bắt buộc)</Label>
            {/* Nhãn hiện ngay; chỉ ô chọn chờ danh sách người (vạch xám trong ô). */}
            <QueryRegion label="người xác nhận đối soát" queries={[staffQuery]} skeleton="inline">
            <SearchableSelect
              value={counterparty}
              onValueChange={setCounterparty}
              placeholder="Chốt 1 mình (bỏ trống)"
              options={[
                { value: '', label: 'Chốt 1 mình (không cần xác nhận)' },
                ...others.map((u: any) => ({ value: u.id, label: u.full_name || u.email })),
              ]}
            />
            </QueryRegion>
          </div>
          <div>
            <Label className="text-xs">Ghi chú</Label>
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="vd: đối chiếu sao kê ngân hàng" />
          </div>
        </div>

        {submitError&&<p role="alert" className="text-sm text-destructive">{submitError}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Đóng</Button>
          <Button onClick={submit} disabled={proposeMut.isPending||staffQuery.isLoading||staffQuery.isError}>
            {counterparty ? 'Gửi đối soát' : 'Chốt số'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
