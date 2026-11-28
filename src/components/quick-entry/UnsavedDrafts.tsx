import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { QuickEntryController } from "@/hooks/quick-entry/useQuickEntryController";
import { isLocked } from "@/lib/quickEntry/cardStatus";
import { formatISODateVN } from "@/lib/vnDate";
import { QuickEntryCard } from "./EmbeddedQuickEntry";

export function UnsavedDrafts({ controller }: { controller: QuickEntryController }) {
  const { feed } = controller;
  const [expanded, setExpanded] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string[] | null>(null);
  const [feedback, setFeedback] = useState("");
  const cards = feed.messages.flatMap(m => m.cardIds).map(id => feed.cards[id]).filter(card => card && card.status.kind !== "saved");
  const editableIds = cards.filter(card => !isLocked(card.status)).map(card => card.id);
  const reading = new Set(feed.messages.filter(m => m.reading).flatMap(m => m.cardIds));
  const saveIds = editableIds.filter(id => !reading.has(id) && controller.modes.includes(feed.cards[id].state.draft.mode));
  async function saveAll() {
    setFeedback("");
    try {
      const saved = await feed.saveDrafts(saveIds);
      setFeedback(`Đã lưu ${saved}/${saveIds.length} phiếu.${saved < saveIds.length ? " Mở phiếu còn lại để kiểm tra." : ""}`);
    } catch { setFeedback("Lượt lưu bị gián đoạn. Mở các phiếu còn lại để kiểm tra."); }
  }
  return <section className="space-y-3" aria-label="Phiếu chưa lưu">
    {cards.length ? <>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={feed.savingDrafts || !saveIds.length || !!confirmDelete} onClick={() => void saveAll()}>
          {feed.savingDrafts ? "Đang lưu…" : "Lưu toàn bộ"}
        </Button>
        <Button type="button" variant="outline" disabled={feed.savingDrafts || !editableIds.length || !!confirmDelete}
          onClick={() => { setFeedback(""); setConfirmDelete(editableIds); }}>Xóa toàn bộ</Button>
      </div>
      {confirmDelete && <div role="group" aria-label="Xác nhận xóa nháp" className="space-y-2">
        <p>Xóa {confirmDelete.length} phiếu nháp khỏi thiết bị?</p>
        <div className="flex gap-2"><Button variant="outline" onClick={() => setConfirmDelete(null)}>Quay lại</Button>
          <Button variant="destructive" onClick={() => { feed.discardDrafts(confirmDelete); setConfirmDelete(null); }}>Xác nhận xóa</Button></div>
      </div>}
      {cards.map(card => {
        const draft = card.state.draft;
        const open = expanded === card.id;
        const Icon = open ? ChevronDown : ChevronRight;
        const title = draft.name || draft.lines[0]?.description || "Phiếu chưa có mô tả";
        const amount = draft.lines.reduce((sum, line) => sum + line.amount, 0);
        const status = reading.has(card.id) ? "Đang đọc" : ({ rejected: "Cần kiểm tra", unknown: "Chưa xác nhận", maybe_saved: "Cần đối chiếu", saving: "Đang lưu", reading: "Đang đọc", saved: "", draft: "" })[card.status.kind];
        return <div key={card.id} className="rounded-xl border">
          <button type="button" aria-expanded={open} onClick={() => setExpanded(open ? null : card.id)}
            className="flex w-full items-center gap-2 p-3 text-left">
            <Icon size={18} className="shrink-0" /><span className="min-w-0 flex-1"><strong className="block truncate">{title}</strong>
              <small>{draft.transactionType === "INCOME" ? "Thu" : "Chi"} · {draft.mode === "company" ? "Công ty" : "Cá nhân"} · {formatISODateVN(draft.date)}{status && ` · ${status}`}</small></span>
            <span className="shrink-0 tabular-nums">{amount.toLocaleString("vi-VN")} ₫</span>
          </button>
          {open && <fieldset className="min-w-0 p-2 pt-0" disabled={feed.savingDrafts || !!confirmDelete}>
            <QuickEntryCard controller={controller} card={card} inDialog />
          </fieldset>}
        </div>;
      })}
    </> : <p className="pf-empty">Không có phiếu chưa lưu.</p>}
    {feedback && <p role="status">{feedback}</p>}
  </section>;
}
