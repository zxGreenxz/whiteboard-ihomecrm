// Bảng kết quả của ô «Tìm phòng, khách, hoá đơn…» — thay phần thân trang chủ di động khi ô tìm mở.
// Là chunk riêng (lazy ở HomeLauncher): trang chủ không gánh thêm mã khi chưa ai bấm tìm.
//
// Mỗi nhóm tự có trạng thái riêng (đang tải / lỗi / có kết quả): một nhóm hỏng không che hai nhóm
// còn lại, và lỗi luôn hiện thành lỗi có nút thử lại — không bao giờ thành «không tìm thấy».

import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type TouchEvent } from "react";
import { Link } from "react-router-dom";
import { ChevronRight, Home, Receipt, SearchX, User, type LucideIcon } from "lucide-react";
import {
  useHomeSearch,
  type HomeSearchCustomerRow,
  type HomeSearchGroup,
  type HomeSearchRoomRow,
} from "@/hooks/useHomeSearch";
import { compactSearchText } from "@/lib/homeSearch";
import type { RoomDisplayStatus } from "@/lib/roomStatus";
import type { CustomerStatus } from "@/types/customer";
import type { InvoiceStatus, InvoiceWithRelations } from "@/types/invoice";
import { fmtBillingMonth, fmtShort, placeLabel } from "./homeFormat";

/** Kéo danh sách quá ngần này thì hạ bàn phím để thấy hết kết quả (như ô tìm của iOS/Android). */
const DRAG_DISMISS_PX = 12;
/** Phần màn hình bị che dưới ngưỡng này không phải bàn phím (thanh công cụ trình duyệt co giãn). */
const KEYBOARD_MIN_PX = 80;

// Nhãn + màu trạng thái lấy theo trang đích (Căn hộ, Hoá đơn, Khách) để một phòng/hoá đơn không
// mang hai tên trạng thái ở hai màn. Một chỗ cố ý khác: hoá đơn APPROVED (đã duyệt, chưa thu đồng
// nào) — danh sách Hoá đơn không gắn nhãn cho nó, còn ở đây dòng nào cũng phải cho biết đã thu hay
// chưa, nên ghi «Chưa thu» (cùng nghĩa với bộ lọc «Chưa thu» của trang Thu tiền).
const ROOM_TAG: Record<RoomDisplayStatus, { tone: string; label: string }> = {
  OCCUPIED: { tone: "t-green", label: "Đang thuê" },
  AVAILABLE: { tone: "t-red", label: "Trống" },
  RESERVED: { tone: "t-amber", label: "Đã cọc" },
  EXPIRING_SOON: { tone: "t-violet", label: "Sắp trống" },
  MAINTENANCE: { tone: "t-gray", label: "Ngừng HĐ" },
};

const INVOICE_TAG: Record<InvoiceStatus, { tone: string; label: string }> = {
  PAID: { tone: "t-green", label: "Đã thu" },
  PARTIAL_PAID: { tone: "t-blue", label: "Trả 1 phần" },
  OVERDUE: { tone: "t-red", label: "Quá hạn" },
  APPROVED: { tone: "t-sky", label: "Chưa thu" },
  DRAFT: { tone: "t-gray", label: "Nháp" },
  CANCELLED: { tone: "t-gray", label: "Đã huỷ" },
};

const CUSTOMER_STATUS_LABEL: Record<CustomerStatus, string | null> = {
  RENTING: null,
  MOVED_OUT: "Đã rời đi",
  WALK_IN: "Vãng lai",
};

/** «phòng», «phòng và khách», «phòng, khách và hoá đơn». */
function joinWords(words: readonly string[], last: "và" | "hay"): string {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} ${last} ${words[words.length - 1]}`;
}

/**
 * Chiều cao phần màn hình đang bị bàn phím ảo che. iOS và Android (Chrome ≥ 108) không co khung
 * trang khi bàn phím mở, nên danh sách phải tự đệm đáy thì mới cuộn tới được dòng cuối.
 */
function useKeyboardInset(): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => {
      // Đang phóng to bằng hai ngón: vùng nhìn nhỏ lại không phải vì bàn phím.
      if (Math.abs(viewport.scale - 1) > 0.01) {
        setInset(0);
        return;
      }
      const covered = window.innerHeight - viewport.height - viewport.offsetTop;
      setInset(covered > KEYBOARD_MIN_PX ? Math.round(covered) : 0);
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, []);
  return inset;
}

const SkeletonRows = ({ count }: { count: number }) => (
  <ul className="hs-list" aria-hidden="true">
    {Array.from({ length: count }).map((_, i) => (
      <li className="hs-row hs-row-sk" key={i}>
        <span className="sk hs-sk-ic" />
        <span className="hs-main">
          <span className="sk hs-sk-l1" />
          <span className="sk hs-sk-l2" />
        </span>
      </li>
    ))}
  </ul>
);

interface RowProps {
  to: string;
  icon: LucideIcon;
  accent: string;
  name: string;
  sub?: string;
  end?: ReactNode;
  onNavigate: () => void;
}

const Row = ({ to, icon: Icon, accent, name, sub, end, onNavigate }: RowProps) => (
  <li>
    <Link className="hs-row" to={to} onClick={onNavigate}>
      <span className="hs-ic" style={{ background: accent }} aria-hidden="true">
        <Icon />
      </span>
      <span className="hs-main">
        <span className="hs-name">{name}</span>
        {sub ? <span className="hs-sub">{sub}</span> : null}
      </span>
      {end ? <span className="hs-end">{end}</span> : <ChevronRight className="hs-chev" aria-hidden="true" />}
    </Link>
  </li>
);

interface SectionProps<RowData> {
  id: string;
  title: string;
  /** Danh từ trong câu báo lỗi: «Chưa tải được {noun}.» */
  noun: string;
  group: HomeSearchGroup<RowData>;
  more: (rest: number) => string;
  renderRow: (row: RowData) => ReactNode;
}

function Section<RowData>({ id, title, noun, group, more, renderRow }: SectionProps<RowData>) {
  if (!group.allowed || group.status === "idle") return null;
  if (group.status === "ready" && group.rows.length === 0) return null;
  const rest = group.total - group.rows.length;
  return (
    <section className="hs-sec" aria-labelledby={id}>
      <h2 className="hs-sec-h" id={id}>
        {title}
        {group.status === "ready" ? <span className="hs-count">{group.total}</span> : null}
      </h2>
      {group.status === "loading" ? <SkeletonRows count={2} /> : null}
      {group.status === "error" ? (
        <div className="hs-err" role="alert">
          <span>Chưa tải được {noun}.</span>
          <button type="button" onClick={group.retry}>
            Thử lại
          </button>
        </div>
      ) : null}
      {group.status === "ready" ? (
        <>
          <ul className={group.refreshing ? "hs-list is-stale" : "hs-list"} aria-busy={group.refreshing}>
            {group.rows.map(renderRow)}
          </ul>
          {rest > 0 ? <p className="hs-more">{more(rest)}</p> : null}
        </>
      ) : null}
    </section>
  );
}

/** Khách đại diện của hợp đồng gắn với hoá đơn (hoá đơn không có cột khách riêng). */
function invoiceCustomerName(invoice: InvoiceWithRelations): string | null {
  const linked = invoice.contract?.contract_customers ?? [];
  const representative = linked.find((row) => row.is_representative)?.customer ?? linked[0]?.customer;
  return representative?.full_name?.trim() || invoice.tenant?.full_name?.trim() || null;
}

export interface HomeSearchPanelProps {
  /** Chuỗi đang gõ. */
  text: string;
  /** Chuỗi đã ngừng gõ (debounce). */
  query: string;
  /** Người dùng kéo danh sách: hạ bàn phím. */
  onDismissKeyboard: () => void;
  /** Người dùng bấm một kết quả, ngay trước khi rời trang chủ. */
  onNavigate: () => void;
}

const HomeSearchPanel = ({ text, query, onDismissKeyboard, onNavigate }: HomeSearchPanelProps) => {
  const search = useHomeSearch(text, query);
  const keyboardInset = useKeyboardInset();
  const dragStartY = useRef<number | null>(null);

  const typed = text.trim();
  const needle = compactSearchText(typed);

  const groups = [
    { word: "phòng", group: search.rooms },
    { word: "khách", group: search.customers },
    { word: "hoá đơn", group: search.invoices },
  ] as const;
  const allowed = groups.filter(({ group }) => group.allowed);
  const active = allowed.filter(({ group }) => group.status !== "idle");
  const waiting = active.some(({ group }) => group.status === "loading");
  const busy = waiting || active.some(({ group }) => group.refreshing);
  const failed = active.some(({ group }) => group.status === "error");
  const found = active.reduce((sum, { group }) => sum + (group.status === "ready" ? group.total : 0), 0);
  const searchedWords = active.filter(({ group }) => group.status === "ready").map(({ word }) => word);
  const skippedWords = allowed.filter(({ group }) => group.status === "idle").map(({ word }) => word);

  const onTouchStart = (event: TouchEvent) => {
    dragStartY.current = event.touches[0]?.clientY ?? null;
  };
  const onTouchMove = (event: TouchEvent) => {
    const start = dragStartY.current;
    const y = event.touches[0]?.clientY;
    if (start === null || y === undefined || Math.abs(y - start) <= DRAG_DISMISS_PX) return;
    dragStartY.current = null;
    onDismissKeyboard();
  };

  let body: ReactNode;
  let announcement = "";
  if (search.permissionsLoading) {
    announcement = "Đang tải…";
    body = <SkeletonRows count={3} />;
  } else if (search.permissionsError) {
    body = (
      <div className="hs-err" role="alert">
        <span>Chưa tải được quyền của bạn nên chưa tìm được.</span>
        <button type="button" onClick={search.retryPermissions}>
          Thử lại
        </button>
      </div>
    );
  } else if (allowed.length === 0) {
    body = (
      <div className="hs-empty">
        <SearchX aria-hidden="true" />
        <p>Tài khoản của bạn chưa được cấp quyền xem phòng, khách hay hoá đơn.</p>
      </div>
    );
  } else if (typed === "") {
    const sample = search.sampleRoom;
    const words = allowed.map(({ word }) => word);
    body = (
      <div className="hs-hints">
        <p className="hs-hints-t">Gõ để tìm {joinWords(words, "và")}</p>
        <ul>
          {search.rooms.allowed ? (
            <li>
              <b>Phòng</b> — số phòng; thêm tên toà để lọc
              {sample ? (
                <>
                  , ví dụ «{sample.buildingName} {sample.roomName}»
                </>
              ) : null}
            </li>
          ) : null}
          {search.customers.allowed ? (
            <li>
              <b>Khách</b> — tên (không cần dấu) hoặc số điện thoại
            </li>
          ) : null}
          {search.invoices.allowed ? (
            <li>
              <b>Hoá đơn</b> — số phòng, số hoá đơn, số tiền, hoặc tên khách (gõ có dấu)
            </li>
          ) : null}
        </ul>
      </div>
    );
  } else if (active.length === 0) {
    // Chuỗi chưa đủ để tìm nhóm nào (ví dụ mới một ký tự): nói đúng là CHƯA tìm, không nói «không có».
    body = (
      <div className="hs-empty">
        <p>Chưa tìm {joinWords(skippedWords, "và")} với «{typed}». Gõ thêm chữ hoặc số.</p>
      </div>
    );
  } else if (found === 0 && !failed && !busy) {
    announcement = "Không có kết quả";
    body = (
      <div className="hs-empty">
        <SearchX aria-hidden="true" />
        <p>
          Không tìm thấy {joinWords(searchedWords, "hay")} nào khớp «{typed}».
        </p>
        <p className="hs-empty-s">
          {/* Nhóm chưa được tìm với chuỗi này (quá ngắn, hoặc không hợp dạng) phải được nêu tên:
              im lặng thì câu trên bị đọc thành «đã tìm cả ba nhóm». */}
          {skippedWords.length > 0
            ? `Chưa tìm ${joinWords(skippedWords, "và")} với chuỗi này.`
            : "Thử gõ ngắn hơn hoặc kiểm tra lại chính tả."}
        </p>
      </div>
    );
  } else {
    announcement = busy ? "Đang tìm…" : `Có ${found} kết quả`;
    body = (
      <>
        <Section<HomeSearchRoomRow>
          id="hs-rooms"
          title="Phòng"
          noun="danh sách phòng"
          group={search.rooms}
          more={(rest) => `Còn ${rest} phòng khác — gõ thêm số phòng hoặc tên toà để lọc`}
          renderRow={({ room, status, tenantName, rentPrice }) => {
            const tag = status ? ROOM_TAG[status] : null;
            const price = rentPrice !== null && rentPrice > 0 ? `${fmtShort(rentPrice)}₫/tháng` : null;
            return (
              <Row
                key={room.id}
                to={`/apartments?room=${encodeURIComponent(room.id)}`}
                icon={Home}
                accent="#0d9488"
                name={placeLabel(room.building?.name, room.name)}
                sub={[tenantName, price].filter(Boolean).join(" · ")}
                end={tag ? <span className={`hs-tag ${tag.tone}`}>{tag.label}</span> : undefined}
                onNavigate={onNavigate}
              />
            );
          }}
        />
        <Section<HomeSearchCustomerRow>
          id="hs-customers"
          title="Khách"
          noun="danh sách khách"
          group={search.customers}
          more={(rest) => `Còn ${rest} khách khác — gõ thêm để lọc`}
          renderRow={(customer) => {
            const place = placeLabel(customer.current_building_name, customer.current_room_name);
            const where = place !== "" ? place : CUSTOMER_STATUS_LABEL[customer.status_v2];
            return (
              <Row
                key={customer.id}
                to={`/customers/${customer.id}`}
                icon={User}
                accent="#7c3aed"
                name={customer.full_name}
                sub={[customer.phone, where].filter(Boolean).join(" · ")}
                onNavigate={onNavigate}
              />
            );
          }}
        />
        <Section<InvoiceWithRelations>
          id="hs-invoices"
          title="Hoá đơn"
          noun="hoá đơn"
          group={search.invoices}
          more={(rest) => `Còn ${rest} hoá đơn khác — gõ thêm để lọc`}
          renderRow={(invoice) => {
            const tag = INVOICE_TAG[invoice.status] ?? INVOICE_TAG.DRAFT;
            const billing = fmtBillingMonth(invoice.billing_month);
            const number = invoice.invoice_number?.trim() || null;
            // Chuỗi đang gõ nằm trong số hoá đơn ⇒ hiện số hoá đơn để thấy vì sao dòng này khớp.
            const numberMatched = number !== null && needle !== "" && compactSearchText(number).includes(needle);
            const who = numberMatched ? number : (invoiceCustomerName(invoice) ?? number);
            return (
              <Row
                key={invoice.id}
                to={`/invoices/${invoice.id}`}
                icon={Receipt}
                accent="#d6453f"
                name={placeLabel(invoice.building?.name, invoice.room?.name) || number || "Hoá đơn"}
                sub={[billing ? `Kỳ ${billing}` : null, who].filter(Boolean).join(" · ")}
                end={
                  <>
                    <span className="hs-amt">
                      {fmtShort(invoice.total_amount || 0)}
                      <small>₫</small>
                    </span>
                    <span className={`hs-tag ${tag.tone}`}>{tag.label}</span>
                  </>
                }
                onNavigate={onNavigate}
              />
            );
          }}
        />
        {found === 0 && busy && !waiting ? <p className="hs-more">Đang tìm…</p> : null}
      </>
    );
  }

  return (
    <div
      className="hs-panel"
      style={{ "--hs-kb": `${keyboardInset}px` } as CSSProperties}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
    >
      <div className={busy ? "hs-bar on" : "hs-bar"} aria-hidden="true" />
      <p className="hs-live" role="status">
        {announcement}
      </p>
      {body}
    </div>
  );
};

export default HomeSearchPanel;
