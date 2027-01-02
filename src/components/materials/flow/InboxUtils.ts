import { buildReceiptDraft, draftBalance } from "@/lib/materials/receiptDraft";
import { materialAiKey } from "@/lib/materials/aiRead";
import { formatQuantity } from "@/lib/materials/quantity";
import { formatVND } from "@/lib/utils";
export { formatDate } from "@/lib/formatDate";
import type { FlowVoucher, MaterialMatchData, ReceiptDraft } from "@/types/materialFlow";

export const money = (value: number) => formatVND(value);

export const sectionTitle = (label: string, shown: number, total: number) => {
  const count = formatQuantity(total);
  return total > shown
    ? `${label} · ${count}, đang hiện ${formatQuantity(shown)}`
    : `${label} · ${count}`;
};

export const location = (voucher: FlowVoucher) =>
  [voucher.room_name, voucher.building_name ?? voucher.building_code].filter(Boolean).join(" · ");

export const currentAi = (voucher: FlowVoucher) =>
  voucher.review?.ai_key === materialAiKey(voucher) ? voucher.review.ai : null;

export const draftFor = (voucher: FlowVoucher, data: MaterialMatchData): ReceiptDraft => {
  if (voucher.review?.draft && draftBalance(voucher.review.draft, voucher.total_amount) === 0) return voucher.review.draft;
  return buildReceiptDraft(voucher, data, currentAi(voucher));
};

export const quickAction = (draft?: ReceiptDraft) => {
  if (draft?.suggested === "skip" || draft?.suggested === "waiting") return draft.suggested;
  return draft?.sure && draft.suggested === "receive" ? "receive" : null;
};

const summaryTarget = (line: ReceiptDraft["lines"][number], voucher: FlowVoucher): string => {
  const use = line.use;
  if (!use) return "cất kho";
  const building = voucher.building_code || voucher.building_name;
  if (use.target === "PLACE") {
    const place = voucher.room_name || building;
    return place ? `dùng tại ${place}` : "dùng ngay";
  }
  const job = voucher.jobs.find((item) => item.id === use.job_id);
  return `dùng cho ${job?.room_name || building || job?.title || "công việc"}`;
};

export const summary = (draft: ReceiptDraft, data: MaterialMatchData, voucher: FlowVoucher) => {
  const items = draft.lines.flatMap((line) => {
    const name = line.material_id
      ? data.materials.find((item) => item.id === line.material_id)?.name
      : line.new_material?.name;
    const title = name?.trim() || line.source_text.trim();
    if (!title) return [];
    const text = line.quantity === null ? title : `${title} ×${formatQuantity(line.quantity)}`;
    return [{ text, target: summaryTarget(line, voucher) }];
  });
  const first = items[0];
  if (!first) return "";
  const text = items.every((item) => item.target === first.target)
    ? `${items.map((item) => item.text).join(" · ")}, ${first.target}`
    : items.map((item) => `${item.text}, ${item.target}`).join(" · ");
  return draft.outside_amount > 0 ? `${text} · ${money(draft.outside_amount)} không vào kho` : text;
};
