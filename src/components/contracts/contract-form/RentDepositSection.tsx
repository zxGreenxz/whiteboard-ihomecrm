import { useState } from "react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { computeFirstBillingMonth, validateFirstBillingPeriod } from "@/lib/firstInvoiceBuilder";
import { formatISODateVN, monthEndOf } from "@/lib/vnDate";

import {flattenFieldErrors} from '@/lib/formErrors';
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { DateInput } from "@/components/ui/date-input";
import { CurrencyInput } from "@/components/ui/currency-input";
import { LockedCurrencyInput } from "@/components/ui/locked-currency-input";
import { NumberInput } from "@/components/ui/number-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { CalendarDays, Plus, Trash2 } from "lucide-react";

import type { PaymentCycle } from "@/types/contract";
import { PAYMENT_CYCLE_LABELS } from "@/types/contract";
// Ô tiền trong form dùng hậu tố "đ" (CurrencyInput), nên hint kèm theo cũng
// phải là formatVND của utils — KHÔNG dùng formatVND của ./types (ký hiệu ₫).
import { formatCurrency, formatVND as formatMoneyPlain } from "@/lib/utils";
import AttachmentUpload from "@/components/income-expenses/AttachmentUpload";
import { SearchableSelect } from "@/components/ui/searchable-select";

import { depositAdjustmentHint } from "@/lib/contractPriceAdjustment";

import { formatVND } from "./types";
import type { ContractFormState } from "./useContractFormState";
import { ConnectedRentSupportScheduleEditor } from './ConnectedRentSupportScheduleEditor';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { canUse } from '@/lib/permissionPages';
import { ExitSupportField } from './ExitSupportField';

type RentDepositSectionProps = Pick<
  ContractFormState,
  | "form"
  | "selectedBuildingId"
  | "contractId"
  | "hasPersistedRentSupport"
  | "readonlySupportSchedule"
  | "isEditMode"
  | "roomDefaultRent"
  | "rentDiffersFromRoom"
  | "rentUnlocked"
  | "unlockRent"
  | "depositUnlocked"
  | "unlockDeposit"
  | "depositAdjustment"
  | "depositRemaining"
  | "depositShortfall"
  | "depositDebtMode"
  | "depositRows"
  | "depositPaidTotal"
  | "orphanDepositVouchers"
  | "depositAccountsPending"
  | "accounts"
  | "authUser"
  | "addDepositRow"
  | "updateDepositRow"
  | "removeDepositRow"
> & Partial<Pick<ContractFormState, "exitSupport" | "roomHold">> & { onAttachmentPending?: (pending: boolean) => void };

/** ===== Section 3: Tiền thuê & Tiền cọc ===== (JSX chuyển NGUYÊN VĂN) */
export function RentDepositSection({
  form,
  selectedBuildingId,
  contractId,
  hasPersistedRentSupport,
  readonlySupportSchedule,
  isEditMode,
  roomDefaultRent,
  rentDiffersFromRoom,
  rentUnlocked,
  unlockRent,
  depositUnlocked,
  unlockDeposit,
  depositAdjustment,
  depositRemaining,
  depositShortfall,
  depositDebtMode,
  depositRows,
  depositPaidTotal,
  orphanDepositVouchers,
  accounts,
  depositAccountsPending,
  authUser,
  addDepositRow,
  updateDepositRow,
  onAttachmentPending,
  removeDepositRow,
  exitSupport,
  roomHold,
}: RentDepositSectionProps) {
  const [warningDate, setWarningDate] = useState("");
  const rowErrors=flattenFieldErrors(form.formState.errors);
  const { data: permissions } = useMyPermissions();
  const canConvertSupport = canUse(permissions, 'income_expenses', 'view', selectedBuildingId) && canUse(permissions, 'income_expenses', 'create', selectedBuildingId);
  const depositHint = depositAdjustmentHint(depositAdjustment);
  const showLegacyDiscount = (form.watch('discount_months') ?? 0) > 0
    && !hasPersistedRentSupport && !readonlySupportSchedule && !form.watch('rent_support');
  return (
    <div className="space-y-4">
      <fieldset disabled={!!readonlySupportSchedule} className="space-y-4">
      <h3 className="text-sm font-semibold text-foreground border-b pb-2">
        Tiền thuê & Tiền cọc
      </h3>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Tiền thuê — mặc định = giá niêm yết của phòng, khoá xám; bấm bút
            chì để ký giá khác. Giá lệch sẽ vào lịch sử giá của phòng. */}
        <FormField
          control={form.control}
          name="rent_price"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Tiền thuê</FormLabel>
              <FormControl>
                <LockedCurrencyInput
                  ref={field.ref}
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  name={field.name}
                  locked={!rentUnlocked}
                  onUnlock={unlockRent}
                  unlockLabel="Sửa tiền thuê"
                />
              </FormControl>
              {roomDefaultRent > 0 && (
                <p
                  className={
                    rentDiffersFromRoom
                      ? "text-xs text-amber-600 dark:text-amber-500"
                      : "text-xs text-muted-foreground"
                  }
                >
                  {rentDiffersFromRoom
                    ? `Khác giá mặc định của phòng (${formatMoneyPlain(roomDefaultRent)}) — thay đổi này được ghi vào lịch sử giá của phòng.`
                    : `Giá mặc định của phòng: ${formatMoneyPlain(roomDefaultRent)}`}
                </p>
              )}
              <FormMessage />
            </FormItem>
          )}
        />

        {/* Chu kỳ thanh toán */}
        <FormField
          control={form.control}
          name="payment_cycle"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Chu kỳ thanh toán</FormLabel>
              <Select
                value={field.value}
                onValueChange={field.onChange}
              >
                <FormControl>
                  <SelectTrigger ref={field.ref} onBlur={field.onBlur}>
                    <SelectValue placeholder="Chọn chu kỳ" />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {(
                    Object.entries(PAYMENT_CYCLE_LABELS) as [
                      PaymentCycle,
                      string,
                    ][]
                  ).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )}
        />

        {/* Ngày bắt đầu tính tiền */}
        <FormField
          control={form.control}
          name="start_billing_date"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Ngày BĐ tính tiền</FormLabel>
              <FormControl>
                <DateInput
                  ref={field.ref}
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  name={field.name}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="end_billing_date"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Đến ngày</FormLabel>
              <FormControl>
                <DateInput
                  {...field}
                  value={field.value ?? ""}
                  onChange={date => {
                    field.onChange(date);
                    // Chỉ nhắc khi người dùng chọn hoặc nhập đủ ngày, tránh bật lúc mở nháp hay tự điền.
                    if (!isEditMode && date && date !== monthEndOf(date)) setWarningDate(date);
                  }}
                />
              </FormControl>
              <FormMessage />
              {warningDate && warningDate === field.value && !isEditMode && (
                <MonthEndWarning form={form} date={warningDate} onClose={() => setWarningDate("")} />
              )}
            </FormItem>
          )}
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Tiền cọc — mặc định bám tiền thuê, khoá xám; bấm bút chì để chỉnh
            theo thoả thuận. Lệch mặc định thì cảnh báo rõ tăng/giảm ngay dưới
            ô và ghi 1 dòng "[Điều chỉnh cọc]" vào ghi chú HĐ để lọc sau này. */}
        <FormField
          control={form.control}
          name="total_deposit"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Tiền cọc</FormLabel>
              <FormControl>
                <LockedCurrencyInput
                  ref={field.ref}
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  name={field.name}
                  locked={!depositUnlocked}
                  onUnlock={unlockDeposit}
                  unlockLabel="Sửa tiền cọc"
                />
              </FormControl>
              {depositHint ? (
                <p className="text-xs font-medium text-amber-600 dark:text-amber-500">
                  {depositHint}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Mặc định bằng tiền thuê — bấm bút chì để chỉnh.
                </p>
              )}
              <FormMessage />
            </FormItem>
          )}
        />

        {/* Tiền cọc phải đóng (calculated readonly) — gộp vào HĐ tháng đầu */}
        <div className="space-y-2">
          <Label>Tiền cọc phải đóng (gộp vào hoá đơn)</Label>
          <Input
            type="text"
            readOnly
            className="bg-muted"
            value={formatVND(depositRemaining)}
          />
        </div>
      </div>

      {/* Đã đặt cọc — chỉ ghi cọc khách ĐÃ ĐƯA TIỀN MẶT (giữ chỗ trước /
          đưa thêm lúc ký): mỗi dòng [số tiền | sổ quỹ | ngày | ảnh] → 1
          phiếu thu cọc (is_deposit) vào sổ thật. Phần cọc CÒN LẠI tự gộp
          vào hoá đơn tháng đầu (thu cùng hoá đơn, tách phiếu khi thu). */}
      {!isEditMode && (
        <div className="space-y-3" data-field-name="orphan_deposits">
          {(form.formState.errors as Record<string, { message?: string }>).orphan_deposits?.message && (
            <p role="alert" className="text-sm font-medium text-destructive">{(form.formState.errors as Record<string, { message?: string }>).orphan_deposits?.message}</p>
          )}
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label>Đã đặt cọc (khách đã đưa tiền mặt)</Label>
              <p className="text-xs text-muted-foreground">
                Cọc còn thiếu tự gộp vào hoá đơn tháng đầu — chỉ thêm
                dòng nếu khách đưa tiền mặt cọc lúc ký.
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={depositAccountsPending}
              onClick={() => addDepositRow()}
            >
              <Plus className="h-4 w-4 mr-1" />
              {depositAccountsPending ? "Đang tải sổ quỹ…" : "Thêm lần cọc"}
            </Button>
          </div>

          {/* Phiếu cọc cũ của phòng (giữ chỗ / cọc trước) — XÁM, chỉ xem.
              RPC nhận ID rõ ràng và gắn cùng transaction; không tạo lại. */}
          {roomHold?.hint && <p className="text-sm">Tên gợi nhớ khi nhận cọc: {roomHold.hint}</p>}
          {orphanDepositVouchers.map((v) => (
            <div
              key={v.id}
              className="grid grid-cols-1 md:grid-cols-[1fr_1.5fr_auto] gap-2 items-center rounded-md border bg-muted/50 px-3 py-2 text-sm text-muted-foreground"
            >
              <span className="tabular-nums">
                {formatVND(v.total_amount)}
              </span>
              <span className="truncate">
                {v.code ? `${v.code} — ` : ""}
                {v.name}
              </span>
              <span className="text-xs whitespace-nowrap">
                {v.voucher_date}
                {v.outsideWindow ? " · ngoài kỳ nhận cọc" : v.received
                  ? " · đã thu"
                  : " · chưa xác nhận tiền vào quỹ"}
              </span>
            </div>
          ))}

          {/* Dòng nhập mới */}
          {depositRows.map((r,index) => (
            <div key={r.uid} className="rounded-md border p-3 space-y-2">
              <p className="text-sm font-medium">Lần cọc {index+1}</p>
              <div className="grid grid-cols-1 md:grid-cols-[1fr_1fr_1fr_auto] gap-2 items-center">
                <div>
                <CurrencyInput
                  name={`deposit_rows.${r.uid}.amount`}
                  aria-label={`Lần cọc ${index+1}: số tiền`}
                  aria-invalid={!!rowErrors[`deposit_rows.${r.uid}.amount`]}
                  aria-describedby={rowErrors[`deposit_rows.${r.uid}.amount`]?`deposit-${r.uid}-amount-error`:undefined}
                  value={r.amount}
                  onChange={(v) =>
                    updateDepositRow(r.uid, { amount: v ?? 0 })
                  }
                />
                {rowErrors[`deposit_rows.${r.uid}.amount`]&&<p id={`deposit-${r.uid}-amount-error`} role="alert" className="mt-1 text-sm text-destructive">{rowErrors[`deposit_rows.${r.uid}.amount`]}</p>}
                </div>
                <div>
                <SearchableSelect
                  name={`deposit_rows.${r.uid}.account_id`}
                  aria-label={`Lần cọc ${index+1}: sổ quỹ`}
                  aria-invalid={!!rowErrors[`deposit_rows.${r.uid}.account_id`]}
                  aria-describedby={rowErrors[`deposit_rows.${r.uid}.account_id`]?`deposit-${r.uid}-account-error`:undefined}
                  placeholder="Sổ quỹ"
                  value={r.account_id}
                  onValueChange={(v) =>
                    updateDepositRow(r.uid, { account_id: v })
                  }
                  options={accounts.map((a) => ({
                    value: a.id,
                    label: a.name,
                    keywords: a.code,
                  }))}
                />
                {rowErrors[`deposit_rows.${r.uid}.account_id`]&&<p id={`deposit-${r.uid}-account-error`} role="alert" className="mt-1 text-sm text-destructive">{rowErrors[`deposit_rows.${r.uid}.account_id`]}</p>}
                </div>
                <div>
                <DateInput
                  name={`deposit_rows.${r.uid}.received_date`}
                  aria-label={`Lần cọc ${index+1}: ngày nhận`}
                  aria-invalid={!!rowErrors[`deposit_rows.${r.uid}.received_date`]}
                  aria-describedby={rowErrors[`deposit_rows.${r.uid}.received_date`]?`deposit-${r.uid}-date-error`:undefined}
                  value={r.received_date}
                  onChange={(iso) =>
                    updateDepositRow(r.uid, { received_date: iso })
                  }
                />
                {rowErrors[`deposit_rows.${r.uid}.received_date`]&&<p id={`deposit-${r.uid}-date-error`} role="alert" className="mt-1 text-sm text-destructive">{rowErrors[`deposit_rows.${r.uid}.received_date`]}</p>}
                </div>
                <Button
                  aria-label={`Xóa lần cọc ${index+1}`}
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="text-destructive hover:text-destructive"
                  onClick={() => removeDepositRow(r.uid)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              {authUser?.id && (
                <AttachmentUpload
                  onPendingChange={onAttachmentPending}
                  attachments={r.images}
                  onChange={(urls) =>
                    updateDepositRow(r.uid, { images: urls })
                  }
                  userId={authUser.id}
                />
              )}
            </div>
          ))}

          {exitSupport && <ExitSupportField exitSupport={exitSupport}
            onAmountChange={() => form.clearErrors('transfer_support_amount' as never)} />}

          <div className="flex items-center justify-between text-sm px-1">
            <span className="text-muted-foreground">Tổng đã đặt cọc
              {!!exitSupport?.applied && <> (gồm {formatVND(exitSupport.applied)} khách cũ hỗ trợ)</>}</span>
            <span className="font-medium tabular-nums">
              {formatVND(depositPaidTotal)}
            </span>
          </div>
        </div>
      )}

      {/* Xử lý thiếu cọc — chặn ký khi khách chưa đóng đủ cọc. Chọn
          "Đóng đủ trong hoá đơn" (cọc còn thiếu GỘP vào hoá đơn tháng
          đầu, thu cùng hoá đơn rồi tách phiếu cọc khi thanh toán) hoặc
          "Nợ cọc" (theo dõi nợ + nhắc, không vào hoá đơn). Chỉ hiện
          khi tạo mới & thiếu cọc. */}
      {!isEditMode && depositShortfall && (
        <Alert variant="destructive" className="space-y-3">
          <AlertDescription className="space-y-3">
            <div>
              <p className="font-medium">
                Khách chưa đóng đủ cọc — còn thiếu{" "}
                {formatCurrency(depositRemaining)}
              </p>
              <p className="text-xs">
                Chọn "Đóng đủ trong hoá đơn" để gộp cọc còn thiếu vào
                hoá đơn tháng đầu (thu cùng hoá đơn), hoặc "Nợ cọc" để
                theo dõi nợ. Chọn cách xử lý để lưu hợp đồng.
              </p>
            </div>

            <FormField
              control={form.control}
              name="deposit_debt_mode"
              render={({ field }) => (
                <FormItem className="space-y-2">
                  <FormControl>
                    <RadioGroup
                      value={field.value ?? ""}
                      onValueChange={field.onChange}
                      className="gap-2"
                    >
                      <label className="flex items-start gap-2 cursor-pointer">
                        <RadioGroupItem
                          value="FIRST_INVOICE"
                          className="mt-0.5"
                        />
                        <span className="text-sm">
                          <span className="font-medium">
                            Đóng đủ trong hoá đơn
                          </span>{" "}
                          — cọc còn thiếu tính vào hoá đơn tháng đầu,
                          thu cùng hoá đơn (tự tách phiếu cọc khi thu).
                        </span>
                      </label>
                      <label className="flex items-start gap-2 cursor-pointer">
                        <RadioGroupItem value="DEBT" className="mt-0.5" />
                        <span className="text-sm">
                          <span className="font-medium">Nợ cọc</span>{" "}
                          — KHÔNG vào hoá đơn; theo dõi &amp; nhắc khách
                          bổ sung cọc sau.
                        </span>
                      </label>
                    </RadioGroup>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {depositDebtMode === "DEBT" && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <FormField
                  control={form.control}
                  name="deposit_debt_reason"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Lý do cho nợ cọc</FormLabel>
                      <FormControl>
                        <Textarea
                          rows={2}
                          placeholder="VD: khách hẹn bổ sung sau khi nhận lương"
                          value={field.value ?? ""}
                          onChange={field.onChange}
                          onBlur={field.onBlur}
                          name={field.name}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="deposit_topup_due_date"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Hẹn bổ sung cọc</FormLabel>
                      <FormControl>
                        <DateInput
                  ref={field.ref}
                          value={field.value ?? ""}
                          onChange={field.onChange}
                          onBlur={field.onBlur}
                          name={field.name}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
            )}
          </AlertDescription>
        </Alert>
      )}

      {showLegacyDiscount && <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <p className="text-xs md:col-span-2">Giảm tiền thuê cũ (LEGACY). Chuyển sang lịch mới cần kiểm tra tháng/kỳ trước khi lưu.</p>
        {/* Số tháng giảm */}
        <FormField
          control={form.control}
          name="discount_months"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Số tháng giảm</FormLabel>
              <FormControl>
                <NumberInput
                  min={0}
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  name={field.name}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        {/* Số tiền giảm/tháng */}
        <FormField
          control={form.control}
          name="discount_amount_per_month"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Số tiền giảm/tháng</FormLabel>
              <FormControl>
                <CurrencyInput
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  name={field.name}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        {!isEditMode && canConvertSupport && <Button type="button" variant="outline" onClick={() => {
          form.setValue('rent_support', { version: 2, start_billing_month: (form.getValues('start_billing_date') || form.getValues('start_date') || '').slice(0, 7), payer: 'BUILDING', sale_party_id: null, deduction_policy: 'COMMISSION_ONLY', collection_mode: 'UPFRONT_COMMITTED', segments: [{ month_count: form.getValues('discount_months') || 1, monthly_amount: String(form.getValues('discount_amount_per_month') || 0) }] }, { shouldDirty: true });
          form.setValue('discount_months', 0, { shouldDirty: true }); form.setValue('discount_amount_per_month', 0, { shouldDirty: true });
        }}>Đối chiếu và chuyển sang lịch hỗ trợ</Button>}
      </div>}
      </fieldset>
      {!showLegacyDiscount && <ConnectedRentSupportScheduleEditor form={form} buildingId={selectedBuildingId} contractId={contractId} readonlySchedule={readonlySupportSchedule} signed={hasPersistedRentSupport || isEditMode}/>}
    </div>
  );
}

function MonthEndWarning({ form, date, onClose }: Pick<ContractFormState, "form"> & { date: string; onClose: () => void }) {
  const { start_billing_date, start_date, end_date } = form.getValues();
  const start = start_billing_date || start_date;
  const lastDay = monthEndOf(date);
  const lastLabel = formatISODateVN(lastDay);
  const canApply = (!end_date || lastDay <= end_date) && (!start || lastDay >= start)
    && (!start_date || lastDay >= start_date);
  const currentMonth = start && canApply && validateFirstBillingPeriod(start, date).ok
    ? computeFirstBillingMonth(start, date) : "";
  const monthChanges = currentMonth && currentMonth !== lastDay.slice(0, 7);

  return (
    <AlertDialog open onOpenChange={open => { if (!open) onClose(); }}>
      <AlertDialogContent
        className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-lg"
        onCloseAutoFocus={event => {
          event.preventDefault();
          form.setFocus("end_billing_date");
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <CalendarDays className="h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />
            Kiểm tra ngày cuối tháng
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-left">
              <p>Tháng {lastLabel.slice(3)} kết thúc vào ngày <strong className="text-foreground">{lastLabel}</strong>.</p>
              {canApply ? (
                <>
                  {monthChanges && (
                    <p>Giữ ngày {formatISODateVN(date)} sẽ ghi nhận hóa đơn đầu tiên vào kỳ <strong className="text-foreground">{currentMonth.slice(5)}/{currentMonth.slice(0, 4)}</strong> thay vì kỳ {lastLabel.slice(3)}.</p>
                  )}
                  <p>Vui lòng chọn lại đúng ngày cuối tháng và kiểm tra số tiền sau khi đổi ngày.</p>
                </>
              ) : (
                <p>Ngày này nằm ngoài thời hạn hợp đồng. Vui lòng kiểm tra lại kỳ tính tiền.</p>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel type="button">Giữ nguyên</AlertDialogCancel>
          {canApply && (
            <AlertDialogAction type="button" onClick={() => {
              form.setValue("end_billing_date", lastDay, { shouldDirty: true, shouldTouch: true, shouldValidate: true });
            }}>
              Chọn {lastLabel}
            </AlertDialogAction>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
