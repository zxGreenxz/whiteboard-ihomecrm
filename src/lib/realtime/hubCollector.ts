import { allowBackgroundPrefetch } from "@/lib/backgroundPrefetch";
// =============================================================
// Bộ gom TOÀN CỤC của hub realtime — một cụm sự kiện xuyên bảng, một lượt
// invalidate. (21/10/2026, plan realtime + thông báo, mục A4 / RT-HUB-7.)
//
// VẤN ĐỀ ĐO ĐƯỢC
//   Bản trước gom THEO TỪNG BẢNG: mỗi bảng một timer, cộng một bộ gom riêng
//   cho nhóm quyết toán. Một giao dịch chạm nhiều
//   bảng (create_contract_v2 chạm 5 bảng; duyệt phiếu chạm income_expenses +
//   items + accounts) nhả 2–4 lượt cách nhau vài chục ms. Mỗi lượt sau gọi
//   refetchQueries với cancelRefetch=true ⇒ query đang fetch bị huỷ rồi gọi
//   lại, mà request cũ vẫn chạy trên server (queryFn không nhận signal). Cùng
//   một danh sách/thống kê nặng bị tải 2–4 lần cho một thao tác.
//
// CÁCH GOM
//   Một timer cho cả cụm, giữ nguyên nhịp DEBOUNCE_MS / MAX_WAIT_MS (hubDebounce).
//   Khi nhả: hợp tập key của mọi bảng trong cụm (bỏ trùng theo nội dung) rồi
//   invalidate MỖI KEY MỘT LẦN; nhóm quyết toán một lượt; prefetch mỗi domain
//   một lần. Gốc key trong descriptor là tiền
//   tố một-phần-tử nên một query khớp tối đa một lời gọi ⇒ refetch một lần.
//
// TIẾNG VỌNG (localWriteEcho) — giữ nguyên ngữ nghĩa VÀ
//   Cờ tiếng vọng tính THEO BẢNG và nhân VÀ qua mọi event của bảng đó trong cụm:
//   một event ngoài cửa sổ 3s có thể đến từ máy khác nên kéo cả bảng về đường
//   đầy đủ. Key của bảng tiếng vọng gộp về MỘT lời gọi (chỉ query active), bỏ
//   những key đã nằm trong tập đầy đủ, và không prefetch.
//
// TAB ẨN (23/12/2026) — cụm được giữ, không nhả: tab không ai nhìn thôi tải lại theo
//   từng thay đổi. Tab hiện lại thì nhả một lần, không hâm cache prefetch (chỉ tải thứ
//   màn đang mở cần). Lượt bắt kịp chạy trước đó thì `cancel()` bỏ cụm đang giữ.
// =============================================================

import type { QueryClient } from "@tanstack/react-query";
import type { SyncEntry } from "@/hooks/realtime";
import { flushSettlementInvalidation, isSettlementQueryKey } from "@/hooks/realtime/settlementInvalidation";
import type { PrefetchDomain } from "@/lib/prefetchPages";
import { delayConTrongTran } from "@/lib/realtime/hubDebounce";
import { laTiengVongNoiBo, locTiengVongNoiBo } from "@/lib/realtime/localWriteEcho";
import { nenPrefetchTuHub } from "@/lib/realtime/prefetchGate";
import type { SyncTable } from "@/lib/realtime/syncTables";
import { khiDuocXem, tabDangAn } from "@/lib/realtime/tabNghi";

interface BangCho {
  entry: SyncEntry;
  tiengVong: boolean;
}

function nhaCum(qc: QueryClient, cum: readonly BangCho[], hamCache: boolean): void {
  const dayDu = new Map<string, readonly unknown[]>();
  const vong = new Map<string, readonly unknown[]>();
  const domains = new Set<PrefetchDomain>();
  for (const { entry, tiengVong } of cum) {
    for (const key of entry.keys) {
      if (isSettlementQueryKey(key)) continue;
      (tiengVong ? vong : dayDu).set(JSON.stringify(key), key);
    }
    if (entry.domain && !tiengVong) domains.add(entry.domain);
  }

  for (const key of dayDu.values()) qc.invalidateQueries({ queryKey: key as unknown[] });
  for (const id of dayDu.keys()) vong.delete(id);
  if (vong.size > 0) qc.invalidateQueries(locTiengVongNoiBo([...vong.values()]));

  flushSettlementInvalidation(qc, cum.map(({ entry }) => entry.table));

  // Hâm lại cache prefetch — chỉ khi tab đang mở (nền thì thôi, mở lại tab sẽ
  // theo staleTime tự lo) và qua được các cửa ở prefetchGate.ts. Quyền xem
  // domain kiểm bên trong prefetchPages (RT-HUB-13), vì bảng quyền nằm ở đó và
  // module đó vốn nạp động — kéo nó vào đây là phồng chunk đầu.
  if (!hamCache || domains.size === 0) return;
  if (typeof document === "undefined" || !allowBackgroundPrefetch()) return;
  for (const domain of domains) {
    if (!nenPrefetchTuHub(domain)) continue;
    import("@/lib/prefetchPages")
      .then((m) => m.prefetchDomainTuHub(qc, domain))
      .catch(() => { /* hâm cache prefetch là tuỳ chọn: lỗi tải chunk/prefetch không làm sai dữ liệu đang hiện */ });
  }
}

/**
 * Bộ gom một cụm cho hub. `enqueue` gọi cho MỖI event (payload bỏ qua); `cancel` bỏ cụm
 * đang chờ khi một lượt bắt kịp vừa phủ mọi thứ; `dispose` cũng bỏ — teardown chủ động
 * không nhả gì (hub sắp chết thì không còn ai để làm tươi, và user đổi thì cache của user
 * cũ không phải việc của hub mới).
 */
export function createHubInvalidationCollector(qc: QueryClient) {
  const pending = new Map<SyncTable, BangCho>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let mocDauCum = 0;
  /** Cụm đang bị giữ vì tab chưa được xem; gọi để huỷ. */
  let boGiu: (() => void) | null = null;

  const flush = () => {
    timer = undefined;
    let ngay = true;
    boGiu = khiDuocXem(() => {
      boGiu = null;
      const cum = [...pending.values()];
      pending.clear();
      nhaCum(qc, cum, ngay);
    });
    ngay = false;
  };
  const cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    boGiu?.();
    boGiu = null;
    pending.clear();
  };

  return {
    enqueue(entry: SyncEntry, bayGio: number) {
      const prev = pending.get(entry.table);
      // Chỉ VÀ mới đúng: event nằm ngoài cửa sổ có thể đến từ máy khác, nên cả
      // bảng chứa nó phải đi đường đầy đủ.
      const tiengVong = (prev?.tiengVong ?? true) && laTiengVongNoiBo(entry.table, bayGio);
      pending.set(entry.table, { entry, tiengVong });
      if (boGiu !== null) return;
      if (tabDangAn()) {
        if (timer !== undefined) clearTimeout(timer);
        flush();
        return;
      }
      if (timer !== undefined) clearTimeout(timer);
      else mocDauCum = bayGio;
      timer = setTimeout(flush, delayConTrongTran(mocDauCum, bayGio));
    },
    cancel,
    dispose: cancel,
  };
}
