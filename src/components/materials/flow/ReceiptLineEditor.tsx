import { ChevronDown, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CurrencyInput } from "@/components/ui/currency-input";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { matchMaterial } from "@/lib/materials/match";
import { formatQuantity } from "@/lib/materials/quantity";
import { validateReceiptDraft } from "@/lib/materials/receiptDraft";
import type { FlowVoucher, MatchMaterial, ReceiptDraft, ReceiptDraftLine } from "@/types/materialFlow";
import MaterialSearchPicker from "./MaterialSearchPicker";
import QuantityStepper, { QuantityInput } from "./QuantityStepper";
import ReceiptUsedMessage from "./ReceiptUsedMessage";
import { patchLine, setQuantity } from "./ReceiptDraftUtils";

type ReceiptProblem = ReturnType<typeof validateReceiptDraft>[number];

interface ReceiptLineEditorProps {
  voucher: FlowVoucher;
  draft: ReceiptDraft;
  line: ReceiptDraftLine;
  lineIndex: number;
  materials: MatchMaterial[];
  pickerKey: string | null;
  busy: boolean;
  problems: ReceiptProblem[];
  onChange: (draft: ReceiptDraft) => void;
  onPickerChange: (key: string | null) => void;
  onRemove: (key: string) => void;
}

const lineUnit = (line: ReceiptDraftLine, materials: readonly MatchMaterial[]) => {
  if (line.material_id) return materials.find((item) => item.id === line.material_id)?.unit ?? "";
  return line.new_material?.unit ?? "";
};

const materialLabel = (line: ReceiptDraftLine, material: MatchMaterial | undefined): string => {
  if (line.material_id) return material?.name ?? (line.source_text.trim() || "Chưa chọn món");
  if (line.new_material) return `Món mới, sẽ tạo trong kho: ${line.new_material.name}`;
  const source = line.source_text.trim();
  return source ? `Chưa rõ món “${source}”` : "Chưa chọn món";
};

interface MaterialSectionProps {
  voucher: FlowVoucher;
  draft: ReceiptDraft;
  line: ReceiptDraftLine;
  materials: MatchMaterial[];
  pickerKey: string | null;
  busy: boolean;
  lineProblems: ReceiptProblem[];
  onChange: (draft: ReceiptDraft) => void;
  onPickerChange: (key: string | null) => void;
  onRemove: (key: string) => void;
}

function ReceiptLineMaterialSection({
  draft, line, materials, pickerKey, busy, lineProblems, onChange, onPickerChange, onRemove,
}: MaterialSectionProps) {
  const material = materials.find((item) => item.id === line.material_id);
  const quick = !line.material_id && !line.new_material
    ? matchMaterial(line.source_text, { materials, aliases: [] }).others
      .map((id) => materials.find((item) => item.id === id))
      .filter((item): item is MatchMaterial => Boolean(item))
    : [];
  const label = materialLabel(line, material);
  const setMaterial = (materialId: string) => {
    onChange(patchLine(draft, line.key, (current) => ({ ...current, material_id: materialId, match: "manual" })));
  };
  const unresolved = !line.material_id && !line.new_material;
  const materialProblem = lineProblems.find((problem) => problem.field === "material");
  return <>
    <div className="flex items-center justify-between gap-2">
      {unresolved ? (
        <div
          id={`material-${line.key}`}
          tabIndex={-1}
          className="min-w-0 flex-1 break-words text-base font-medium text-amber-700 outline-none"
          aria-invalid={materialProblem ? true : undefined}
        >
          {label}
        </div>
      ) : (
        <Button
          type="button"
          variant="link"
          className="h-auto min-h-10 min-w-0 flex-1 justify-start p-0 text-left text-base font-medium leading-snug"
          disabled={busy}
          id={`material-${line.key}`}
          aria-invalid={materialProblem ? true : undefined}
          onClick={() => onPickerChange(pickerKey === line.key ? null : line.key)}
        >
          <span className="min-w-0 break-words">{label}</span>
          <Pencil className="size-4 shrink-0 text-muted-foreground" />
        </Button>
      )}
      {draft.lines.length > 1 && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-10 w-10 text-destructive"
          aria-label="Bỏ món này"
          disabled={busy}
          onClick={() => onRemove(line.key)}
        >
          <Trash2 className="size-4" />
        </Button>
      )}
    </div>
    {materialProblem && <p role="alert" className="text-sm text-destructive">{materialProblem.message}</p>}
    {unresolved && (
      <div className="mt-1 flex flex-wrap gap-2">
        {quick.map((found) => (
          <Button key={found.id} type="button" variant="outline" className="h-auto min-h-10 px-3"
            disabled={busy} onClick={() => setMaterial(found.id)}>
            {found.name}
          </Button>
        ))}
        <Button type="button" variant="ghost" className="h-auto min-h-10 px-3 text-primary" disabled={busy} onClick={() => onPickerChange(line.key)}>
          Chọn món
        </Button>
      </div>
    )}
    {pickerKey === line.key && (
      <MaterialSearchPicker
        materials={materials}
        value={line.material_id}
        newName={line.new_material?.name}
        initialQuery={line.source_text}
        disabled={busy}
        onClose={() => onPickerChange(null)}
        onPick={(id) => {
          onChange(patchLine(draft, line.key, (current) => ({ ...current, material_id: id, new_material: null, match: "manual" })));
          onPickerChange(null);
        }}
        onCreate={(materialInput) => {
          onChange(patchLine(draft, line.key, (current) => ({ ...current, material_id: null, new_material: materialInput, match: "manual" })));
          onPickerChange(null);
        }}
      />
    )}
    {line.new_material && (
      <div className="flex items-center gap-2">
        <Label htmlFor={`unit-${line.key}`} className="shrink-0">Đơn vị</Label>
        <Input
          id={`unit-${line.key}`}
          aria-label="Đơn vị"
          className="w-28"
          value={line.new_material.unit}
          disabled={busy}
          onChange={(event) => onChange(patchLine(draft, line.key, (current) => ({
            ...current,
            new_material: current.new_material ? { ...current.new_material, unit: event.target.value } : null,
          })))}
        />
      </div>
    )}
  </>;
}

function ReceiptLineNumbers({ line, draft, materials, busy, lineProblems, onChange }: {
  line: ReceiptDraftLine;
  draft: ReceiptDraft;
  materials: MatchMaterial[];
  busy: boolean;
  lineProblems: ReceiptProblem[];
  onChange: (draft: ReceiptDraft) => void;
}) {
  const quantityProblem = lineProblems.find((problem) => problem.field === "quantity");
  const amountProblem = lineProblems.find((problem) => problem.field === "amount");
  return <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-3">
    <div>
      <Label htmlFor={`qty-${line.key}`}>
        Số lượng {line.quantity_guessed && <span className="text-xs text-muted-foreground">đoán</span>}
      </Label>
      <QuantityStepper
        id={`qty-${line.key}`}
        value={line.quantity}
        unit={lineUnit(line, materials)}
        disabled={busy}
        invalid={Boolean(quantityProblem)}
        onChange={(value) => onChange(setQuantity(draft, line.key, value))}
      />
      {quantityProblem && <p role="alert" className="text-sm text-destructive">{quantityProblem.message}</p>}
    </div>
    <div>
      <Label htmlFor={`amount-${line.key}`}>
        Thành tiền {line.amount_estimated && <span className="text-xs text-muted-foreground">ước tính</span>}
      </Label>
      <CurrencyInput
        id={`amount-${line.key}`}
        aria-label="Thành tiền"
        value={line.line_total}
        disabled={busy}
        aria-invalid={amountProblem ? true : undefined}
        onChange={(value) => onChange(patchLine(draft, line.key, (current) => ({
          ...current, line_total: Math.round(value), amount_estimated: false,
        })))}
      />
      {amountProblem && <p role="alert" className="text-sm text-destructive">{amountProblem.message}</p>}
    </div>
  </div>;
}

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

function ReceiptLineUse({ line, draft, voucher, materials, busy, lineProblems, onChange }: {
  line: ReceiptDraftLine;
  draft: ReceiptDraft;
  voucher: FlowVoucher;
  materials: MatchMaterial[];
  busy: boolean;
  lineProblems: ReceiptProblem[];
  onChange: (draft: ReceiptDraft) => void;
}) {
  const useProblem = lineProblems.find((problem) => problem.field === "use");
  const changeUse = (value: string) => {
    const use = selectedUse(value, line.quantity ?? 0);
    onChange(patchLine(draft, line.key, (current) => ({ ...current, use })));
  };
  const changeUsedQuantity = (value: number | null) => {
    onChange(patchLine(draft, line.key, (current) => current.use ? {
      ...current,
      use: { ...current.use, quantity: Math.min(current.quantity ?? 0, value ?? 0) },
    } : current));
  };
  const unit = lineUnit(line, materials);
  const quantity = line.quantity ?? 0;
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

export default function ReceiptLineEditor({
  voucher, draft, line, lineIndex, materials, pickerKey, busy, problems, onChange, onPickerChange, onRemove,
}: ReceiptLineEditorProps) {
  const lineProblems = problems.filter((problem) => problem.key === line.key);
  return <div role="group" aria-label={`Món ${lineIndex + 1}`} className="space-y-3 rounded-lg border bg-card p-3">
    <ReceiptLineMaterialSection
      voucher={voucher}
      draft={draft}
      line={line}
      materials={materials}
      pickerKey={pickerKey}
      busy={busy}
      lineProblems={lineProblems}
      onChange={onChange}
      onPickerChange={onPickerChange}
      onRemove={onRemove}
    />
    <ReceiptLineNumbers line={line} draft={draft} materials={materials} busy={busy} lineProblems={lineProblems} onChange={onChange} />
    <ReceiptLineUse line={line} draft={draft} voucher={voucher} materials={materials} busy={busy} lineProblems={lineProblems} onChange={onChange} />
    <ReceiptUsedMessage line={line} voucher={voucher} />
  </div>;
}
