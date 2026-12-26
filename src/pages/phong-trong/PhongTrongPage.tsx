import { hasPrecontractDeposit } from './depositHold';
import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { FileCheck2 } from "lucide-react";
import { Icon } from "./icons";
import { FilterBar, FloorPlan, ListView, OverviewView, PRICE_BANDS } from "./PhongTrongParts";
import { DetailSheet, Toast } from "./PhongTrongSheet";
import { type Building, type Room } from "./sampleData";
import { PublicRoomLinkError } from "./supabaseData";
import { usePhongTrong } from "./usePhongTrong";
import { usePhongTrongStyles } from "./usePhongTrongStyles";
import { QuickDepositModal } from "./QuickDepositModal";
import { LockRoomModal, type SaleLockAction } from "./LockRoomModal";
import { useSession } from "@/hooks/useAuth";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { canUse } from "@/lib/permissionPages";
import { useTracking, TrackingProvider } from "./useTracking";
import { usePersistedState } from "@/hooks/usePersistedState";
import { LoadingState } from "@/components/loading/LoadingState";
import { exitHoldActionBlockedReason, isExitHeld } from "./exitHold";
import type { ExitHoldAction } from "@/components/sale-phong/ExitHoldDialog";

/** Giá trị đặc biệt cho chip "Tổng hợp" trong hàng chọn tòa nhà (xem tất cả tòa). */
const OVERVIEW = "__overview__";
// Chỉ nhân viên trong app mở hộp thoại này; link công khai không tải mã hộp thoại và hook ghi.
const ExitHoldDialog = lazy(() => import("@/components/sale-phong/ExitHoldDialog"));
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
  const { data, isLoading, isError, error, refetch, readFresh } = usePhongTrong(props.buildings ? undefined : token);
  // Dữ liệu truyền vào, kể cả [], là kết quả có chủ đích của màn hình in-app.
  const sourced = props.buildings ?? data;
  const buildings = sourced ?? [];
  const hasBuildings = buildings.length > 0;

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
      room_id: r.id, room_code: r.code, room_name: String(r.no),
      building_id: r.buildingId, building_name: r.buildingName,
    });
  };
  const [toast, setToast] = useState({ msg: "", show: false });
  const toastTimer = useRef<number | undefined>(undefined);
  const propsRef = useRef<HTMLDivElement>(null);
  const districtsRef = useRef<HTMLDivElement>(null);

  const [saved, setSaved] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem("pt_saved") || "[]"); } catch { return []; }
  });
  useEffect(() => { localStorage.setItem("pt_saved", JSON.stringify(saved)); }, [saved]);
  const toggleSave = (id: string) => {
    tracker.track("favorite", { room_id: id, metadata: { on: !saved.includes(id) } });
    setSaved((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  };

  // Kéo ngang hàng quận + tòa nhà: vuốt trên mobile (native) + kéo chuột trên desktop.
  useEffect(() => {
    const els = [propsRef.current, districtsRef.current].filter(Boolean) as HTMLDivElement[];
    const cleanups = els.map((el) => {
      let down = false, startX = 0, startScroll = 0, moved = false;
      const onDown = (e: MouseEvent) => { down = true; moved = false; startX = e.pageX; startScroll = el.scrollLeft; el.classList.add("dragging"); };
      const onMove = (e: MouseEvent) => { if (!down) return; const dx = e.pageX - startX; if (Math.abs(dx) > 4) moved = true; el.scrollLeft = startScroll - dx; };
      const onUp = () => { down = false; el.classList.remove("dragging"); };
      const onClick = (e: MouseEvent) => { if (moved) { e.preventDefault(); e.stopPropagation(); } };
      el.addEventListener("mousedown", onDown);
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      el.addEventListener("click", onClick, true);
      return () => {
        el.removeEventListener("mousedown", onDown);
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        el.removeEventListener("click", onClick, true);
      };
    });
    return () => cleanups.forEach((c) => c());
  }, [showRequest, hasBuildings]);

  const districts = useMemo(
    () => ["all", ...Array.from(new Set(buildings.map((p) => p.district)))],
    [buildings],
  );
  const visibleBuildings = useMemo(
    () => buildings.filter((p) => district === "all" || p.district === district),
    [buildings, district],
  );
  const totalFree = useMemo(
    () => visibleBuildings.reduce((n, p) => n + p.freeCount, 0),
    [visibleBuildings],
  );
  const building = buildings.find((p) => p.id === propId) || buildings[0];

  const pickDistrict = (d: string) => {
    tracker.track("building_select", { metadata: { kind: "district", district: d } });
    setDistrict(d);
    if (isOverview) return; // giữ chế độ "Tổng hợp" khi đổi quận
    const first = buildings.find((p) => d === "all" || p.district === d);
    if (first) setPropId(first.id);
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

  // Đo thời gian xem chi tiết mỗi phòng: chốt dwell khi đóng / mở phòng khác / rời trang.
  const roomDwell = useRef<{ id: string; code: string; no: number; bid: string; bname: string; at: number } | null>(null);
  const emitRoomDwell = () => {
    const d = roomDwell.current;
    if (!d) return;
    roomDwell.current = null;
    const at = typeof performance !== "undefined" ? performance.now() : Date.now();
    tracker.track("room_open", {
      room_id: d.id, room_code: d.code, room_name: String(d.no),
      building_id: d.bid, building_name: d.bname, dwell_ms: at - d.at,
    });
  };
  const emitDwellRef = useRef(emitRoomDwell);
  emitDwellRef.current = emitRoomDwell;
  useEffect(() => () => emitDwellRef.current(), []); // chốt dwell phòng đang mở khi rời trang

  const openRoom = (r: Room) => {
    emitRoomDwell(); // chốt phòng trước (nếu có)
    roomDwell.current = {
      id: r.id, code: r.code, no: r.no, bid: r.buildingId, bname: r.buildingName,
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
  const [exporting, setExporting] = useState(false);
  const exportImage = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const { downloadRoomListImage } = await import("./exportRoomListImage");
      const refresh = props.buildings === undefined ? readFresh : props.readFreshBuildings;
      if (!refresh) throw new Error('Không có nguồn đối chiếu');
      const freshBuildings = await refresh();
      const n = await downloadRoomListImage(freshBuildings);
      tracker.track("share", { metadata: { kind: "export_image", rooms: n } });
      const changed = n !== exportCount ? `Danh sách đã đổi từ ${exportCount} còn ${n} phòng. ` : '';
      showToast(changed + (n ? `Đã tải ảnh ${n} phòng trống, sắp trống và pass` : "Hiện chưa có phòng để xuất ảnh"));
    } catch {
      showToast("Chưa xác minh được danh sách mới nhất để tạo ảnh. Vui lòng thử lại.");
    } finally {
      setExporting(false);
    }
  };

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
  if (showRequest && sourced) {
    return (
      <Suspense fallback={<LoadingState label="biểu mẫu giấy cọc" variant="list" rows={3} />}>
        <SaleDepositPage key={token} buildings={buildings} initialBuildingId={requestRoom?.buildingId ?? propId}
          initialRoomId={requestRoom?.id} refreshFailed={isError}
          backRequested={!requestInUrl} onKeep={() => toggleRequest(true)}
          onClose={() => toggleRequest(false)} />
      </Suspense>
    );
  }
  if (token && isError) {
    return (
      <div id="stage"><div className="app"><div className="empty" style={{ marginTop: 80 }}>
        <p>Chưa tải được danh sách phòng. Vui lòng thử lại.</p>
        <button type="button" onClick={() => void refetch()}>Thử lại</button>
      </div></div></div>
    );
  }
  const requestButton = allowRequest && <button type="button" className="pt-commission" onClick={() => toggleRequest(true)}>
    <FileCheck2 aria-hidden="true" />Giấy cọc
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
        <div className="hdr">
          {!isEmbedded && (
            <div className="hdr-top">
              <div className="brand-mark"><span>R</span></div>
              <div className="brand-txt">
                <div className="brand-name">Phòng trống</div>
                <div className="brand-sub">Bảng phòng trực tiếp cho Sale</div>
              </div>
              <button
                type="button"
                className="hdr-dl"
                onClick={exportImage}
                disabled={exporting}
                title="Tải ảnh danh sách phòng trống"
              >
                <Icon.Download /><span>{exporting ? "Đang tạo…" : `Tải ảnh tất cả ${exportCount} phòng`}</span>
              </button>
              <div className="live"><i className="dot" />Live · {hh}</div>
            </div>
          )}

          <div className="seg">
            <button className={view === "list" ? "on" : ""} onClick={() => changeView("list")}>
              <Icon.Photo />Danh sách
            </button>
            <button className={view === "map" ? "on" : ""} onClick={() => changeView("map")}>
              <Icon.Grid />Sơ đồ
            </button>
            {requestButton}
          </div>

          <div className="sel-lbl">Quận</div>
          <div className="districts" ref={districtsRef}>
            {districts.map((d) => (
              <button key={d} className={"dist-chip" + (district === d ? " on" : "")} onClick={() => pickDistrict(d)}>
                {d === "all" ? "Tất cả" : d}
              </button>
            ))}
          </div>

          <div className="sel-lbl">Tòa nhà · Tổng trước khi lọc giá</div>
          <div className="props" ref={propsRef}>
            <button className={"prop-chip" + (isOverview ? " on" : "")} onClick={() => selectBuilding(OVERVIEW)}>
              <span className="pc-name">Tổng hợp</span>
              <span className="pc-meta">{visibleBuildings.length} tòa · {totalFree} đang chào</span>
            </button>
            {visibleBuildings.map((p) => (
              <button key={p.id} className={"prop-chip" + (p.id === propId ? " on" : "")} onClick={() => selectBuilding(p.id)}>
                <span className="pc-name">{p.name}</span>
                <span className="pc-meta">{p.area} · {p.freeCount} đang chào</span>
              </button>
            ))}
          </div>

          <div className="sel-lbl">Khoảng giá</div>
          <FilterBar band={band} setBand={pickBand} />
          <div className="filtered-summary" aria-live="polite">
            <strong>Theo bộ lọc · {filteredTotal} đang chào</strong>
            {' · '}{filteredCounts.ready} trống sẵn · {filteredCounts.soon} sắp trống · {filteredCounts.pass} pass
            {filteredCounts.preparing > 0 && <> · {filteredCounts.preparing} đang chuẩn bị</>}
            {filteredCounts.confirm > 0 && <> · {filteredCounts.confirm} cần xác nhận ngày trống</>}
          </div>
        </div>

        <div className="scroll">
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

        <DetailSheet room={currentRoom} show={sheetShow} onClose={closeSheet} onToast={showToast} saved={saved} toggleSave={toggleSave} onGo={openRoom} buildings={buildings} onQuickDeposit={currentRoom && canQuickDeposit(currentRoom) ? (r) => { closeSheet(); openDeposit(r); } : undefined}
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
          <QuickDepositModal room={depositRoom} onClose={() => setDepositRoom(null)} onDone={showToast} />
        )}
        {lockAction && (lockAction.mode === "lock" ? canLock(lockAction.room) : canReleaseLock(lockAction.room)) && (
          <LockRoomModal action={lockAction} onClose={() => setLockAction(null)} onDone={showToast} />
        )}
        {holdAction && session?.user && (
          <Suspense fallback={null}>
            <ExitHoldDialog key={`${holdAction.roomId}:${holdAction.mode}`} action={{ ...holdAction, hold: currentHold ?? holdAction.hold }}
              blockedReason={holdRoom ? exitHoldActionBlockedReason(holdAction.hold, holdRoom.exitHold)
                : "Phòng không còn trong danh sách của bạn; không thể gửi thay đổi."}
              onClose={() => setHoldAction(null)} />
          </Suspense>
        )}
        <Toast msg={toast.msg} show={toast.show} />
      </div>
    </div>
    </TrackingProvider>
  );
}
