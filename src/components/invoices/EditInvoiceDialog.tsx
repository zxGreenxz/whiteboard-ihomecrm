import { previousMonths, type DebtByMonth } from '@/lib/contractCollection';
import { useContractDebts } from '@/hooks/useContractDebts';
import { representativeName } from '@/lib/invoiceRepresentative';
import {invoiceFailureMessage,InvoicePartialError} from '@/lib/invoiceFeedback';
import {scrollToNotice} from '@/lib/formErrors';
import {voucherOutcomeUnknown} from '@/lib/voucherFeedback';
import { useEffect, useMemo, useState } from 'react';
import { useForm, type Resolver } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useUpdateInvoice, useExcessAmount, useInvoice } from '@/hooks/useInvoices';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { canUse } from '@/lib/permissionPages';
import type {
  InvoiceFormData,
  InvoiceWithRelations,
  PreviousDebtSource,
} from '@/types/invoice';
import { getInvoiceEditMode } from '@/lib/invoiceUtils';
import { computePreviousDebt } from '@/lib/invoiceHelpers';
import {
  buildInvoiceItems,
  decomposeInvoice,
  findDepositIndex,
  firstEntryError,
  invoiceEntrySchema,
  resolveBuildingDefaults,
  type BuildingServiceRow,
  type InvoiceEntryValues,
} from '@/lib/invoiceEntry';
import { useBuildingServices } from '@/hooks/useBuildingServices';
import { supabase } from '@/integrations/supabase/client';
import { InvoiceEntryShell } from './invoice-entry/InvoiceEntryShell';
import { useInvoiceEntry } from './invoice-entry/useInvoiceEntry';
import type { InvoiceEntryCurrent, InvoiceEntryPricing } from './invoice-entry/types';
import { useOrganization } from '@/contexts/OrganizationContext';
import { useToast } from '@/hooks/use-toast';
import { useInvoiceRentSupport } from '@/hooks/invoices/useInvoiceRentSupport';

import IssuedInvoiceEditor from './IssuedInvoiceEditor';
import { readIssuedInvoice } from './readIssuedInvoice';
import { InlineSkeleton, LoadingState } from '@/components/loading/LoadingState';

interface EditInvoiceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  invoice: InvoiceWithRelations;
}

function initialDebtSources(invoice: InvoiceWithRelations): PreviousDebtSource[] {
  return Array.isArray(invoice.previous_debt_sources)
    ? (invoice.previous_debt_sources as PreviousDebtSource[])
    : [];
}

/**
 * Sửa hoá đơn NHÁP — dùng bộ nhập liệu chung với luồng tạo lẻ. Toà/phòng/hợp
 * đồng và nguồn nợ giữ cố định; số tiền đã lưu chỉ đổi ở ô người dùng đụng vào.
 */
const DraftInvoiceEditor = ({ open, onOpenChange, invoice }: EditInvoiceDialogProps) => {
  const updateMutation = useUpdateInvoice();
  const [submitError,setSubmitError]=useState<string|null>(null);
  const [reconcileRequired,setReconcileRequired]=useState(false);
  const [meterError,setMeterError]=useState<string|null>(null);
  const [meterLoading,setMeterLoading]=useState(!!invoice.room_id);
  const [meterAttempt,setMeterAttempt]=useState(0);
  const { selectedOrganizationId } = useOrganization();
  const { toast } = useToast();
  const [meterId, setMeterId] = useState<string | null>(null);
  const [debtSources, setDebtSources] = useState<PreviousDebtSource[]>(() => initialDebtSources(invoice));
  const [isLoadingDebt, setIsLoadingDebt] = useState(false);

  const decomposed = useMemo(() => decomposeInvoice(invoice), [invoice]);

  const form = useForm<InvoiceEntryValues>({
    resolver: zodResolver(invoiceEntrySchema) as Resolver<InvoiceEntryValues>,
    defaultValues: decomposed.values,
  });
  const { handleSubmit, reset, setValue, formState: { errors } } = form;

  // Reset when invoice prop changes
  useEffect(() => {
    reset(decomposeInvoice(invoice).values);
    // Sources gốc của HĐ — giữ nguyên nếu user không bấm "tính lại"/chỉnh tay,
    // để lần sửa HĐ KHÔNG âm thầm xoá link cascade tất toán HĐ cũ.
    setDebtSources(initialDebtSources(invoice));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice.id]);

  const contractDebts = useContractDebts(invoice.organization_id, [invoice.contract_id], open);
  const priorRows = contractDebts.rows && previousMonths(contractDebts.rows, invoice.billing_month);
  const debtReadFailed = contractDebts.failed || contractDebts.refreshFailed;
  const lockDebt = !!priorRows || contractDebts.loading || debtReadFailed;
  const [depositNotices, setDepositNotices] = useState<DebtByMonth[]>();
  useEffect(() => { setDepositNotices(undefined); }, [invoice.id]);
  // Tính lại nợ cũ từ các HĐ cũ chưa tất toán (loại chính HĐ đang sửa).
  const handleReloadPreviousDebt = async () => {
    if (!invoice.contract_id || lockDebt) return;
    setIsLoadingDebt(true);
    try {
      const { total, sources, priorRows: currentPlan, depositNotices: notices } = await computePreviousDebt(invoice.contract_id, {
        excludeInvoiceId: invoice.id,
        organizationId: invoice.organization_id, billingMonth: invoice.billing_month,
      });
      if (currentPlan) { await contractDebts.retry(); return; }
      setDepositNotices(notices);
      setValue('previous_debt', total, { shouldDirty: true });
      setValue('previous_debt_overridden', false);
      setDebtSources(sources);
    } catch(error) {
      setSubmitError(invoiceFailureMessage(error,"tính lại nợ cũ"));
    } finally {
      setIsLoadingDebt(false);
    }
  };

  const servicesQuery = useBuildingServices(invoice.building_id);
  const bldSvc = servicesQuery.data;
  const defaults = useMemo(
    () => resolveBuildingDefaults(bldSvc as BuildingServiceRow[] | undefined),
    [bldSvc],
  );
  const pricing: InvoiceEntryPricing = useMemo(
    () => ({ ...defaults, waterApplicable: true, pdvApplicable: true, hasContractServices: false }),
    [defaults],
  );

  // Do not use an absent meter as proof that a read failed or that no meter exists.
  useEffect(() => {
    let active=true;
    setMeterError(null);
    if (!invoice.room_id) {setMeterId(null);setMeterLoading(false);return;}
    setMeterLoading(true);
    void (async()=>{
      try {
        const {data:meters,error}=await supabase.from('meters').select('id').eq('room_id',invoice.room_id).eq('meter_type','ELECTRICITY').is('deleted_at',null).limit(1);
        if(error)throw error;
        if(!Array.isArray(meters))throw new Error('Missing meter response');
        if(active)setMeterId((meters as Array<{id:string}>)[0]?.id??null);
      } catch {if(active)setMeterError('Chưa tải được công tơ của phòng. Tải lại trước khi lưu hoá đơn.');}
      finally {if(active)setMeterLoading(false);}
    })();
    return ()=>{active=false;};
  },[invoice.room_id,meterAttempt]);

  const ctl = useInvoiceEntry(form, { baseline: decomposed.values, baselineAmounts: decomposed.baseline, pricing });
  const creditQuery = useExcessAmount(invoice.contract_id);
  const creditBalance=creditQuery.data??0;
  const missingSources=servicesQuery.isError||servicesQuery.isPending||servicesQuery.data===undefined||(!!invoice.contract_id&&(creditQuery.isError||creditQuery.isPending||creditQuery.data===undefined));
  const sourcesUnavailable=missingSources||meterLoading||!!meterError;
  const isSupport = !!invoice.rent_support_plan_revision;
  const support = useInvoiceRentSupport(form, {
    organizationId: selectedOrganizationId, contractId: invoice.contract_id, enabled: open && isSupport,
    invoiceId: invoice.id, kind: invoice.kind, initialSupport: invoice.invoice_support_amount ?? 0, initialCredit: invoice.credit_discount_amount ?? 0,
    credit: isSupport ? invoice.credit_discount_amount ?? 0 : 0,
    items: buildInvoiceItems(ctl.v, { elecServiceId: defaults.elecServiceId, waterServiceId: defaults.waterServiceId,
      pdvServiceId: defaults.pdvServiceId, rentDescription: decomposed.rentDescription, baseline: decomposed.baseline }),
  });

  const current: InvoiceEntryCurrent = useMemo(() => {
    const { values: b, baseline } = decomposed;
    const depIdx = findDepositIndex(b.custom_items);
    const dep = depIdx >= 0 ? b.custom_items[depIdx] : null;
    return {
      rentPrice: b.rent_price,
      rentAmount: baseline.rentAmount,
      deposit: dep ? dep.unit_price * dep.quantity : 0,
      electric: b.electric_amount,
      prev: b.prev_reading,
      curr: b.current_reading,
      occupants: b.occupants,
      water: baseline.waterAmount,
      pdv: baseline.pdvAmount,
      total: Number(invoice.total_amount) || 0,
    };
  }, [decomposed, invoice.total_amount]);

  const onSubmit = async (data: InvoiceEntryValues) => {
    if((reconcileRequired||sourcesUnavailable)&&!support.hasPending) return;
    setSubmitError(null);
    const items = buildInvoiceItems(data, {
      elecServiceId: defaults.elecServiceId,
      waterServiceId: defaults.waterServiceId,
      pdvServiceId: defaults.pdvServiceId,
      rentDescription: decomposed.rentDescription,
      baseline: decomposed.baseline,
    });

    const formData: InvoiceFormData = {
      building_id: invoice.building_id,
      room_id: invoice.room_id,
      contract_id: invoice.contract_id,
      billing_month: data.billing_month,
      issue_date: data.issue_date,
      due_date: data.due_date,
      notes: data.notes || null,
      discount_amount: data.discount_amount || 0,
      discount_notes: data.discount_notes?.trim() || null,
      applied_credit: isSupport ? support.credit : 0,
      electricity_prev_overridden: !!data.prev_reading_overridden,
      prepaid_amount: invoice.prepaid_amount || 0,
      previous_debt: lockDebt ? invoice.previous_debt ?? 0 : data.previous_debt || 0,
      // User chỉnh tay → clear sources để DB trigger KHÔNG cascade-paid sai
      // (amount không còn khớp tổng sources). Cùng quy ước với flow tạo HĐ.
      previous_debt_sources: lockDebt ? initialDebtSources(invoice) : data.previous_debt_overridden ? [] : debtSources,
      items,
    };

    try {
      const prepared = await support.prepare(formData, { readbackOnly: reconcileRequired || sourcesUnavailable });
      if (prepared.saved) {
        toast({ title: 'Đã xác minh lần lưu trước', description: `Hóa đơn ${prepared.saved.invoice_number || prepared.saved.id} — kỳ ${prepared.saved.billing_month}.` });
        support.clear(); onOpenChange(false); return;
      }
      if (reconcileRequired || sourcesUnavailable) {
        setSubmitError('Chưa xác minh được lần lưu trước hoặc dữ liệu nguồn. Đối chiếu trước khi lưu tiếp.');
        return;
      }
      if (prepared.context) formData.rent_support_context = prepared.context;
    } catch (error) {
      // Bước này chỉ đọc: mất mạng ở đây là lượt bấm này chưa gửi gì.
      setSubmitError(voucherOutcomeUnknown(error) ? 'Mất kết nối lúc kiểm tra lần bấm trước. Kiểm tra mạng rồi bấm lại.' : invoiceFailureMessage(error, 'sửa hoá đơn')); return;
    }
    updateMutation.mutate(
      { id: invoice.id, formData },
      { onSuccess: () => { support.clear(); onOpenChange(false); }, onError:(error)=>{setSubmitError(invoiceFailureMessage(error,"sửa hoá đơn"));if(error instanceof InvoicePartialError||voucherOutcomeUnknown(error))setReconcileRequired(true);} },
    );
  };

  return (
    <InvoiceEntryShell
      open={open}
      onOpenChange={onOpenChange}
      onSubmit={handleSubmit(onSubmit)}
      mode="edit"
      ctl={ctl}
      header={{
        title: 'Sửa hoá đơn',
        invoiceNo: invoice.invoice_number || invoice.id.slice(0, 8),
        building: invoice.building?.name ?? '',
        room: invoice.room?.name ?? '',
        rep: representativeName(invoice),
        lockNote: 'Toà/phòng · hợp đồng · nguồn nợ giữ cố định để bảo toàn liên kết chứng từ.',
      }}
      current={current}
      pricing={pricing}
      meterId={meterId}
      debt={{
        sources: lockDebt ? initialDebtSources(invoice) : debtSources,
        locked: lockDebt,
        priorRows,
        depositNotices: priorRows ? undefined : depositNotices,
        loading: isLoadingDebt,
        canReload: !!invoice.contract_id,
        onReload: handleReloadPreviousDebt,
      }}
      creditBalance={creditBalance}
      defaultDepositAmount={0}
      ready
      validationError={(support.checking ? null : support.error) || firstEntryError(errors)}
      notice={<>
        {/* Đang kiểm hỗ trợ: vạch xám thay câu "Đang kiểm tra…"; nút lưu vẫn khoá theo support.ready. */}
        {support.checking&&<InlineSkeleton label="hỗ trợ của tháng và các khoản thu" width="14rem" />}
        {missingSources&&<p role="alert" className="text-destructive">Chưa tải đủ giá dịch vụ hoặc số tiền thừa của khách. Tải lại trước khi lưu hoá đơn.<Button type="button" variant="outline" onClick={()=>{void servicesQuery.refetch();if(invoice.contract_id)void creditQuery.refetch();}}>Tải lại dữ liệu</Button></p>}
        {meterError&&<p role="alert" className="text-destructive">{meterError}<Button type="button" variant="outline" onClick={()=>setMeterAttempt(value=>value+1)}>Tải lại công tơ</Button></p>}
        {meterLoading&&<InlineSkeleton label="công tơ của phòng" width="12rem" />}
        {debtReadFailed && <p role="alert">
          Chưa tải được nợ của các tháng trước. Giữ nguyên nguồn nợ đã lưu.{' '}
          <button type="button" className="underline" onClick={() => void contractDebts.retry()}>Thử lại</button>
        </p>}
        {submitError&&<p key={submitError} ref={scrollToNotice} role="alert" className="text-destructive">{submitError}</p>}
      </>}
      onResetAll={() => { support.resetParts(); reset(decomposed.values); }}
      onCancel={() => onOpenChange(false)}
      footNote={isSupport ? `Hỗ trợ ${support.support.toLocaleString('vi-VN')}đ · Giảm khác ${Math.max(0, support.manual).toLocaleString('vi-VN')}đ · Credit ${support.credit.toLocaleString('vi-VN')}đ` : 'Hoá đơn nháp — lưu sẽ thay toàn bộ dòng bằng giá trị mới.'}
      submit={{
        label: 'Lưu hoá đơn',
        pendingLabel: 'Đang lưu...',
        pending: updateMutation.isPending || form.formState.isSubmitting,
        disabled: (reconcileRequired || sourcesUnavailable || !support.ready) && !support.hasPending,
      }}
    />
  );
};

const OpenIssuedInvoiceEditor = ({ invoice, onOpenChange }: EditInvoiceDialogProps) => {
  const { refetch } = useInvoice(invoice.id);
  const [loadedInvoice, setLoadedInvoice] = useState<InvoiceWithRelations | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    // A collection can finish before its cache invalidation finishes. Capture
    // fields and concurrency tokens together only after this opening's read.
    void readIssuedInvoice(refetch).then(result => {
      if (!active) return;
      if (result.status !== 'ready') {
        setLoadError('Không tải được hóa đơn mới nhất. Vui lòng thử lại.');
      } else if (getInvoiceEditMode(result.invoice) !== 'adjustment') {
        setLoadError('Hóa đơn không còn cho phép điều chỉnh.');
      } else {
        setLoadedInvoice(result.invoice);
      }
    });
    return () => { active = false; };
  }, [refetch, attempt]);

  if (loadedInvoice) return <IssuedInvoiceEditor invoice={loadedInvoice} onOpenChange={onOpenChange} />;
  return <Dialog open onOpenChange={onOpenChange}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Điều chỉnh hóa đơn</DialogTitle>
        {/* Đang tải: câu chỉ cho trình đọc màn hình, trên màn là khối xám (chủ chốt 02/10/2026). */}
        <DialogDescription className={loadError ? undefined : 'sr-only'}>{loadError ?? 'Đang tải hóa đơn mới nhất...'}</DialogDescription>
      </DialogHeader>
      {!loadError && <LoadingState label="hóa đơn mới nhất" variant="detail" rows={5} onRetry={() => setAttempt(value => value + 1)} />}
      {loadError && <Button onClick={() => { setLoadError(null); setAttempt(value => value + 1); }}>Thử tải lại</Button>}
    </DialogContent>
  </Dialog>;
};

const AuthorizedIssuedInvoiceEditor = (props: EditInvoiceDialogProps) => {
  const { data: permissions } = useMyPermissions();
  if (canUse(permissions, 'invoices', 'edit')) return <OpenIssuedInvoiceEditor {...props} />;
  return <Dialog open onOpenChange={props.onOpenChange}><DialogContent><DialogHeader>
    <DialogTitle>Không thể sửa hóa đơn</DialogTitle>
    <DialogDescription>Chưa xác nhận được quyền chỉnh sửa hóa đơn.</DialogDescription>
  </DialogHeader></DialogContent></Dialog>;
};

const EditInvoiceDialog = (props: EditInvoiceDialogProps) => {
  if (!props.open) return null;
  const mode = getInvoiceEditMode(props.invoice);
  if (mode === 'adjustment') return <AuthorizedIssuedInvoiceEditor key={props.invoice.id} {...props} />;
  if (mode === 'draft') return <DraftInvoiceEditor key={props.invoice.id} {...props} />;
  return <Dialog open onOpenChange={props.onOpenChange}><DialogContent><DialogHeader><DialogTitle>Không thể sửa hóa đơn</DialogTitle><DialogDescription>Hóa đơn đã hủy hoặc không còn cho phép chỉnh sửa. Tải lại để kiểm tra trạng thái.</DialogDescription></DialogHeader></DialogContent></Dialog>;
};
export default EditInvoiceDialog;
