import { hasPrecontractDeposit } from './depositHold';
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./icons";
import { FilterBar, FloorPlan, ListView, OverviewView, PRICE_BANDS } from "./PhongTrongParts";
import { DetailSheet, Toast } from "./PhongTrongSheet";
import { type Building, type Room } from "./sampleData";
import { usePhongTrongStyles } from "./usePhongTrongStyles";
import { QuickDepositModal } from "./QuickDepositModal";
import { LockRoomModal, type SaleLockAction } from "./LockRoomModal";
import { useSession } from "@/hooks/useAuth";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { canUse } from "@/lib/permissionPages";
import { usePersistedState } from "@/hooks/usePersistedState";
import { exitHoldActionBlockedReason, isExitHeld } from "./exitHold";
import type { ExitHoldAction } from "@/components/sale-phong/ExitHoldDialog";

/** Giá trị đặc biệt cho chip "Tổng hợp" trong hàng chọn tòa nhà (xem tất cả tòa). */
const OVERVIEW = "__overview__";
const ExitHoldDialog = lazy(() => import("@/components/sale-phong/ExitHoldDialog"));
/** Nhân viên vẫn thấy phòng đang giữ cho khách sang nhượng (máy chủ che "rented" như Lock). */
const shownInList = (r: Room) => r.status !== "rented" || !!hasPrecontractDeposit(r) || isExitHeld(r);

/**
 * Bảng phòng trống của nhân viên, nằm trong «Sale Phòng» trên điện thoại. Chỉ hiện dữ liệu được truyền vào, kể cả danh sách
 * rỗng. Link gửi cho sale bên ngoài là trang khác (sale-link/SaleLinkPage).
 */
export default function PhongTrongPage({ buildings }: { buildings: Building[] }) {
  usePhongTrongStyles();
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
  const [depositRoom, setDepositRoom] = useState<Room | null>(null);
  const openDeposit = (r: Room) => {
    if (!canQuickDeposit(r)) return;
    setDepositRoom(r);
  };
  const [toast, setToast] = useState({ msg: "", show: false });
  const toastTimer = useRef<number | undefined>(undefined);
  const propsRef = useRef<HTMLDivElement>(null);
  const districtsRef = useRef<HTMLDivElement>(null);

  // Nút Tim «lưu phòng quan tâm» đã bỏ (chủ chốt 06/12): xoá khoá cũ còn trên máy một lần.
  useEffect(() => {
    try { localStorage.removeItem("pt_saved"); } catch { /* chế độ riêng tư: không có localStorage */ }
  }, []);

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
  }, [hasBuildings]);

  const districts = useMemo(
    () => ["all", ...Array.from(new Set(buildings.map((p) => p.district)))],
    [buildings],
  );
  // Khu vực lạ còn lưu từ bản trước (tên cụm như «JOEY», tên phường) → coi như "Tất cả", như dải giá; không ghi đè chỗ lưu.
  const activeDistrict = districts.includes(district) ? district : "all";
  const visibleBuildings = useMemo(
    () => buildings.filter((p) => activeDistrict === "all" || p.district === activeDistrict),
    [buildings, activeDistrict],
  );
  const totalFree = useMemo(
    () => visibleBuildings.reduce((n, p) => n + p.freeCount, 0),
    [visibleBuildings],
  );
  const building = buildings.find((p) => p.id === propId) || buildings[0];

  const pickDistrict = (d: string) => {
    setDistrict(d);
    if (isOverview) return; // giữ chế độ "Tổng hợp" khi đổi quận
    const first = buildings.find((p) => d === "all" || p.district === d);
    if (first) setPropId(first.id);
  };

  const listRooms = useMemo(() => {
    if (!building) return [] as Room[];
    return building.rooms
      .filter((r) => (showRented || shownInList(r)) && bandTest(r.price))
      .sort((a, b) => b.floor - a.floor || a.no - b.no);
  }, [building, bandTest]);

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

  const openRoom = (r: Room) => {
    setRoom(r);
    requestAnimationFrame(() => setSheetShow(true));
  };
  const closeSheet = () => { setSheetShow(false); window.setTimeout(() => setRoom(null), 300); };
  // Đóng thẻ phòng trước: thẻ nằm trên lớp hộp thoại của app (như Lock tạm / Tạo cọc).
  const openHold = (r: Room, mode: ExitHoldAction["mode"]) => {
    if (!r.exitHold || !canManageHold(r)) return;
    closeSheet();
    setHoldAction({ mode, roomId: r.id, roomLabel: `${r.buildingName} · Phòng ${r.code}`, hold: r.exitHold });
  };

  // Câu dài (gửi theo lô kèm lời nhắc Khuyến mãi) cần thêm thời gian đọc: 2,2 giây cho 40 ký tự đầu, mỗi ký tự sau
  // thêm 50 ms, tối đa 6 giây.
  const showToast = (msg: string) => {
    setToast({ msg, show: true });
    window.clearTimeout(toastTimer.current);
    const ms = Math.min(6000, 2200 + Math.max(0, msg.length - 40) * 50);
    toastTimer.current = window.setTimeout(() => setToast((x) => ({ ...x, show: false })), ms);
  };

  if (buildings.length === 0) {
    return (
      <div id="stage" className="embed"><div className="app"><div className="empty" style={{ marginTop: 40 }}>
        <div className="e-ic">🏠</div><p>Hiện chưa có phòng trống.</p>
      </div></div></div>
    );
  }

  return (
    <div id="stage" className="embed">
      <div className="app">
        <div className="hdr">
          <div className="seg">
            <button className={view === "list" ? "on" : ""} onClick={() => setView("list")}>
              <Icon.Photo />Danh sách
            </button>
            <button className={view === "map" ? "on" : ""} onClick={() => setView("map")}>
              <Icon.Grid />Sơ đồ
            </button>
          </div>

          <div className="sel-lbl">Quận</div>
          <div className="districts" ref={districtsRef}>
            {districts.map((d) => (
              <button key={d} className={"dist-chip" + (activeDistrict === d ? " on" : "")} onClick={() => pickDistrict(d)}>
                {d === "all" ? "Tất cả" : d}
              </button>
            ))}
          </div>

          <div className="sel-lbl">Tòa nhà · Tổng trước khi lọc giá</div>
          <div className="props" ref={propsRef}>
            <button className={"prop-chip" + (isOverview ? " on" : "")} onClick={() => setPropId(OVERVIEW)}>
              <span className="pc-name">Tổng hợp</span>
              <span className="pc-meta">{visibleBuildings.length} tòa · {totalFree} đang chào</span>
            </button>
            {visibleBuildings.map((p) => (
              <button key={p.id} className={"prop-chip" + (p.id === propId ? " on" : "")} onClick={() => setPropId(p.id)}>
                <span className="pc-name">{p.name}</span>
                <span className="pc-meta">{p.area} · {p.freeCount} đang chào</span>
              </button>
            ))}
          </div>

          <div className="sel-lbl">Khoảng giá</div>
          <FilterBar band={band} setBand={setBand} />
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

        <DetailSheet room={currentRoom} show={sheetShow} onClose={closeSheet} onToast={showToast} onGo={openRoom} buildings={buildings} onQuickDeposit={currentRoom && canQuickDeposit(currentRoom) ? (r) => { closeSheet(); openDeposit(r); } : undefined}
          onLock={currentRoom && canLock(currentRoom) ? (r) => { if (canLock(r)) { closeSheet(); setLockAction({ room: r, mode: "lock" }); } } : undefined}
          onReleaseLock={currentRoom && canReleaseLock(currentRoom) ? (r) => { if (canReleaseLock(r)) { closeSheet(); setLockAction({ room: r, mode: "release" }); } } : undefined}
          canReleaseLock={canReleaseLock}
          onReopenHold={currentRoom && canManageHold(currentRoom) ? (r) => openHold(r, "reopen") : undefined}
          onExtendHold={currentRoom && canManageHold(currentRoom) ? (r) => openHold(r, "extend") : undefined} />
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
  );
}
