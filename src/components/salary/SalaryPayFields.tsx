// Ô sổ quỹ, ngày chi, ghi chú và ảnh chứng từ khi trả lương: một chỗ cho cả bốn nơi bấm trả (một người, hàng loạt; máy tính,
// điện thoại). `dark`: tấm trượt nền tối của màn điện thoại.
import { useId } from "react";
import { AnhChungTu } from "@/components/thu-chi/AnhChungTu";
import { todayISO } from "@/lib/collect";
import { salaryDarkInput, salaryDarkLabel } from "./salaryMobileStyles";
import type { SalaryPayForm } from "./useSalaryPayForm";
import type { useSalaryFormFeedback } from "./useSalaryFormFeedback";

export function SalaryPayFields({ form, feedback, disabled = false, dark = false }: {
  form: SalaryPayForm;
  feedback: Pick<ReturnType<typeof useSalaryFormFeedback>, "field" | "issue" | "saving">;
  disabled?: boolean;
  dark?: boolean;
}) {
  const id = useId();
  const locked = disabled || feedback.saving;
  const row = dark ? undefined : "sal-field";
  const label = dark ? salaryDarkLabel : undefined;
  const input = dark ? { style: salaryDarkInput } : { className: "sal-input" };
  const evidence = <AnhChungTu evidence={form.evidence} disabled={locked} confirmLabel="Chi" error={feedback.issue("evidenceIds")} />;
  return (
    <>
      <div className={row}>
        <label htmlFor={`${id}-account`} className={label}>Chi từ sổ</label>
        <select id={`${id}-account`} {...(dark ? { style: salaryDarkInput } : { className: "sal-select", style: { height: 40 } })} {...feedback.field("account")}
          value={form.account} onChange={(e) => form.setAccount(e.target.value)} disabled={locked}>
          {!form.account && <option value="">{form.accounts.length ? "Chọn sổ quỹ" : "Bạn không giữ sổ quỹ nào"}</option>}
          {form.accounts.map((a) => <option key={a.id} value={a.id} style={dark ? { color: "#000" } : undefined}>{a.name}</option>)}
        </select>{feedback.issue("account")}
      </div>
      <div className={row}>
        <label htmlFor={`${id}-date`} className={label}>Ngày chi</label>
        <input id={`${id}-date`} type="date" max={todayISO()} {...(dark ? { style: { ...salaryDarkInput, colorScheme: "dark" } } : { className: "sal-input mono" })} {...feedback.field("date")}
          value={form.date} onChange={(e) => form.setDate(e.target.value)} disabled={locked} />{feedback.issue("date")}
      </div>
      <div className={row}>
        <label htmlFor={`${id}-note`} className={label}>Ghi chú</label>
        <input id={`${id}-note`} {...input} value={form.note} onChange={(e) => form.setNote(e.target.value)} disabled={locked} />
      </div>
      {dark ? <div className="rounded-[13px] bg-background p-3 text-foreground">{evidence}</div> : evidence}
    </>
  );
}
