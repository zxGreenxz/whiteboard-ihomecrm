// Câu hỏi "trả hoa hồng cho nhân viên bằng cách nào" — dùng chung ở hộp lập phiếu hoa hồng và hộp duyệt phiếu.
// Không chọn sẵn: hai cách khác nhau ở chỗ tiền ra từ đâu, chọn hộ là lặp lại lỗi 22/12/2026.
import type { CommissionPayRoute } from "@/lib/commissionPayRoute";

const OPTIONS: { value: CommissionPayRoute; label: string; hint: string }[] = [
  { value: "PAYROLL", label: "Trả qua lương", hint: "Không ra tiền từ sổ quỹ. Khoản này nằm trong tiền lương chuyển cho nhân viên." },
  { value: "CASHBOOK", label: "Chi từ sổ quỹ", hint: "Người giữ sổ bấm Chi kèm chứng từ. Bảng lương vẫn tính thu nhập nhưng không chuyển lại." },
];

export function CommissionPayRouteField({ name, staffName, value, onChange, error, cashbookBlocked, className }: {
  name: string;
  staffName: string;
  value: CommissionPayRoute | null;
  onChange: (value: CommissionPayRoute) => void;
  error?: string | null;
  /** Lý do không cho chi từ sổ quỹ; có thì lựa chọn đó bị khoá. */
  cashbookBlocked?: string | null;
  className?: string;
}) {
  return (
    <fieldset className={`rounded-md border px-3 py-2.5 text-sm ${error ? "border-destructive" : ""} ${className ?? ""}`} aria-describedby={error ? `${name}-error` : undefined}>
      <legend className="px-1 font-medium">{staffName} hưởng lương — trả hoa hồng bằng cách nào? *</legend>
      <div className="space-y-2">
        {OPTIONS.map((option) => {
          const blocked = option.value === "CASHBOOK" ? cashbookBlocked : null;
          return (
            <label key={option.value} className={`flex items-start gap-2 ${blocked ? "cursor-not-allowed" : "cursor-pointer"}`}>
              <input type="radio" name={name} value={option.value} checked={value === option.value} aria-invalid={!!error} disabled={!!blocked}
                onChange={() => onChange(option.value)} className="mt-1" />
              <span><span className={`font-medium ${blocked ? "text-muted-foreground" : ""}`}>{option.label}</span><span className="block text-xs text-muted-foreground">{blocked ?? option.hint}</span></span>
            </label>
          );
        })}
      </div>
      {error && <p id={`${name}-error`} role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
    </fieldset>
  );
}
