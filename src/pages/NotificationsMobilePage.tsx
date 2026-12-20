import { PushSetupNotice } from "@/components/notifications/PushSetupNotice";
import { QueryRegion } from '@/components/errors/QueryRegion';
import { SkeletonBar } from '@/components/loading/LoadingState';
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  CheckCheck,
  X,
  Clock,
  Receipt,
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Sparkles,
  Megaphone,
  Bell,
  AlertCircle,
  FileText,
  ChevronRight,
  Trash2,
  Settings,
} from "lucide-react";
import "@/styles/mobileApp.css";
import "@/styles/dashboardMobile.css";
import {
  useMarkAsRead,
  useMarkAllAsRead,
  useDeleteNotification,
  type Notification,
  type NotificationType,
} from "@/hooks/useNotifications";
import { useNotificationById, useNotificationInbox, type InboxTab } from "@/hooks/useNotificationPages";
import { laUuid } from '@/lib/notifications/notificationIds';
import { format, formatDistanceToNow } from "date-fns";
import { vi } from "date-fns/locale";
import { usePersistedState } from "@/hooks/usePersistedState";
import { dichThongBao, nhanHoThongBao } from "@/lib/notifications/notificationTarget";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import type { PermsLike } from "@/lib/permissionPages";
import { friendlyError } from "@/lib/friendlyError";

type NotifMeta = { label: string; Icon: typeof Bell; c: string; bg: string; line: string };

const NT_META: Record<string, NotifMeta> = {
  // Amber = "còn việc phải làm" (khớp badge Chờ duyệt của phiếu thu chi).
  ACTION_REQUIRED: { label: "Chờ tôi xử lý", Icon: ClipboardCheck, c: "#d97706", bg: "#fdf0d9", line: "#f2d9a4" },
  APPROVAL_RESULT: { label: "Kết quả duyệt", Icon: CheckCircle2, c: "#059669", bg: "#e3f6ee", line: "#b9e7d6" },
  NEW_INVOICE: { label: "Hóa đơn mới", Icon: Receipt, c: "#2563eb", bg: "#e7eefc", line: "#c9dafa" },
  PAYMENT_REMINDER: { label: "Nhắc thanh toán", Icon: Clock, c: "#ea580c", bg: "#fdecdc", line: "#f8d4b0" },
  OVERDUE_INVOICE: { label: "Quá hạn", Icon: AlertTriangle, c: "#dc2626", bg: "#fde8e6", line: "#f5c4bf" },
  CONTRACT_EXPIRING: { label: "Hợp đồng hết hạn", Icon: CalendarClock, c: "#9333ea", bg: "#f3e8fd", line: "#e2cbf8" },
  ISSUE_RESOLVED: { label: "Công việc", Icon: CheckCircle2, c: "#16a34a", bg: "#e6f5ec", line: "#bfe6cd" },
  GENERAL_ANNOUNCEMENT: { label: "Thông báo chung", Icon: Megaphone, c: "#52525b", bg: "#f4f4f5", line: "#e4e4e7" },
  DEPOSIT_SHORTFALL: { label: "Thiếu cọc", Icon: AlertCircle, c: "#d97706", bg: "#fbf1da", line: "#f0dca8" },
  SALARY_BONUS: { label: "Thưởng/Lương", Icon: Sparkles, c: "#059669", bg: "#e3f6ee", line: "#b9e7d6" },
  CUSTOM: { label: "Thông báo", Icon: Bell, c: "#52525b", bg: "#f4f4f5", line: "#e4e4e7" },
};
const metaOf = (t: NotificationType | string): NotifMeta => NT_META[t] || NT_META.CUSTOM;
/** Như metaOf, nhưng dòng do server sinh mang nhãn HỌ (nhắc hoá đơn/HĐ/cọc, trả phòng). */
const metaOfRow = (n: Notification): NotifMeta => {
  const meta = metaOf(n.type);
  const ho = nhanHoThongBao(n);
  return ho ? { ...meta, label: ho } : meta;
};

const TYPE_CHIPS: { v: NotificationType | "all"; label: string }[] = [
  { v: "all", label: "Tất cả" },
  { v: "ACTION_REQUIRED", label: "Chờ tôi xử lý" },
  { v: "APPROVAL_RESULT", label: "Kết quả duyệt" },
  { v: "PAYMENT_REMINDER", label: "Nhắc thanh toán" },
  { v: "OVERDUE_INVOICE", label: "Quá hạn" },
  { v: "CONTRACT_EXPIRING", label: "HĐ hết hạn" },
  { v: "DEPOSIT_SHORTFALL", label: "Thiếu cọc" },
  { v: "SALARY_BONUS", label: "Thưởng/Lương" },
  { v: "NEW_INVOICE", label: "Hóa đơn mới" },
  { v: "ISSUE_RESOLVED", label: "Công việc" },
  { v: "GENERAL_ANNOUNCEMENT", label: "Thông báo chung" },
  { v: "CUSTOM", label: "Thông báo" },
];
const CHIP_VALUES = new Set<string>(TYPE_CHIPS.map((c) => String(c.v)));

const linkOf = (
  n: Notification,
  perms: PermsLike,
): { Icon: typeof Bell; to: string; label: string } | null => {
  // metadata.url ĐỨNG TRƯỚC mọi nhánh id — nơi phát sự kiện mới biết đích đúng; đường
  // suy từ invoice_id/contract_id cũng qua allow-list + kiểm quyền (dichThongBao).
  // Nhánh issue_id ĐÃ XOÁ: route /issues/:id không tồn tại — nút cũ dẫn vào trang trắng.
  const url = dichThongBao(n, perms);
  if (!url) return null;
  if (url.startsWith("/invoices/")) return { Icon: Receipt, to: url, label: "Xem hóa đơn" };
  if (url.startsWith("/contracts/")) return { Icon: FileText, to: url, label: "Xem hợp đồng" };
  if (url.startsWith("/tasks")) return { Icon: ClipboardCheck, to: url, label: "Xem công việc" };
  if (url.startsWith("/finance/salary")) return { Icon: Sparkles, to: url, label: "Xem bảng lương" };
  return { Icon: ChevronRight, to: url, label: "Xem chi tiết" };
};

const relTime = (iso: string) => {
  try {
    return formatDistanceToNow(new Date(iso), { addSuffix: true, locale: vi });
  } catch {
    return "";
  }
};

/**
 * Bản tin (Thông báo) — màn hình app full-screen trên mobile (web-app). Dựng
 * theo handoff Claude Design (ui_kits/mobile-app: NotificationsScreen +
 * NotificationDetailScreen) nối DỮ LIỆU THẬT (useNotifications + mutations).
 * Danh sách: tab Tất cả/Chưa đọc + lọc theo loại + thẻ thông báo (chấm chưa
 * đọc, badge loại, trích nội dung, nút xoá). Chạm thẻ → chi tiết trong trang
 * (hero theo loại, nội dung đầy đủ, nút "Xem hóa đơn/hợp đồng/công việc" theo
 * liên kết, nút xoá). Nút ← về trang chủ. Scope .cm-stage/.cm-app.
 */
export default function NotificationsMobilePage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const requestedId = params.get('thongBao');
  const detail = useNotificationById(requestedId);
  const [tab, setTab] = usePersistedState<InboxTab>("flt:notifications-mb:tab", "all");
  const [type, setType] = usePersistedState<NotificationType | "all">("flt:notifications-mb:type", "all");
  // Giữ BẢN CHỤP dòng đang xem: mở chi tiết ở tab "Chưa đọc" đánh dấu đọc ⇒ dòng rời
  // danh sách (lọc ở server) — tra theo id thì màn chi tiết tự đóng ngay.
  const [sel, setSel] = useState<Notification | null>(null);

  // 200 dòng parity + "Xem thêm" keyset; tab "Chưa đọc" lọc ở server; số chưa đọc là
  // count exact (cùng nguồn với chuông) — xem useNotificationInbox.
  const inbox = useNotificationInbox(tab);
  const notificationsQuery = inbox.query;
  const list = inbox.rows;
  const unread = inbox.unreadCount;
  // Allow-list URL cần quyền của người bấm (route bị chặn → hạ về /my-day).
  const { data: perms } = useMyPermissions();
  const markAsRead = useMarkAsRead();
  const markAllAsRead = useMarkAllAsRead();
  const deleteNotification = useDeleteNotification();

  const rows = useMemo(() => list.filter((n) => type === "all" || n.type === type), [list, type]);

  // Đếm theo loại: chip nào 0 dòng thì ẩn (không xoá khỏi TYPE_CHIPS — có dữ liệu là
  // tự hiện lại). Màn hình điện thoại chỉ đủ chỗ cho vài chip, bày 12 chip rỗng là nhiễu.
  const typeCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const n of list) m.set(n.type, (m.get(n.type) ?? 0) + 1);
    return m;
  }, [list]);

  const chips = useMemo(
    () => TYPE_CHIPS.filter((c) => c.v === "all" || (typeCounts.get(c.v) ?? 0) > 0 || type === c.v),
    [typeCounts, type],
  );

  // 🔴 Bẫy "màn hình rỗng vĩnh viễn": chip đã lưu trong sessionStorage có thể không còn
  // trong danh sách đang render (loại bị gỡ, hoặc chip bị ẩn vì 0 dòng). Thiếu nhánh hạ
  // về "all", người từng chọn chip đó mở app chỉ thấy khoảng trắng và KHÔNG còn nút nào
  // để bấm quay lại.
  useEffect(() => {
    if (type === "all") return;
    if (!CHIP_VALUES.has(type)) {
      setType("all");
      return;
    }
    // Chỉ kết luận "chip rỗng" khi đã có dữ liệu — lần render đầu list rỗng, kết luận
    // sớm sẽ xoá oan lựa chọn hợp lệ.
    if (list.length > 0 && (typeCounts.get(type) ?? 0) === 0) setType("all");
  }, [type, setType, list.length, typeCounts]);

  // Bản mới nhất nếu còn trong danh sách đã tải, không thì bản chụp lúc mở.
  const current = requestedId ? detail.data : sel ? list.find((n) => n.id === sel.id) ?? sel : undefined;
  const marked = useRef<string | null>(null);
  useEffect(() => {
    if (detail.data?.status === 'PENDING' && marked.current !== detail.data.id) {
      marked.current = detail.data.id;
      markAsRead.mutate(detail.data.id);
    }
  }, [detail.data, markAsRead]);
  const closeDetail = () => {
    setSel(null);
    if (requestedId) {
      const next = new URLSearchParams(params);
      next.delete('thongBao');
      setParams(next, { replace: true });
    }
  };

  const openDetail = (n: Notification) => {
    if (n.status === "PENDING") markAsRead.mutate(n.id);
    setSel(n);
  };

  // Chưa có dữ liệu đáng tin (đang tải lần đầu hoặc đọc lỗi): khung màn (nút về, tiêu đề, tab,
  // bộ lọc) vẫn hiện nhưng không hiện số đếm / nút "Đã đọc"; số đếm là vạch xám khi đang tải.
  // Danh sách nằm trong QueryRegion bên dưới (khối xám / thẻ lỗi + Tải lại) — chủ chốt 02/10/2026.
  const chuaCoDuLieu = notificationsQuery.data === undefined || notificationsQuery.isError;
  // Số chưa đọc có nguồn riêng (count exact): chưa có số thì không đoán.
  const chuaCoSoDem = unread === undefined;
  const demCho = notificationsQuery.isLoading || inbox.countQuery.isLoading ? (
    <span className="ld-appear inline-flex align-middle" aria-hidden="true">
      <SkeletonBar className="h-2.5" style={{ width: "0.9rem" }} />
    </span>
  ) : null;
  const loiTaiThem = inbox.loiTaiThem
    ? friendlyError(inbox.loiTaiThem, "Chưa tải thêm được thông báo cũ hơn", { operation: "xem thêm thông báo" })
    : null;

  // ---- Chi tiết bản tin ----
  if (requestedId && !current) {
    const message = detail.isError ? 'Chưa tải được thông báo.'
      : !laUuid(requestedId) || detail.data === null ? 'Thông báo đã bị gỡ hoặc không còn trong hộp thư của bạn.' : 'Đang mở thông báo…';
    return <div className="cm-stage"><div className="cm-app"><div className="mtop">
      <button className="mback" onClick={closeDetail} aria-label="Quay lại"><ArrowLeft /></button>
      <h1>Chi tiết bản tin</h1></div><div className="mbody"><p role="status">{message}</p>
      {detail.isError && <button onClick={() => void detail.refetch()}>Tải lại</button>}</div></div></div>;
  }
  if (current) {
    const meta = metaOfRow(current);
    const HeroIcon = meta.Icon;
    const link = linkOf(current, perms);
    const paragraphs = (current.content || "").split("\n");
    return (
      <div className="cm-stage">
        <div className="cm-app">
          <div className="route route-anim">
            <div className="mtop">
              <button className="mback" onClick={closeDetail} aria-label="Quay lại">
                <ArrowLeft />
              </button>
              <div className="mtitle">
                <h1>Chi tiết bản tin</h1>
                <p>{meta.label}</p>
              </div>
            </div>

            <div className="mbody">
              <div className="ntd-hero" style={{ background: meta.bg, borderColor: meta.line }}>
                <span className="ntd-hero-ic" style={{ background: meta.c, color: "#fff" }}>
                  <HeroIcon size={24} />
                </span>
                <div className="ntd-hero-badge" style={{ color: meta.c }}>
                  {meta.label}
                </div>
                <h2 className="ntd-subj">{current.subject || meta.label}</h2>
                <div className="ntd-time">
                  <Clock size={13} />
                  {format(new Date(current.created_at), "dd/MM/yyyy HH:mm", { locale: vi })} · {relTime(current.created_at)}
                </div>
              </div>

              {current.content ? (
                <div className="ntd-content">
                  {paragraphs.map((p, i) =>
                    p.trim() === "" ? <div key={i} style={{ height: 8 }} /> : <p key={i}>{p}</p>,
                  )}
                </div>
              ) : null}

              <div className="ntd-acts">
                {link ? (
                  <button className="ntd-cta" onClick={() => navigate(link.to)}>
                    <link.Icon size={17} />
                    {link.label}
                    <ChevronRight size={16} style={{ marginLeft: "auto", opacity: 0.8 }} />
                  </button>
                ) : null}
                <button
                  className="ntd-del"
                  onClick={() => {
                    deleteNotification.mutate(current.id, { onSuccess: closeDetail });
                  }}
                >
                  <Trash2 size={16} />
                  Xoá thông báo
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ---- Danh sách bản tin ----
  return (
    <div className="cm-stage">
      <div className="cm-app">
        <div className="route route-anim">
          <div className="mtop">
            <button className="mback" onClick={() => navigate("/")} aria-label="Về trang chủ">
              <ArrowLeft />
            </button>
            <div className="mtitle">
              <h1>Bản tin</h1>
              <p>
                {chuaCoSoDem
                  ? inbox.countQuery.isLoading
                    ? <span className="ld-appear block py-0.5" aria-hidden="true"><SkeletonBar className="h-3" style={{ width: "8rem" }} /></span>
                    : null
                  : unread > 0 ? `${unread} thông báo chưa đọc` : "Đã đọc hết thông báo"}
              </p>
            </div>
            <div className="mtop-act">
              {!chuaCoSoDem && unread > 0 && (
                <button
                  className="mtop-btn ghost"
                  onClick={() => markAllAsRead.mutate()}
                  disabled={markAllAsRead.isPending}
                >
                  <CheckCheck size={15} />
                  Đã đọc
                </button>
              )}
              <button
                className="mtop-btn ghost"
                aria-label="Cài đặt thông báo"
                title="Cài đặt thông báo"
                onClick={() => navigate("/account/notifications")}
              >
                <Settings size={15} />
              </button>
            </div>
          </div>

          <div className="mbody">
            <PushSetupNotice />
            <div className="ntseg">
              <button className={"ntseg-b" + (tab === "all" ? " on" : "")} onClick={() => setTab("all")}>
                Tất cả
                {/* Số dòng ĐÃ TẢI; "+" khi còn trang để xem thêm. */}
                {tab === "all" && <span className="ntseg-n">{chuaCoDuLieu ? demCho : `${list.length}${inbox.coThem ? "+" : ""}`}</span>}
              </button>
              <button className={"ntseg-b" + (tab === "unread" ? " on" : "")} onClick={() => setTab("unread")}>
                Chưa đọc
                <span className="ntseg-n">{chuaCoSoDem ? demCho : unread}</span>
              </button>
            </div>

            <div className="ntfilter">
              {chips.map((c) => (
                <button
                  key={c.v}
                  className={"ntfchip" + (type === c.v ? " on" : "")}
                  onClick={() => setType(c.v)}
                >
                  {c.label}
                </button>
              ))}
            </div>

            <QueryRegion label="Danh sách thông báo" queries={[notificationsQuery]} skeleton="list" rows={5}>
            {rows.length === 0 && !inbox.coThem ? (
              <div className="stub" style={{ padding: "52px 24px" }}>
                <Bell size={26} style={{ color: "var(--ink-faint)" }} />
                <p style={{ fontWeight: 700, color: "var(--ink-2)" }}>Không có thông báo</p>
                <p>{tab === "unread" ? "Bạn đã đọc hết tất cả thông báo." : "Chưa có thông báo nào."}</p>
              </div>
            ) : (
              <div className="rowlist">
                {rows.map((n) => {
                  const meta = metaOfRow(n);
                  const Ico = meta.Icon;
                  const un = n.status === "PENDING";
                  return (
                    <div className={"ntcard" + (un ? " unread" : "")} key={n.id} onClick={() => openDetail(n)}>
                      <span className="ntcard-ic" style={{ color: meta.c, background: meta.bg }}>
                        <Ico size={18} />
                      </span>
                      <div className="ntcard-body">
                        <div className="ntcard-top">
                          <span
                            className="ntcard-badge"
                            style={{ color: meta.c, background: meta.bg, borderColor: meta.line }}
                          >
                            {meta.label}
                          </span>
                          <span className="ntcard-ago">{relTime(n.created_at)}</span>
                          {un ? <span className="ntcard-dot" /> : null}
                        </div>
                        {n.subject ? <div className="ntcard-subj">{n.subject}</div> : null}
                        <div className="ntcard-snip">{(n.content || "").replace(/\n+/g, " ")}</div>
                      </div>
                      <button
                        className="ntcard-x"
                        aria-label="Xoá"
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteNotification.mutate(n.id);
                        }}
                      >
                        <X size={15} />
                      </button>
                    </div>
                  );
                })}
                {inbox.dangTaiThem && (
                  <div className="ld-appear" aria-hidden="true">
                    <SkeletonBar className="h-14" style={{ width: "100%" }} />
                  </div>
                )}
                {loiTaiThem && (
                  <div role="alert" className="stub" style={{ padding: "16px 12px" }}>
                    <p style={{ fontWeight: 700, color: "var(--ink-2)" }}>{loiTaiThem.title}</p>
                    <p>{loiTaiThem.description}</p>
                    <button className="mtop-btn ghost" onClick={inbox.thuLaiTaiThem}>Tải lại</button>
                  </div>
                )}
                {inbox.coThem && !loiTaiThem && (
                  <button
                    className="mtop-btn ghost"
                    style={{ alignSelf: "center" }}
                    onClick={inbox.taiThem}
                    disabled={inbox.dangTaiThem}
                    aria-busy={inbox.dangTaiThem}
                  >
                    Xem thêm
                  </button>
                )}
              </div>
            )}
            </QueryRegion>
          </div>
        </div>
      </div>
    </div>
  );
}
