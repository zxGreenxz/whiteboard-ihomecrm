import { hasPrecontractDeposit } from './depositHold';
import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { FileText } from "lucide-react";
import { Icon } from "./icons";
import { FloorPlan, ListView, OverviewView, PRICE_BANDS, PriceBandSelect, priceBandLabel } from "./PhongTrongParts";
import { DetailSheet, Toast } from "./PhongTrongSheet";
import { type Building, type Room } from "./sampleData";
import { PublicRoomLinkError } from "./supabaseData";
import { usePhongTrong } from "./usePhongTrong";
import { usePhongTrongStyles } from "./usePhongTrongStyles";
import type { SaleLockAction } from "./LockRoomModal";
import { useSession } from "@/hooks/useAuth";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { canUse } from "@/lib/permissionPages";
import { useTracking, TrackingProvider } from "./useTracking";
import { usePersistedState } from "@/hooks/usePersistedState";
import { LoadingState } from "@/components/loading/LoadingState";
import { exitHoldActionBlockedReason, isExitHeld } from "./exitHold";
import type { ExitHoldAction } from "@/components/sale-phong/ExitHoldDialog";
import { OVERVIEW, nextPropIdForDistrict } from "./phongTrongFilters";
import { useChipRail } from "./useChipRail";
import { roomLabel } from "./roomLabel";
import { classifyShareError, copyText, isDesktopEnv, isInAppBrowser, readDeviceEnv, type ShareNavigator } from "./roomImageShare";
import { SaveImagesView, type SaveViewAction } from "./SaveImagesPanel";
import { useCollapsingHeader } from "./useCollapsingHeader";
// Hộp thoại chỉ dành cho nhân viên (tạo cọc, Lock tạm, giữ phòng sang nhượng) tải RIÊNG khi có quyền
// và được mở: link công khai không kéo mã biểu mẫu tiền, lịch, sổ quỹ và hook ghi (đo 06/12/2026 bản
// build cục bộ: 62 tệp JS / 411 KB nén → 30 tệp / 326 KB). Cọc + Lock đi chung một điểm `staffDialogs`.
const ExitHoldDialog = lazy(() => import("@/components/sale-phong/ExitHoldDialog"));
const QuickDepositModal = lazy(() => import("./staffDialogs").then((m) => ({ default: m.QuickDepositModal })));
const LockRoomModal = lazy(() => import("./staffDialogs").then((m) => ({ default: m.LockRoomModal })));
// Biểu mẫu Giấy cọc chỉ tải khi Sale bấm nút (hoặc mở link ?giay-coc=1).
const SaleDepositPage = lazy(() => import("./SaleDepositPage"));
/** Nhân viên vẫn thấy phòng đang giữ cho khách sang nhượng (máy chủ che "rented" như Lock). */
const shownInList = (r: Room) => r.status !== "rented" || !!hasPrecontractDeposit(r) || isExitHeld(r);

/**
 * Bảng phòng cho Sale, chỉ hiển thị dữ liệu thật từ liên kết hoặc dữ liệu
 * in-app truyền vào. Không dùng phòng mẫu khi kết quả rỗng hoặc lỗi.
 *
 * Dùng lại in-app (mobile): truyền sẵn `buildings` (đã map qua mapPayloadToBuildings)
 * + `embedded` để bỏ thanh brand `.hdr-top`.
 */
export interface PhongTrongPageProps {
  /** Token public; mặc định đọc từ useParams (route /r/:token). */
  token?: string;
  /** Dữ liệu tòa/phòng có sẵn (in-app authenticated) — ưu tiên hơn token. */
  buildings?: Building[];
  /** Fresh authenticated source for embedded image export. */
  readFreshBuildings?: () => Promise<Building[]>;
  /** Nhúng trong shell mobile: ẩn brand header. */
  embedded?: boolean;
}

export default function PhongTrongPage(props: PhongTrongPageProps = {}) {
  usePhongTrongStyles();
  const { token: tokenParam } = useParams<{ token: string }>();
  const token = props.token ?? tokenParam;
  const [params, setParams] = useSearchParams();
  const requestInUrl = params.get("giay-coc") === "1";
  // Giữ biểu mẫu khi bấm Back để nó có thể về bước sửa hoặc hỏi trước khi bỏ.
  const [keepRequest, setKeepRequest] = useState(false);
  const [requestRoom, setRequestRoom] = useState<Pick<Room, 'id' | 'buildingId'> | null>(null);
  const allowRequest = !!token && !props.embedded && props.buildings === undefined;
  const showRequest = allowRequest && (requestInUrl || keepRequest);
  useEffect(() => { if (requestInUrl) setKeepRequest(true); }, [requestInUrl]);
  const toggleRequest = (open: boolean) => {
    setKeepRequest(open);
    if (!open) setRequestRoom(null);
    if (open === requestInUrl) return;
    const next = new URLSearchParams(params);
    if (open) next.set("giay-coc", "1");
    else next.delete("giay-coc");
    setParams(next, { replace: !open });
  };
  const isEmbedded = !!props.embedded;
  // In-app: chỉ gọi RPC token khi KHÔNG được truyền sẵn buildings.
  // Mẫu cọc dùng danh sách rút gọn từ máy chủ. Không tải sơ đồ hoặc phòng đã ẩn.
  const { data, isLoading, isError, error, refetch, readFresh } = usePhongTrong(props.buildings || showRequest ? undefined : token);
  // Dữ liệu truyền vào, kể cả [], là kết quả có chủ đích của màn hình in-app.
  const sourced = props.buildings ?? data;
  const buildings = sourced ?? [];

  const [propId, setPropId] = usePersistedState<string>("flt:phong-trong:propId", OVERVIEW);
  const [view, setView] = usePersistedState<"map" | "list">("flt:phong-trong:view", "list");
  const [district, setDistrict] = usePersistedState("flt:phong-trong:district", "all");
  const [band, setBand] = usePersistedState<string>("flt:phong-trong:band", "all");
  const showRented = false;
  const isOverview = propId === OVERVIEW;
  // Id lạ trong localStorage (dải giá cũ) → coi như "Mọi giá".
  const bandTest = useMemo(
    () => (PRICE_BANDS.find((b) => b.id === band) ?? PRICE_BANDS[0]).test,
    [band],
  );

  const [room, setRoom] = useState<Room | null>(null);
  // Detail follows fresh reader facts after notice edits/return/holds; no stale room snapshot.
  const currentRoom = room ? buildings.flatMap((b) => b.rooms).find((r) => r.id === room.id && shownInList(r)) ?? null : null;
  const [sheetShow, setSheetShow] = useState(false);
  useEffect(() => {
    if (room && !currentRoom) { setRoom(null); setSheetShow(false); }
  }, [room, currentRoom]);
  // Match the canonical reservation writer: deposits.create on this building.
  const { data: session } = useSession();
  const { data: perms } = useMyPermissions();
  const canQuickDeposit = (r: Room) => !!session?.user && canUse(perms, "deposits", "create", r.buildingId);
  // "Lock tạm": ẩn phòng khỏi danh sách sale 6/12/24 giờ. Gỡ lock: người đã lock hoặc người
  // được tạo cọc (máy chủ kiểm lại cả hai). Lock chỉ hiện trên dữ liệu trong app.
  const canLock = (r: Room) => !!session?.user && canUse(perms, "sale_phong", "lock_room", r.buildingId);
  const canReleaseLock = (r: Room) => (!!r.saleLock?.lockedByMe && canLock(r)) || canQuickDeposit(r);
  const [lockAction, setLockAction] = useState<SaleLockAction | null>(null);
  // Mở bán lại / Giữ tiếp phòng chờ khách sang nhượng: máy chủ báo exitHold.canManage (contracts.terminate ở toà).
  const canManageHold = (r: Room) => !!session?.user && !!r.exitHold?.canManage;
  const [holdAction, setHoldAction] = useState<ExitHoldAction | null>(null);
  const holdRoom = holdAction ? buildings.flatMap((b) => b.rooms).find((r) => r.id === holdAction.roomId) : undefined;
  const currentHold = holdAction && holdRoom?.exitHold?.exitCaseId === holdAction.hold.exitCaseId ? holdRoom.exitHold : undefined;
  // Bộ đo đếm: no-op khi không có token; is_staff = đang đăng nhập (cờ boolean, KHÔNG id/email).
  const tracker = useTracking(token, !!session?.user);
  const [depositRoom, setDepositRoom] = useState<Room | null>(null);
  const openDeposit = (r: Room) => {
    if (!canQuickDeposit(r)) return;
    setDepositRoom(r);
    tracker.track("deposit_dialog", {
      room_id: r.id, room_code: r.code, room_name: roomLabel(r),
      building_id: r.buildingId, building_name: r.buildingName,
    });
  };
  const [toast, setToast] = useState({ msg: "", show: false });
  const toastTimer = useRef<number | undefined>(undefined);

  // Nút tim «lưu phòng quan tâm» đã bỏ (chủ chốt 06/12/2026): dọn khoá cũ một lần.
  useEffect(() => {
    try { localStorage.removeItem("pt_saved"); } catch { /* privacy mode: không có localStorage */ }
  }, []);

  const districts = useMemo(
    () => ["all", ...Array.from(new Set(buildings.map((p) => p.district)))],
    [buildings],
  );
  const visibleBuildings = useMemo(
    () => buildings.filter((p) => district === "all" || p.district === district),
    [buildings, district],
  );
  // Chip toà nhà đếm tổng trước khi lọc giá; số theo khoảng giá nằm ở dòng «Theo bộ lọc».
  const totalFree = useMemo(
    () => visibleBuildings.reduce((n, p) => n + p.freeCount, 0),
    [visibleBuildings],
  );
  const building = buildings.find((p) => p.id === propId) || buildings[0];

  // Thanh Khu vực / Toà nhà: kéo chuột, lăn dọc ⇒ ngang, mũi tên cho chuột, tự đưa chip đang chọn vào giữa.
  const districtRail = useChipRail(district, districts.join("|"));
  const propRail = useChipRail(isOverview ? OVERVIEW : building?.id ?? "", visibleBuildings.map((b) => b.id).join("|"));
  // Đầu trang cuộn cùng danh sách; cuộn xuống thì còn một dòng tóm tắt bộ lọc (chạm để mở lại).
  const header = useCollapsingHeader();

  const pickDistrict = (d: string) => {
    tracker.track("building_select", { metadata: { kind: "district", district: d } });
    setDistrict(d);
    // Toà đang xem vẫn thuộc khu mới (hoặc «Tất cả») thì giữ; không thì về «Tổng hợp» của khu đó.
    const nextProp = nextPropIdForDistrict(d, isOverview ? OVERVIEW : building?.id ?? OVERVIEW, buildings);
    if (nextProp !== propId) setPropId(nextProp);
  };

  // Chọn dải giá (chip) — ghi building_select kèm metadata (event_type có CHECK ở DB, không thêm loại mới).
  const pickBand = (id: string) => {
    tracker.track("building_select", { metadata: { kind: "price_band", band: id } });
    setBand(id);
  };

  // Chọn tòa (chip) — ghi building_select.
  const selectBuilding = (id: string) => {
    setPropId(id);
    if (id === OVERVIEW) {
      tracker.track("building_select", { metadata: { overview: true } });
    } else {
      const b = buildings.find((p) => p.id === id);
      tracker.track("building_select", { building_id: id, building_name: b?.name });
    }
  };

  // Đổi chế độ Danh sách/Sơ đồ — ghi view_mode (+ floorplan_view khi vào Sơ đồ).
  const changeView = (v: "map" | "list") => {
    setView(v);
    tracker.track("view_mode", { metadata: { view: v } });
    if (v === "map") {
      tracker.track("floorplan_view", isOverview
        ? { metadata: { overview: true } }
        : { building_id: building.id, building_name: building.name });
    }
  };

  const listRooms = useMemo(() => {
    if (!building) return [] as Room[];
    return building.rooms
      .filter((r) => (showRented || shownInList(r)) && bandTest(r.price))
      .sort((a, b) => b.floor - a.floor || a.no - b.no);
  }, [building, bandTest]);

  const exportCount = buildings.reduce((sum, b) => sum + b.freeCount, 0);
  const filteredCounts = useMemo(() => {
    const counts = { ready: 0, soon: 0, pass: 0, preparing: 0, confirm: 0 };
    const rows = isOverview ? visibleBuildings.flatMap(b => b.rooms) : listRooms;
    for (const room of rows) {
      if (!bandTest(room.price)) continue;
      if (room.status === 'pass') counts.pass++;
      if (room.status === 'soon') {
        if (room.saleFact?.kind === 'confirm_notice') counts.confirm++;
        else counts.soon++;
      }
      if (room.status === 'free') {
        if (room.saleFact?.kind === 'preparing') counts.preparing++;
        else counts.ready++;
      }
    }
    return counts;
  }, [isOverview, visibleBuildings, listRooms, bandTest]);
  const filteredTotal = Object.values(filteredCounts).reduce((a, b) => a + b, 0);
  // Dòng tóm tắt khi đầu trang thu gọn: «102LVT · Quận Gò Vấp · < 4tr · 3 đang chào» (cùng số với «Theo bộ lọc»).
  const filterSummary = `${isOverview ? "Tổng hợp" : building?.name ?? ""} · ${district === "all" ? "Mọi khu vực" : district} · ${priceBandLabel(band)} · ${filteredTotal} đang chào`;

  // Đo thời gian xem chi tiết mỗi phòng: chốt dwell khi đóng / mở phòng khác / rời trang.
  const roomDwell = useRef<{ id: string; code: string; label: string; bid: string; bname: string; at: number } | null>(null);
  const emitRoomDwell = () => {
    const d = roomDwell.current;
    if (!d) return;
    roomDwell.current = null;
    const at = typeof performance !== "undefined" ? performance.now() : Date.now();
    tracker.track("room_open", {
      room_id: d.id, room_code: d.code, room_name: d.label,
      building_id: d.bid, building_name: d.bname, dwell_ms: at - d.at,
    });
  };
  const emitDwellRef = useRef(emitRoomDwell);
  emitDwellRef.current = emitRoomDwell;
  useEffect(() => () => emitDwellRef.current(), []); // chốt dwell phòng đang mở khi rời trang

  const openRoom = (r: Room) => {
    emitRoomDwell(); // chốt phòng trước (nếu có)
    roomDwell.current = {
      id: r.id, code: r.code, label: roomLabel(r), bid: r.buildingId, bname: r.buildingName,
      at: typeof performance !== "undefined" ? performance.now() : Date.now(),
    };
    setRoom(r);
    requestAnimationFrame(() => setSheetShow(true));
  };
  const closeSheet = () => { emitRoomDwell(); setSheetShow(false); window.setTimeout(() => setRoom(null), 300); };
  // Đóng thẻ phòng trước: thẻ nằm trên lớp hộp thoại của app (như Lock tạm / Tạo cọc).
  const openHold = (r: Room, mode: ExitHoldAction["mode"]) => {
    if (!r.exitHold || !canManageHold(r)) return;
    closeSheet();
    setHoldAction({ mode, roomId: r.id, roomLabel: `${r.buildingName} · Phòng ${r.code}`, hold: r.exitHold });
  };

  const showToast = (msg: string) => {
    setToast({ msg, show: true });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast((x) => ({ ...x, show: false })), 2200);
  };

  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");

  // "Tải ảnh": xuất bảng DANH SÁCH PHÒNG TRỐNG (kiểu file Excel Sale gửi Zalo).
  // Luôn lấy TOÀN BỘ phòng còn chào được, KHÔNG theo bộ lọc đang chọn trên màn
  // hình. Lazy-import để phần vẽ canvas không nằm trong chunk mở trang.
  // Giao ảnh (một tệp PNG): máy tính tải <a download> (báo «đã gửi lệnh», không báo «đã tải»);
  // điện thoại chia sẻ được tệp → bảng chia sẻ; webview / máy không chia sẻ → lớp phủ nhấn giữ ảnh.
  const [exporting, setExporting] = useState(false);
  const [listImage, setListImage] = useState<{ url: string; file: File; rooms: number; canShare: boolean; note: string | null } | null>(null);
  const listImageUrl = listImage?.url;
  useEffect(() => () => { if (listImageUrl) URL.revokeObjectURL(listImageUrl); }, [listImageUrl]);
  const closeListImage = () => setListImage(null);
  const trackListImage = (rooms: number, mode: string, extra: Record<string, unknown> = {}) =>
    tracker.track("share", { metadata: { kind: "export_image", rooms, mode, ...extra } });
  const openListImage = (file: File, rooms: number, canShare: boolean, note: string | null) =>
    setListImage({ url: URL.createObjectURL(file), file, rooms, canShare, note });

  const deliverListImage = async (file: File, rooms: number, changed = "") => {
    const env = readDeviceEnv();
    if (isDesktopEnv(env)) {
      const url = URL.createObjectURL(file);
      const a = document.createElement("a");
      a.href = url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Chờ hết nhịp hiện tại rồi mới thu hồi URL (Safari huỷ tải nếu revoke ngay).
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      trackListImage(rooms, "anchor");
      showToast(changed + `Đã gửi lệnh tải ảnh ${rooms} phòng trống, sắp trống và pass — kiểm tra thư mục Tải về`);
      return;
    }
    if (changed) showToast(changed.trim());
    const nav = navigator as ShareNavigator;
    let canShare = false;
    try { canShare = !!nav.share && !!nav.canShare?.({ files: [file] }); } catch { canShare = false; }
    // Đã chờ đọc danh sách + vẽ ảnh: cử chỉ có thể đã hết hạn. Trình duyệt báo được thì khỏi thử.
    const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
    if (canShare && nav.share && activation?.isActive !== false) {
      try {
        await nav.share({ files: [file] });
        trackListImage(rooms, "share_files", { files: 1 });
        return;
      } catch (e) {
        const c = classifyShareError(e, { ready: false, files: 1 });
        if (c.kind === "aborted") return;
        tracker.trackError({ kind: "ui", where: "share", msg: "export_image_" + c.code });
        // Hết hạn cử chỉ → lớp phủ có nút chia sẻ (một cú chạm mới); từ chối thật → chỉ nhấn giữ.
        openListImage(file, rooms, c.kind === "retry_lots", c.kind === "retry_lots" ? null : "Máy từ chối chia sẻ ảnh — nhấn giữ ảnh để lưu.");
        return;
      }
    }
    trackListImage(rooms, "save_view", { can_share: canShare, in_app: isInAppBrowser(env.ua) });
    openListImage(file, rooms, canShare, null);
  };

  const shareListImage = () => {
    const v = listImage;
    const nav = navigator as ShareNavigator;
    if (!v || !nav.share) return;
    let pending: Promise<void>;
    try { pending = nav.share({ files: [v.file] }); } catch (e) { pending = Promise.reject(e); }
    pending.then(() => { trackListImage(v.rooms, "share_files", { files: 1, step: "overlay" }); closeListImage(); }, (e: unknown) => {
      const c = classifyShareError(e, { ready: true, files: 1 });
      if (c.kind === "aborted") return;
      tracker.trackError({ kind: "ui", where: "share", msg: "export_image_" + c.code });
      setListImage((x) => x && { ...x, canShare: false, note: "Máy từ chối chia sẻ ảnh — nhấn giữ ảnh để lưu." });
    });
  };

  const exportImage = async () => {
    if (exporting) return;
    setExporting(true);
    let out: { file: File; rooms: number } | null = null;
    try {
      const { createRoomListImageFile } = await import("./exportRoomListImage");
      const refresh = props.buildings === undefined ? readFresh : props.readFreshBuildings;
      if (!refresh) throw new Error('Không có nguồn đối chiếu');
      const freshBuildings = await refresh();
      out = await createRoomListImageFile(freshBuildings);
    } catch {
      showToast("Chưa xác minh được danh sách mới nhất để tạo ảnh. Vui lòng thử lại.");
      return;
    } finally {
      setExporting(false);
    }
    const n = out?.rooms ?? 0;
    const changed = n !== exportCount ? `Danh sách đã đổi từ ${exportCount} còn ${n} phòng. ` : "";
    if (!out) { showToast(changed + "Hiện chưa có phòng để xuất ảnh"); return; }
    await deliverListImage(out.file, out.rooms, changed);
  };

  const listImageActions: SaveViewAction[] = [];
  if (listImage?.canShare) listImageActions.push({ label: "Lưu / chia sẻ ảnh", icon: <Icon.Share />, primary: true, onClick: shareListImage });
  if (listImage && isInAppBrowser(typeof navigator !== "undefined" ? navigator.userAgent : "")) {
    listImageActions.push({ label: "Sao chép link để mở bằng trình duyệt", icon: <Icon.Copy />,
      onClick: () => void copyText(window.location.href).then((ok) => showToast(ok ? "Đã sao chép link — dán vào Safari/Chrome để lưu ảnh" : "Không sao chép được link")) });
  }
  // Esc đóng lớp phủ ảnh danh sách.
  useEffect(() => {
    if (!listImage) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setListImage(null); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [listImage]);

  // Ghi lỗi tải dữ liệu / token sai (không log giá trị token).
  useEffect(() => {
    if (token && isError) tracker.trackError({ kind: "fetch_or_token", where: "usePhongTrong", msg: "Tải danh sách phòng trống thất bại" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isError, token]);

  // Chỉ còn `isLoading`: vế `!(data && data.length)` cũ là THỪA, không phải rút gọn cho gọn.
  // React Query v5 khai `isLoading: true` DUY NHẤT ở nhánh QueryObserverLoadingResult, mà nhánh
  // đó có `data: undefined` (xem @tanstack/query-core). Nói cách khác `isLoading` = `isPending &&
  // isFetching`, nên khi đã có dữ liệu và đang refetch nền thì `isLoading` vốn đã là false —
  // đúng thứ mà vế kia định bảo vệ. Giữ lại thì TS thu hẹp `data` xuống `never` và báo lỗi.
  if (token && isLoading) {
    // Khối xám dạng thẻ phòng thay "⏳ Đang tải…" (chủ chốt 02/10/2026); câu cũ chỉ còn cho
    // trình đọc màn hình. Quá 8 giây mới có dòng "Mạng đang chậm" + Thử lại.
    return (
      <div id="stage"><div className="app"><div style={{ padding: 16, marginTop: 24 }}>
        <LoadingState label="danh sách phòng" variant="list" rows={6} onRetry={() => void refetch()} />
      </div></div></div>
    );
  }
  if ((!isEmbedded && props.buildings === undefined && !token) ||
      (token && isError && error instanceof PublicRoomLinkError)) {
    return (
      <div id="stage"><div className="app"><div className="empty" style={{ marginTop: 80 }}>
        <div className="e-ic">🔒</div><p>Liên kết không hợp lệ hoặc đã hết hạn.<br/>Vui lòng liên hệ quản lý để lấy link mới.</p>
      </div></div></div>
    );
  }
  if (showRequest && token) {
    return (
      <Suspense fallback={<LoadingState label="biểu mẫu giấy cọc" variant="list" rows={3} />}>
        <SaleDepositPage key={token} token={token} initialRoomId={requestRoom?.id}
          backRequested={!requestInUrl} onKeep={() => toggleRequest(true)}
          onClose={() => toggleRequest(false)} />
      </Suspense>
    );
  }
  if (token && isError) {
    return (
      <div id="stage"><div className="app"><div className="empty" style={{ marginTop: 80 }}>
        <p>Chưa tải được danh sách phòng. Vui lòng thử lại.</p>
        <button type="button" className="empty-retry" onClick={() => void refetch()}>Thử lại</button>
      </div></div></div>
    );
  }
  const requestButton = allowRequest && <button type="button" className="pt-commission" onClick={() => toggleRequest(true)}>
    <FileText aria-hidden="true" />Giấy cọc
  </button>;
  if (buildings.length === 0) {
    return (
      <div id="stage" className={isEmbedded ? "embed" : undefined}><div className="app"><div className="empty" style={{ marginTop: 40 }}>
        <div className="e-ic">🏠</div><p>Hiện chưa có phòng trống.</p>
        {allowRequest && <div className="seg">{requestButton}</div>}
      </div></div></div>
    );
  }

  return (
    <TrackingProvider tracker={tracker}>
    <div id="stage" className={isEmbedded ? "embed" : undefined}>
      <div className="app">
        <div className={"scroll" + (header.collapsed ? " collapsed" : "")} ref={header.scrollRef}>
          {/* Dòng tóm tắt dính trên cùng (chiều cao 0 trong luồng): chỉ hiện khi đầu trang đã cuộn khỏi màn. */}
          <div className="hdr-mini-wrap">
            <button type="button" className={"hdr-mini" + (header.collapsed ? " show" : "")} onClick={header.expand}
              tabIndex={header.collapsed ? 0 : -1} aria-hidden={!header.collapsed}
              aria-label={`Bộ lọc: ${filterSummary}. Chạm để mở bộ lọc`}>
              <Icon.Filter />
              <span className="hm-text"><b>{isOverview ? "Tổng hợp" : building?.name}</b> · {district === "all" ? "Mọi khu vực" : district} · {priceBandLabel(band)}</span>
              <span className="hm-count">{filteredTotal} đang chào</span>
              <Icon.Chevron className="hm-chev" />
            </button>
          </div>

          <div className="hdr" ref={header.headerRef}>
            <div className={"hdr-top" + (isEmbedded ? " embed" : "") + (requestButton ? " has-request" : "")}>
              {!isEmbedded && (
                <>
                  <div className="brand-mark"><span>R</span></div>
                  <div className="brand-txt">
                    <div className="brand-name">Phòng trống</div>
                    <div className="live"><i className="dot" />Live · {hh}</div>
                  </div>
                </>
              )}
              <div className="seg" role="group" aria-label="Chế độ xem">
                <button type="button" className={view === "list" ? "on" : ""} aria-pressed={view === "list"} onClick={() => changeView("list")}>
                  <Icon.List />Danh sách
                </button>
                <button type="button" className={view === "map" ? "on" : ""} aria-pressed={view === "map"} onClick={() => changeView("map")}>
                  <Icon.Grid />Sơ đồ
                </button>
              </div>
              {/* Giấy cọc không phải chế độ xem: khung .seg riêng cạnh nút Danh sách/Sơ đồ. */}
              {requestButton && <div className="seg">{requestButton}</div>}
              {isEmbedded && <PriceBandSelect band={band} setBand={pickBand} />}
            </div>

            <div className="hdr-row">
              <div className="chip-rail grow" role="group" aria-label="Khu vực">
                <div className="districts" ref={districtRail.ref}>
                  {districts.map((d) => (
                    <button key={d} type="button" className={"dist-chip" + (district === d ? " on" : "")} aria-pressed={district === d} data-chip-on={district === d ? "true" : undefined} onClick={() => pickDistrict(d)}>
                      <span className="chip-face">{d === "all" ? "Mọi khu vực" : d}</span>
                    </button>
                  ))}
                </div>
                {districtRail.showLeft && <button type="button" className="rail-arrow left" aria-label="Cuộn khu vực sang trái" onClick={() => districtRail.scrollByPage(-1)}><Icon.Chevron /></button>}
                {districtRail.showRight && <button type="button" className="rail-arrow right" aria-label="Cuộn khu vực sang phải" onClick={() => districtRail.scrollByPage(1)}><Icon.Chevron /></button>}
              </div>
              {!isEmbedded && <PriceBandSelect band={band} setBand={pickBand} />}
            </div>

            {/* Số trên chip toà là tổng TRƯỚC khi lọc giá; số theo khoảng giá nằm ở dòng «Theo bộ lọc» bên dưới. */}
            <div className="chip-rail" role="group" aria-label="Tòa nhà · Tổng trước khi lọc giá">
              <div className="props" ref={propRail.ref}>
                <button type="button" className={"prop-chip" + (isOverview ? " on" : "")} aria-pressed={isOverview} data-chip-on={isOverview ? "true" : undefined} onClick={() => selectBuilding(OVERVIEW)}>
                  <span className="pc-name">Tổng hợp</span>
                  <span className="pc-meta">{visibleBuildings.length} tòa · {totalFree} đang chào</span>
                </button>
                {visibleBuildings.map((p) => {
                  const on = !isOverview && p.id === building?.id;
                  return (
                    <button key={p.id} type="button" className={"prop-chip" + (on ? " on" : "")} aria-pressed={on} data-chip-on={on ? "true" : undefined} onClick={() => selectBuilding(p.id)}>
                      <span className="pc-name">{p.name}</span>
                      <span className="pc-meta">{p.area} · {p.freeCount} đang chào</span>
                    </button>
                  );
                })}
              </div>
              {propRail.showLeft && <button type="button" className="rail-arrow left" aria-label="Cuộn toà nhà sang trái" onClick={() => propRail.scrollByPage(-1)}><Icon.Chevron /></button>}
              {propRail.showRight && <button type="button" className="rail-arrow right" aria-label="Cuộn toà nhà sang phải" onClick={() => propRail.scrollByPage(1)}><Icon.Chevron /></button>}
            </div>

            {/* Dòng cuối: số theo bộ lọc, cạnh nút ảnh ghi rõ ảnh lấy TẤT CẢ phòng (không theo bộ lọc). */}
            <div className="hdr-foot">
              <div className="filtered-summary" aria-live="polite">
                <strong>Theo bộ lọc · {filteredTotal} đang chào</strong>
                {' · '}{filteredCounts.ready} trống sẵn · {filteredCounts.soon} sắp trống · {filteredCounts.pass} pass
                {filteredCounts.preparing > 0 && <> · {filteredCounts.preparing} đang chuẩn bị</>}
                {filteredCounts.confirm > 0 && <> · {filteredCounts.confirm} cần xác nhận ngày trống</>}
              </div>
              {!isEmbedded && (
                <button
                  type="button"
                  className="hdr-dl"
                  onClick={exportImage}
                  disabled={exporting}
                  title="Tải ảnh danh sách phòng trống"
                >
                  <Icon.Download /><span>{exporting ? "Đang tạo…" : `Tải ảnh tất cả ${exportCount} phòng`}</span>
                </button>
              )}
            </div>
          </div>

          {view === "map"
            ? (isOverview
                ? visibleBuildings.map((b) => (
                    <FloorPlan key={b.id} building={b} showRented={showRented} bandTest={bandTest} onOpen={openRoom} />
                  ))
                : <FloorPlan building={building} showRented={showRented} bandTest={bandTest} onOpen={openRoom} />)
            : (isOverview
                ? <OverviewView buildings={visibleBuildings} showRented={showRented} bandTest={bandTest} onOpen={openRoom} onQuickDeposit={openDeposit} canQuickDeposit={canQuickDeposit} />
                : <ListView rooms={listRooms} onOpen={openRoom} />)}
        </div>

        <DetailSheet room={currentRoom} show={sheetShow} onClose={closeSheet} onToast={showToast} onGo={openRoom} buildings={buildings} onQuickDeposit={currentRoom && canQuickDeposit(currentRoom) ? (r) => { closeSheet(); openDeposit(r); } : undefined}
          onSendProof={allowRequest ? r => { closeSheet(); setRequestRoom({ id: r.id, buildingId: r.buildingId }); toggleRequest(true); } : undefined}
          onLock={currentRoom && canLock(currentRoom) ? (r) => { if (canLock(r)) { closeSheet(); setLockAction({ room: r, mode: "lock" }); } } : undefined}
          onReleaseLock={currentRoom && canReleaseLock(currentRoom) ? (r) => { if (canReleaseLock(r)) { closeSheet(); setLockAction({ room: r, mode: "release" }); } } : undefined}
          canReleaseLock={canReleaseLock}
          onReopenHold={currentRoom && canManageHold(currentRoom) ? (r) => openHold(r, "reopen") : undefined}
          onExtendHold={currentRoom && canManageHold(currentRoom) ? (r) => openHold(r, "extend") : undefined} />
        {/* Chỉ mount khi có quyền tạo cọc: modal gọi useAccounts() ngay lúc render,
            khách vãng lai (anon) sẽ bị RLS chặn và nổ toast đỏ "Không thể tải
            danh sách sổ quỹ" giữa trang công khai. Không có quyền thì depositRoom
            luôn null nên bỏ mount cũng không mất chức năng gì. */}
        {depositRoom && canQuickDeposit(depositRoom) && (
          <Suspense fallback={null}>
            <QuickDepositModal room={depositRoom} onClose={() => setDepositRoom(null)} onDone={showToast} />
          </Suspense>
        )}
        {lockAction && (lockAction.mode === "lock" ? canLock(lockAction.room) : canReleaseLock(lockAction.room)) && (
          <Suspense fallback={null}>
            <LockRoomModal action={lockAction} onClose={() => setLockAction(null)} onDone={showToast} />
          </Suspense>
        )}
        {holdAction && session?.user && (
          <Suspense fallback={null}>
            <ExitHoldDialog key={`${holdAction.roomId}:${holdAction.mode}`} action={{ ...holdAction, hold: currentHold ?? holdAction.hold }}
              blockedReason={holdRoom ? exitHoldActionBlockedReason(holdAction.hold, holdRoom.exitHold)
                : "Phòng không còn trong danh sách của bạn; không thể gửi thay đổi."}
              onClose={() => setHoldAction(null)} />
          </Suspense>
        )}
        {listImage && (
          <SaveImagesView
            title={`Ảnh danh sách ${listImage.rooms} phòng trống`}
            hint="Nhấn giữ ảnh → chọn «Lưu ảnh» (hoặc «Thêm vào Ảnh»)."
            note={listImage.note}
            images={[{ src: listImage.url, alt: "Danh sách phòng trống" }]}
            actions={listImageActions}
            onClose={closeListImage} />
        )}
        <Toast msg={toast.msg} show={toast.show} />
      </div>
    </div>
    </TrackingProvider>
  );
}
