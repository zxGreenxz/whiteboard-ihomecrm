import { hasPrecontractDeposit } from './depositHold';
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isRoomVideo } from '@/lib/roomMedia';
import { testMediaSource } from '@/lib/storage/testMedia';
import { r2ThumbUrl } from '@/lib/storage/r2Config';
import { Icon, amenIcon } from "./icons";
import {
  STATUS_META, fmtPrice, GENERAL_POLICY,
  type Room, type Building, type FloorPlan as FloorPlanData, type RoomStatus,
} from "./sampleData";
import { useRoomImpression } from "./useTracking";
import { saleLockRemaining } from "@/lib/roomSaleLockRpc";
import { exitHoldLines, isExitHeld } from "./exitHold";
import { roomLabel } from "./roomLabel";

const SM = STATUS_META;
const stColor = (s: RoomStatus | string) => `var(--st-${s})`;

/** Dòng giữ phòng cho khách sang nhượng trên thẻ / hàng phòng (chỉ dữ liệu trong app có exitHold). */
function ExitHoldLine({ r }: { r: Room }) {
  if (!r.exitHold) return null;
  const lines = exitHoldLines(r.exitHold);
  // Còn hạn: khách cũ + người ghi/hạn giữ (trường hợp đầy đủ xem trong thẻ chi tiết). Hết hạn: dòng "Hết hạn giữ…".
  const text = r.exitHold.active ? [lines[0], lines[2]].filter(Boolean).join(" · ") : lines[0] ?? "";
  return (
    <div className={"ovr-hold" + (r.exitHold.active ? "" : " expired")}>
      <Icon.Calendar /><span>{text}</span>
    </div>
  );
}

/* ===== Filter bar ===== */
/** Dải giá (đơn vị: triệu/tháng — Room.price). Biên: đúng 4tr và 5tr thuộc dải giữa. */
export const PRICE_BANDS: { id: string; label: string; test: (p: number) => boolean }[] = [
  { id: "all", label: "Mọi giá", test: () => true },
  { id: "lt4", label: "< 4tr",   test: (p: number) => p < 4 },
  { id: "4-5", label: "4–5tr",   test: (p: number) => p >= 4 && p <= 5 },
  { id: "gt5", label: "> 5tr",   test: (p: number) => p > 5 },
];

/** Nhãn dải giá theo id; id lạ (bộ lọc đã lưu từ bản cũ) → «Mọi giá». */
export const priceBandLabel = (id: string) => (PRICE_BANDS.find((b) => b.id === id) ?? PRICE_BANDS[0]).label;

/**
 * Ô chọn Khoảng giá gọn một chip (đầu trang điện thoại chỉ còn ~150 px): <select> thật phủ trong
 * suốt lên mặt chip ⇒ điện thoại mở bảng chọn gốc của máy, vùng chạm ≥ 44 px, đọc được bằng trình đọc màn hình.
 */
export function PriceBandSelect({ band, setBand }: { band: string; setBand: (v: string) => void }) {
  const current = PRICE_BANDS.find((b) => b.id === band) ?? PRICE_BANDS[0];
  return (
    <label className={"band-pick" + (current.id !== "all" ? " on" : "")}>
      <span className="band-face" aria-hidden="true"><Icon.Money />{current.label}<Icon.Chevron className="band-chev" /></span>
      <select aria-label="Khoảng giá" value={current.id} onChange={(e) => setBand(e.target.value)}>
        {PRICE_BANDS.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
      </select>
    </label>
  );
}

/* ===== List view ===== */
/** Bề ngang ảnh nhỏ cho ô ảnh thẻ phòng / ảnh toà (cột ~400px, màn mật độ 2x). Chỉ dùng khi bật VITE_R2_IMAGE_RESIZE. */
const CARD_THUMB_PX = 800;

export function RoomCard({ r, onOpen }: { r: Room; onOpen: (r: Room) => void }) {
  const cover = r.images?.find(url => !isRoomVideo(url));
  const impRef = useRoomImpression<HTMLDivElement>(r);
  return (
    <div className="room-card" ref={impRef} onClick={() => onOpen(r)}>
      <div className="rc-photo">
        {cover ? <img className="rc-img" src={testMediaSource(r2ThumbUrl(cover, CARD_THUMB_PX))} alt={r.type} loading="lazy" decoding="async" /> : <div className="rc-img" aria-label="Chưa có ảnh phòng" />}
        <span className="rc-badge">
          <i className="bd" style={{ background: stColor(r.status) }} />{r.saleFact?.label || SM[r.status].label}
        </span>
        <span className="rc-code">{r.code}</span>
        <span className="rc-imgcount"><Icon.Photo />{r.imgCount}</span>
      </div>
      <div className="rc-body">
        <div className="rc-top">
          <span className="rc-price">{fmtPrice(r.price)}<small> tr/th</small></span>
          <span className="rc-loc"><Icon.Pin />Tầng {r.floor}{r.type ? ` · ${r.type}` : ""}{r.area > 0 ? ` · ${r.area}m²` : ""}</span>
        </div>
        <div className="rc-amen">
          {r.amenities.slice(0, 4).map((a) => (<span className="amen" key={a}>{amenIcon(a)}{a}</span>))}
          {r.amenities.length > 4 && <span className="amen">+{r.amenities.length - 4}</span>}
        </div>
        {r.saleFact && r.saleFact.kind !== 'ready' && r.status !== 'pass' && r.status !== 'rented' && (
          <div className="rc-avail"><Icon.Calendar />{r.saleFact.label}</div>
        )}
        {r.status === 'locked' && r.saleLock && (
          <div className="ovr-lock"><Icon.Lock />Chốt tạm · {saleLockRemaining(r.saleLock.expiresAt)} · bởi {r.saleLock.lockedByMe ? 'bạn' : r.saleLock.lockedByName}</div>
        )}
        <ExitHoldLine r={r} />
      </div>
    </div>
  );
}

export function ListView({ rooms, onOpen }: { rooms: Room[]; onOpen: (r: Room) => void }) {
  if (!rooms.length) {
    return (
      <div className="empty">
        <div className="e-ic">🔍</div>
        <p>Không có phòng nào khớp bộ lọc.<br />Thử bỏ bớt điều kiện lọc nhé.</p>
      </div>
    );
  }
  return (
    <div className="list-wrap">
      {rooms.map((r) => <RoomCard key={r.id} r={r} onOpen={onOpen} />)}
    </div>
  );
}

/* ===== Overview (bảng nhanh tất cả tòa) ===== */
function priceTr(p: number): string {
  const whole = Math.floor(p);
  const dec = Math.round((p - whole) * 10);
  return dec ? `${whole}tr${dec}` : `${whole}tr`;
}

export function OverviewView({
  buildings, showRented, bandTest, onOpen, onQuickDeposit, canQuickDeposit,
}: {
  buildings: Building[];
  showRented: boolean;
  bandTest: (p: number) => boolean;
  onOpen: (r: Room) => void;
  /** Có quyền tạo cọc nhanh → click ô xanh (phòng trống) mở modal tạo cọc. */
  onQuickDeposit?: (r: Room) => void;
  canQuickDeposit?: (r: Room) => boolean;
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const toggle = (id: string) => setOpen((o) => ({ ...o, [id]: !o[id] }));

  const groups = buildings
    .map((b) => ({
      b,
      rooms: b.rooms
        .filter((r) => (r.status === "free" || r.status === "soon" || r.status === "pass" || r.status === "locked" || hasPrecontractDeposit(r) || isExitHeld(r) || (showRented && r.status === "rented")) && bandTest(r.price))
        .sort((a, z) => z.floor - a.floor || a.no - z.no),
    }))
    .filter((g) => g.rooms.length);
  const total = groups.reduce((n, g) => n + g.rooms.length, 0);

  const QUICK = 10;

  return (
    <div className="ov-wrap">
      {GENERAL_POLICY.items.length > 0 && <div className="ov-policy">
        <div className="ov-policy-lbl"><Icon.Info />Thông tin chung</div>
        {GENERAL_POLICY.items.map((t, i) => (<div className="ov-policy-item" key={i}><i />{t}</div>))}
      </div>}

      {!total ? (
        <div className="empty"><div className="e-ic">🔍</div><p>Không có phòng nào khớp bộ lọc.</p></div>
      ) : groups.map(({ b, rooms }) => {
        const isOpen = !!open[b.id];
        return (
          <div className="ov-bld" key={b.id}>
            {b.images && b.images.length > 0 && (
              <img
                src={testMediaSource(r2ThumbUrl(b.images[0], CARD_THUMB_PX))}
                alt={b.name}
                loading="lazy"
                style={{ width: "100%", height: 116, objectFit: "cover", display: "block" }}
              />
            )}
            <div className={"ov-bld-head" + (isOpen ? "" : " closed")} onClick={() => toggle(b.id)}>
              <div className="ovh-top">
                <span className="ovh-name">{b.name}</span>
                <span className="ovh-count">{rooms.filter((r) => r.status === "free" || r.status === "soon" || r.status === "pass").length} đang chào</span>
                <span className={"ovh-chev" + (isOpen ? " open" : "")}><Icon.Chevron /></span>
              </div>
              <div className="ovh-meta">
                <div className="ovh-line"><Icon.Pin />{b.address}</div>
                <div className="ovh-line ovh-contact">
                  <span className="ovh-ql">{b.manager ? `QL ${b.manager}` : 'Chưa có thông tin liên hệ'}</span>
                  {b.phone && <a
                    className="ovh-zalo"
                    href={"https://zalo.me/" + b.phone.replace(/\D/g, "")}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span className="ovh-zalo-face"><Icon.Chat />Zalo</span>
                  </a>}
                  {b.phone && <a className="ovh-call" href={"tel:" + b.phone.replace(/\s/g, "")} onClick={(e) => e.stopPropagation()}>
                    <Icon.Phone /><span className="ovh-phone">{b.phone}</span>
                  </a>}
                </div>
                {b.policy && <span className="ovh-policy"><Icon.Tag />{b.policy}</span>}
              </div>
              <div className="ov-quick">
                {rooms.slice(0, QUICK).map((r) => {
                  const depositable = !!onQuickDeposit && (r.status === "free" || r.status === "pass" || hasPrecontractDeposit(r)) && (canQuickDeposit?.(r) ?? r.status !== "pass");
                  return (
                    <span
                      className={"ovq" + (depositable ? " ovq-dep" : "")}
                      key={r.id}
                      style={{ color: stColor(r.status), background: `var(--st-${r.status}-bg)`, borderColor: `var(--st-${r.status}-line)` }}
                      onClick={depositable ? (e) => { e.stopPropagation(); onQuickDeposit!(r); } : undefined}
                      title={depositable ? "Tạo cọc giữ phòng" : undefined}
                    >
                      {roomLabel(r)}·{priceTr(r.price)}
                    </span>
                  );
                })}
                {rooms.length > QUICK && <span className="ovq more">+{rooms.length - QUICK}</span>}
              </div>
            </div>
            {isOpen && (
              <div className="ov-rows">
                {rooms.map((r) => (
                  <OvRow key={r.id} r={r} onOpen={onOpen} />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** 1 hàng phòng trong trang Tổng hợp — tách riêng để gắn impression observer. */
function OvRow({ r, onOpen }: { r: Room; onOpen: (r: Room) => void }) {
  const impRef = useRoomImpression<HTMLDivElement>(r);
  return (
                  <div className={"ov-row" + (r.status === "pass" || r.status === "locked" ? " " + r.status : "")} ref={impRef} onClick={() => onOpen(r)}>
                    <span className="ovr-bar" style={{ background: stColor(r.status) }} />
                    <div className="ovr-body">
                      <div className="ovr-l1">
                        <span className="ovr-code">{r.code}</span>
                        <span className="ovr-type">{[r.type, r.area > 0 && `${r.area}m²`].filter(Boolean).join(" · ")}</span>
                        <span className="ovr-price">{fmtPrice(r.price)}<small>tr</small></span>
                      </div>
                      <div className="ovr-l2">
                        <span className="ovr-amen">{r.amenities.join(", ")}</span>
                        <span className="ovr-status" style={{ color: stColor(r.status) }}>
                          <i style={{ background: stColor(r.status) }} />{r.saleFact?.label || SM[r.status].label}
                        </span>
                      </div>
                      {r.status === "locked" && r.saleLock && (
                        <div className="ovr-lock">
                          <Icon.Lock />Chốt tạm · {saleLockRemaining(r.saleLock.expiresAt)} · bởi {r.saleLock.lockedByMe ? "bạn" : r.saleLock.lockedByName}
                        </div>
                      )}
                      <ExitHoldLine r={r} />
                      {r.status === "pass" && (r.passContactManager || r.passContactPhone || r.passContactName || r.passSalePolicy || r.passAvailDate) && (
                        <div className="ovr-pass">
                          {r.passContactManager ? (
                            <span className="ovr-pass-contact">
                              <Icon.Phone />KHÁCH PASS PHÒNG — LIÊN HỆ QUẢN LÝ
                            </span>
                          ) : (r.passContactPhone || r.passContactName) && (
                            <span className="ovr-pass-contact">
                              <Icon.Phone />KHÁCH PASS PHÒNG — LIÊN HỆ: {r.passContactPhone || "—"}
                              {r.passContactName ? ` (${r.passContactName})` : ""}
                            </span>
                          )}
                          {r.passAvailDate && (
                            <span className="ovr-pass-avail"><Icon.Calendar />Dự kiến trống từ {r.passAvailDate}</span>
                          )}
                          {r.passSalePolicy && (
                            <span className="ovr-pass-policy"><Icon.Tag />{r.passSalePolicy}</span>
                          )}
                        </div>
                      )}
                    </div>
                    <span className="ov-chevron"><Icon.Chevron /></span>
                  </div>
  );
}

/* ===== Floor plan (sơ đồ toạ độ: vừa bề ngang khi còn đọc được, không thì cuộn ngang) ===== */
/** Cạnh ngắn nhất của ô phòng sau khi thu (px): ≥ 44 px vùng chạm và đủ chỗ cho số phòng + giá + diện tích. */
export const FLOOR_MIN_ROOM_PX = 64;

/**
 * Hệ số thu phóng một tầng. Trước 06/12/2026 luôn ép vừa bề ngang ⇒ toà nhiều phòng (1392QT) chữ còn
 * ~3,5 px. Nay: vừa bề ngang nếu ô phòng nhỏ nhất vẫn ≥ FLOOR_MIN_ROOM_PX, không thì giữ cỡ đó và để
 * khung cuộn ngang. Không phóng to tầng nhỏ quá cỡ thiết kế (tối đa 1), trừ khi ô gốc nhỏ hơn mức tối thiểu.
 */
export function floorScale(fp: { canvasW: number; rooms: { w: number; h: number }[] }, viewportW: number): number {
  const fit = viewportW > 0 && fp.canvasW > 0 ? Math.min(1, viewportW / fp.canvasW) : 1;
  const sides = fp.rooms.map((r) => Math.min(r.w, r.h)).filter((v) => v > 0);
  if (!sides.length) return fit;
  const readable = FLOOR_MIN_ROOM_PX / Math.min(...sides);
  return Math.min(Math.max(fit, readable), Math.max(1, readable));
}

/** Kéo chuột để cuộn ngang sơ đồ (máy tính); vừa kéo xong thì nhả chuột không tính là bấm phòng. */
function useDragPan(ref: React.RefObject<HTMLDivElement>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let down = false, moved = false, startX = 0, startLeft = 0;
    const onDown = (e: MouseEvent) => { if (e.button !== 0) return; down = true; moved = false; startX = e.clientX; startLeft = el.scrollLeft; };
    const onMove = (e: MouseEvent) => {
      if (!down) return;
      const dx = e.clientX - startX;
      if (!moved && Math.abs(dx) > 4) { moved = true; el.classList.add("dragging"); }
      if (moved) { el.scrollLeft = startLeft - dx; e.preventDefault(); }
    };
    const onUp = () => { if (!down) return; down = false; el.classList.remove("dragging"); if (moved) window.setTimeout(() => { moved = false; }, 0); };
    const onClick = (e: MouseEvent) => { if (!moved) return; moved = false; e.preventDefault(); e.stopPropagation(); };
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
  }, [ref]);
}

function FloorCanvas({
  fp, visible, onOpen,
}: {
  fp: FloorPlanData;
  visible: (r: Room) => boolean;
  onOpen: (r: Room) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useDragPan(wrapRef);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => setWidth(el.clientWidth);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Toạ độ nhân hệ số (không transform: scale) để chữ giữ cỡ đọc được; cỡ chữ bám --fp-s trong CSS.
  const s = floorScale(fp, width);
  const px = (v: number) => Math.round(v * s * 10) / 10;
  const overflow = width > 0 && fp.canvasW * s > width + 1;
  return (
    <>
      <div className={"fp-viewport" + (overflow ? " pan" : "")} ref={wrapRef}>
        <div className="fp-canvas" style={{ width: px(fp.canvasW), height: px(fp.canvasH), ["--fp-s" as string]: String(Math.round(s * 1000) / 1000) }}>
          <div className="fp-corridor" style={{ left: px(fp.corridor.x), top: px(fp.corridor.y), width: px(fp.corridor.w), height: px(fp.corridor.h) }} />
          {fp.fixtures.map((fx) => (
            <div key={fx.id} className="fp-fixture" style={{ left: px(fx.x), top: px(fx.y), width: px(fx.w), height: px(fx.h) }}>
              {fx.kind === "elevator" ? <Icon.Elevator /> : <Icon.Stairs />}
              <span className="fx-lbl">{fx.kind === "elevator" ? "Thang máy" : "Cầu thang"}</span>
            </div>
          ))}
          {fp.rooms.map((r) => {
            const vis = visible(r);
            const held = isExitHeld(r);
            const clickable = (r.status !== "rented" || held) && vis;
            return (
              <button
                key={r.id}
                type="button"
                disabled={!clickable}
                onClick={() => clickable && onOpen(r)}
                title={`${r.code} · ${r.saleFact?.label || SM[r.status].label}`}
                style={{ left: px(r.x), top: px(r.y), width: px(r.w), height: px(r.h) }}
                className={"fp-room " + r.status + (vis ? "" : " dim")}
              >
                <span className="fr-no">{roomLabel(r)}</span>
                {(r.status !== "rented" || held) && <span className="fr-pr">{fmtPrice(r.price)}tr</span>}
                <span className="fr-ar">{[r.area > 0 && `${r.area}m²`, r.type].filter(Boolean).join(" · ")}</span>
                {held && <span className="fr-ar">Chờ sang nhượng</span>}
                {r.saleFact?.kind === 'preparing' && <span className="fr-ar">Đang chuẩn bị</span>}
                {r.saleFact?.kind === 'confirm_notice' && <span className="fr-ar">Xác nhận ngày</span>}
              </button>
            );
          })}
        </div>
      </div>
      {overflow && <div className="fp-hint">Vuốt ngang để xem hết tầng</div>}
    </>
  );
}

export function FloorPlan({
  building, showRented, bandTest, onOpen,
}: {
  building: Building;
  showRented: boolean;
  bandTest: (p: number) => boolean;
  onOpen: (r: Room) => void;
}) {
  const visible = (r: Room) => (showRented || r.status !== "rented" || hasPrecontractDeposit(r) || isExitHeld(r)) && bandTest(r.price);
  return (
    <div className="map-wrap">
      <div className="bld-card">
        <div className="bld-head">
          <span className="bld-name">{building.name}</span>
          <span className="bld-addr">{building.area}</span>
          <span className="bld-stat">{building.freeCount} đang chào toàn tòa</span>
        </div>
        {building.floors.map((fp) => {
          const avail = fp.rooms.filter((r) => r.status === "free" || r.status === "soon" || r.status === "pass").length;
          return (
            <div className="fp-floor" key={fp.floor}>
              <div className="fp-head">
                <span className="fp-floor-lbl">Tầng {fp.floor}</span>
                <span className="fp-floor-meta">{avail} đang chào toàn tầng</span>
              </div>
              <FloorCanvas fp={fp} visible={visible} onOpen={onOpen} />
            </div>
          );
        })}
      </div>
      <div className="legend">
        {(Object.keys(SM) as RoomStatus[]).filter((k) => k !== "locked" || building.rooms.some((r) => r.status === "locked")).map((k) => (
          <div className="lg-item" key={k}>
            <i className="lg-sw" style={{ background: stColor(k), borderColor: stColor(k) }} />
            {SM[k].label}
          </div>
        ))}
        <div className="lg-item">
          <i className="lg-sw" style={{ background: "var(--surface)", borderColor: "var(--line)" }} />
          Thang máy / Cầu thang
        </div>
      </div>
    </div>
  );
}
