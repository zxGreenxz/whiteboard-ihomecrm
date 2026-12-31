import { ChevronDown } from "lucide-react";
import { Label } from "@/components/ui/label";
import { formatQuantity } from "@/lib/materials/quantity";
import type { DraftProblem, FlowVoucher, ReceiptDraft, ReceiptDraftLine } from "@/types/materialFlow";
import { QuantityInput } from "./QuantityStepper";
import { patchLine } from "./ReceiptDraftUtils";

const useValue = (line: ReceiptDraftLine) => {
  if (line.use?.target === "JOB") return `JOB:${line.use.job_id}`;
  if (line.use?.target === "PLACE") return "PLACE";
  return "STOCK";
};

const selectedUse = (value: string, quantity: number) => {
  if (value === "STOCK") return null;
  if (value === "PLACE") return { target: "PLACE" as const, quantity };
  return { target: "JOB" as const, job_id: value.slice(4), quantity };
};

export default function ReceiptLineUse({ line, draft, voucher, unit, busy, lineProblems, onChange }: {
  line: ReceiptDraftLine;
  draft: ReceiptDraft;
  voucher: FlowVoucher;
  unit: string;
  busy: boolean;
  lineProblems: DraftProblem[];
  onChange: (draft: ReceiptDraft) => void;
}) {
  const useProblem = lineProblems.find((problem) => problem.field === "use");
  const quantity = line.quantity ?? 0;
  const changeUse = (value: string) => {
    const use = selectedUse(value, line.use?.quantity ?? quantity);
    onChange(patchLine(draft, line.key, (current) => ({
      ...current, use, use_wanted: current.use ? current.use_wanted : "all",
    })));
  };
  const changeUsedQuantity = (value: number | null) => {
    const wanted = value ?? 0;
    onChange(patchLine(draft, line.key, (current) => current.use ? {
      ...current,
      use_wanted: wanted === quantity ? "all" : wanted,
      use: { ...current.use, quantity: Math.min(quantity, wanted) },
    } : current));
  };
  const usedQuantity = line.use?.quantity ?? 0;
  return <div>
    <Label htmlFor={`use-${line.key}`}>Dùng cho</Label>
    <div className="relative">
      <select
        id={`use-${line.key}`}
        aria-label="Dùng cho"
        className="h-11 w-full appearance-none truncate rounded-md border border-input bg-background pl-3 pr-9 text-base md:text-sm"
        disabled={busy}
        value={useValue(line)}
        aria-invalid={useProblem ? true : undefined}
        onChange={(event) => changeUse(event.target.value)}
      >
        <option value="STOCK">Cất vào kho</option>
        {!voucher.building_is_virtual && voucher.room_id && (
          <option value="PLACE">Tại {voucher.room_name ?? voucher.building_name}, không kèm việc</option>
        )}
        {!voucher.building_is_virtual && !voucher.room_id && voucher.building_name && (
          <option value="PLACE">Tại {voucher.building_name}, không kèm việc</option>
        )}
        {voucher.jobs.map((job) => (
          <option key={job.id} value={`JOB:${job.id}`}>
            Việc: {job.title} ({job.room_name ?? voucher.building_code ?? ""})
          </option>
        ))}
      </select>
      <ChevronDown aria-hidden className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
    </div>
    {line.use && line.quantity !== null && line.quantity > 1 && (
      <div className="mt-2 flex items-center gap-2 text-sm">
        <Label htmlFor={`used-${line.key}`} className="shrink-0">Dùng ngay</Label>
        <QuantityInput
          id={`used-${line.key}`}
          label="Dùng ngay"
          value={line.use.quantity ?? null}
          disabled={busy}
          invalid={Boolean(useProblem)}
          onChange={changeUsedQuantity}
        />
        <span className="min-w-0 text-muted-foreground">trong {formatQuantity(quantity)} {unit}
          {usedQuantity < quantity ? `, cất kho ${formatQuantity(quantity - usedQuantity)}` : ""}</span>
      </div>
    )}
    {useProblem && <p role="alert" className="text-sm text-destructive">{useProblem.message}</p>}
  </div>;
}
