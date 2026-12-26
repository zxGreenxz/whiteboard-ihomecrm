import { roomPhotoCount } from '@/lib/roomMedia';
import { QueryRegion } from "@/components/errors/QueryRegion";
import { friendlyError } from "@/lib/friendlyError";
import { requireAccountWriteReceipt } from "@/lib/accountSettingsWriteReceipt";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ChevronDown, DoorOpen, Plus, Check, X, Images } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useBuildings, useUpdateBuilding } from "@/hooks/useBuildings";
import { sortBuildingsByName } from "@/lib/roomSort";
import { useRoomsWithImages } from "@/hooks/useRooms";
import SaleSheet from "./SaleSheet";
import MobileImageGrid from "./MobileImageGrid";
import RoomSaleAlbums from "../RoomSaleAlbums";
import { confirmSaleInfoSwitch, useSaleInfoDraftGuard } from "../useSaleInfoDraftGuard";

const toStrArr = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
const tagOf = (s: string) => (s || "").trim().slice(0, 2).toUpperCase() || "—";

type Scope = "building" | "room";

export default function MobileSaleInfo({ onBusyChange, onDirtyChange }: {
  onBusyChange?: (busy: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
} = {}) {
  const qc = useQueryClient();
  const buildingQuery = useBuildings();
  const buildings = buildingQuery.data;
  const updateBuilding = useUpdateBuilding();

  const [buildingId, setBuildingId] = useState("");
  const [scope, setScope] = useState<Scope>("building");
  const [buildingSheet, setBuildingSheet] = useState(false);
  const [roomSheet, setRoomSheet] = useState(false);
  const [similarSheet, setSimilarSheet] = useState(false);

  const roomQuery = useRoomsWithImages(buildingId || undefined, { enabled: !!buildingId });
  const rooms = roomQuery.data;
  const [roomId, setRoomId] = useState("");

  // Building form
  const building = useMemo(() => (buildings ?? []).find((b) => b.id === buildingId), [buildings, buildingId]);
  const [bName, setBName] = useState("");
  const [bPhone, setBPhone] = useState("");
  const [bImages, setBImages] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const buildingGuard = useSaleInfoDraftGuard(buildingId,
    JSON.stringify({ bName: building?.public_contact_name ?? "", bPhone: building?.public_contact_phone ?? "", bImages: toStrArr(building?.images) }),
    JSON.stringify({ bName, bPhone, bImages }), uploading || updateBuilding.isPending, () => {
    setBName((building as any)?.public_contact_name ?? "");
    setBPhone((building as any)?.public_contact_phone ?? "");
    setBImages(toStrArr(building?.images));
  });

  // Room form
  const room = useMemo(() => (rooms ?? []).find((r) => r.id === roomId), [rooms, roomId]);
  const roomsById = useMemo(() => new Map((rooms ?? []).map((r) => [r.id, r])), [rooms]);
  const [amenities, setAmenities] = useState<string[]>([]);
  const [rImages, setRImages] = useState<string[]>([]);
  const [similarIds, setSimilarIds] = useState<string[]>([]);
  const [amenDraft, setAmenDraft] = useState("");
  const [savingRoom, setSavingRoom] = useState(false);
  const [roomSaveError, setRoomSaveError] = useState("");
  const errorRoomId = useRef("");
  const roomGuard = useSaleInfoDraftGuard(roomId,
    JSON.stringify({ amenities: toStrArr(room?.amenities), rImages: toStrArr(room?.images), similarIds: [], amenDraft: "" }),
    JSON.stringify({ amenities, rImages, similarIds, amenDraft }), savingRoom || uploading, () => {
    errorRoomId.current = "";
    setRoomSaveError("");
    setAmenities(toStrArr(room?.amenities));
    setRImages(toStrArr(room?.images));
    setSimilarIds([]);
    setAmenDraft("");
  });
  const busy = uploading || savingRoom || updateBuilding.isPending;
  const dirty = roomGuard.dirty || buildingGuard.dirty;
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => { onBusyChange?.(busy); return () => onBusyChange?.(false); }, [busy, onBusyChange]);
  useEffect(() => { setRoomId(""); }, [buildingId]);

  const addAmen = () => {
    const t = amenDraft.trim();
    if (t && !amenities.includes(t)) setAmenities((a) => [...a, t]);
    setAmenDraft("");
  };

  const similarRooms = similarIds.map((id) => roomsById.get(id)).filter((r): r is NonNullable<typeof r> => !!r);
  const similarOpts = (rooms ?? []).filter((r) => r.id !== roomId && !similarIds.includes(r.id));
  const addSimilar = (rid: string) => {
    const r = roomsById.get(rid);
    if (!r) return;
    const rHasImages = toStrArr(r.images).length > 0;
    if (rHasImages && rImages.length > 0) {
      toast.error(`Phòng ${r.name} đã có ảnh riêng — mỗi nhóm đồng bộ chỉ 1 phòng làm nguồn. Xoá ảnh phòng đó hoặc bỏ ảnh đang chọn.`);
      return;
    }
    setSimilarIds((prev) => [...prev, rid]);
    if (rHasImages && rImages.length === 0) setRImages(toStrArr(r.images));
    setSimilarSheet(false);
  };

  const saveBuilding = () => {
    if (!building || busy || buildingGuard.stale) return;
    updateBuilding.mutate(
      { id: building.id, updates: { public_contact_name: bName.trim() || null, public_contact_phone: bPhone.trim() || null, images: bImages } as any },
      { onSuccess: () => { buildingGuard.markSaved(); void qc.invalidateQueries({ queryKey: ["my-available-rooms"] }); } },
    );
  };

  const saveRoom = async () => {
    if (!room || busy || roomGuard.stale) return;
    setSavingRoom(true);
    setRoomSaveError("");
    const savedIds: string[] = [];
    try {
      const mainPatch = { amenities: amenities.length > 0 ? amenities : null, images: rImages };
      const write = supabase.from("rooms").update(mainPatch);
      if (room.updated_at) write.eq("updated_at", room.updated_at);
      const { data: main, error: e1 } = await write.eq("id", room.id).select("id,images,amenities").single();
      if (e1) throw e1;
      requireAccountWriteReceipt(main, { id: room.id, ...mainPatch });
      savedIds.push(room.id);
      if (similarIds.length > 0) {
        const { data: peers, error: e2 } = await supabase.from("rooms")
          .update({ images: rImages }).in("id", similarIds).select("id,images");
        if (e2) throw e2;
        if (!Array.isArray(peers)) throw new TypeError("Malformed room image receipts");
        for (const row of peers) {
          if (!similarIds.includes(row.id)) throw new TypeError("Unexpected room image receipt");
          requireAccountWriteReceipt(row, { id: row.id, images: rImages });
          if (!savedIds.includes(row.id)) savedIds.push(row.id);
        }
        if (peers.length !== similarIds.length || savedIds.length !== similarIds.length + 1)
          throw new TypeError("Incomplete room image receipts");
      }
      errorRoomId.current = "";
      roomGuard.markSaved();
      toast.success(similarIds.length > 0
        ? "Đã lưu phòng " + room.name + " và xác nhận đồng bộ ảnh cho " + savedIds.length + " phòng."
        : "Đã lưu thông tin phòng " + room.name + ".");
      qc.invalidateQueries({ queryKey: ["rooms"] });
      qc.invalidateQueries({ queryKey: ["sale-room-inventory"] });
      qc.invalidateQueries({ queryKey: ["phong-trong"] });
      qc.invalidateQueries({ queryKey: ["buildings"] });
      qc.invalidateQueries({ queryKey: ["my-available-rooms"] });
    } catch (error) {
      const feedback = friendlyError(error, "Chưa xác nhận được kết quả lưu thông tin sale", { operation: "lưu thông tin sale" });
      const description = savedIds.length
        ? "Đã lưu phòng " + room.name + " (" + room.id + "). Chưa xác nhận đồng bộ đầy đủ ảnh; giữ nội dung và kiểm tra các phòng đã chọn. Mã phòng đã xác nhận: " + savedIds.join(", ") + ". " + feedback.description
        : "Chưa xác nhận được kết quả lưu phòng " + room.name + " (" + room.id + "). " + feedback.description;
      errorRoomId.current = room.id;
      setRoomSaveError(description);
      toast.error(savedIds.length ? "Thông tin sale mới lưu một phần" : feedback.title, { description });
    } finally {
      setSavingRoom(false);
    }
  };

  return (
    <div style={{ padding: "14px 16px 28px" }}>
      {/* building picker */}
      <QueryRegion label="danh sách toà nhà" queries={[buildingQuery]} rows={1}>
      <button className="sp-rowcard" disabled={busy} style={{ borderRadius: 16, padding: "11px 13px", marginBottom: 13 }} onClick={() => setBuildingSheet(true)}>
        <span className="sp-btag" style={{ width: 38, height: 38, borderRadius: 11 }}>{tagOf(building?.name ?? "?")}</span>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span className="gv">Toà nhà</span>
          <span className="gn">{building?.name ?? "Chọn toà nhà"}</span>
        </span>
        <ChevronDown className="chev" size={18} />
      </button>
      </QueryRegion>

      {/* scope segmented */}
      <div className="sp-pillseg" style={{ marginBottom: 15 }}>
        <button disabled={busy} className={scope === "building" ? "on" : ""} onClick={() => setScope("building")}>Thông tin toà</button>
        <button disabled={busy} className={scope === "room" ? "on" : ""} onClick={() => setScope("room")}>Thông tin phòng</button>
      </div>

      {!building ? (
        <div className="stub"><p>Chọn toà nhà để chỉnh sửa thông tin sale.</p></div>
      ) : scope === "building" ? (
        <fieldset key={building.id} disabled={busy} className="contents">
          <div className="sp-card">
            <div className="sp-card-t" style={{ marginBottom: 11 }}>Liên hệ quản lý toà</div>
            <label className="sp-label">Người liên hệ</label>
            <input className="sp-input" style={{ marginBottom: 11 }} placeholder="VD: A. Tâm (QL toà)" value={bName} onChange={(e) => setBName(e.target.value)} />
            <label className="sp-label">Số điện thoại</label>
            <input className="sp-input mono" type="tel" inputMode="tel" placeholder="VD: 0901234567" value={bPhone} onChange={(e) => setBPhone(e.target.value)} />
            <p className="sp-hint">Ưu tiên hiển thị cho phòng thuộc toà này. Để trống sẽ dùng hotline chung ở "Cài đặt hiển thị".</p>
          </div>
          <div className="sp-card">
            <div style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: 11 }}>
              <span className="sp-card-t">Ảnh bìa toà</span>
              <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink-3)" }}>· {bImages.length} ảnh</span>
            </div>
            <MobileImageGrid value={bImages} onChange={setBImages} disabled={savingRoom || updateBuilding.isPending} onUploadingChange={setUploading} />
          </div>
          {buildingGuard.stale && <div role="alert" className="sp-card"><p>Thông tin toà đã đổi trên máy chủ. Bản nháp vẫn được giữ.</p><button className="underline" onClick={buildingGuard.reload}>Đọc bản mới, bỏ nháp toà</button></div>}
          <button className="sp-save" onClick={saveBuilding} disabled={busy || buildingGuard.stale}>Lưu thông tin toà nhà</button>
        </fieldset>
      ) : (
        <>
          {/* room picker */}
          <QueryRegion label="danh sách phòng" queries={[roomQuery]} rows={1}>
          <button className="sp-rowcard" disabled={busy} style={{ borderRadius: 16, padding: "12px 13px" }} onClick={() => setRoomSheet(true)}>
            <span className="ic" style={{ background: "var(--acc-violet)", color: "#fff" }}><DoorOpen size={19} /></span>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span className="gv">Phòng</span>
              <span className="gn">{room ? `${room.name}${room.code && room.code !== room.name ? ` · ${room.code}` : ""}` : "Chọn phòng"}</span>
            </span>
            <ChevronDown className="chev" size={18} />
          </button>
          </QueryRegion>

          {!room ? (
            <div className="stub"><p>Chọn phòng để chỉnh sửa nội thất, ảnh.</p></div>
          ) : (
            <fieldset key={room.id} disabled={busy} className="contents">
              <div className="sp-card">
                <div className="sp-card-t" style={{ marginBottom: 11 }}>Nội thất</div>
                <div className="sp-addrow">
                  <input className="sp-input" placeholder="VD: Máy lạnh, Tủ lạnh, Giường…" value={amenDraft}
                    onChange={(e) => setAmenDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addAmen(); } }} />
                  <button className="sp-addbtn" onClick={addAmen}>Thêm</button>
                </div>
                {amenities.length === 0 ? (
                  <p className="sp-hint" style={{ margin: 0 }}>Chưa có nội thất. Danh sách này hiển thị ở mục "Nội thất" trong chi tiết phòng.</p>
                ) : (
                  <div className="sp-tags">
                    {amenities.map((a) => (
                      <span key={a} className="sp-tag">{a}<button onClick={() => setAmenities((v) => v.filter((x) => x !== a))}><X size={11} /></button></span>
                    ))}
                  </div>
                )}
              </div>

              <div className="sp-card">
                <div className="sp-card-t" style={{ marginBottom: 11 }}>Ảnh phòng</div>
              <RoomSaleAlbums options={[{value: room.id, label: building?.name + ' · Phòng ' + room.name}]}
                disabled={busy || roomGuard.dirty} />
              <p className="py-1 text-xs text-muted-foreground">Đang sửa bộ mặc định. Đồng bộ chỉ áp dụng cho bộ này. Lưu bản nháp trước khi chuyển bộ.</p>
                <MobileImageGrid allowRoomVideo value={rImages} onChange={setRImages} disabled={savingRoom || updateBuilding.isPending} onUploadingChange={setUploading} />
                <button className="sp-rowcard" style={{ margin: "12px 0 0", borderRadius: 12, borderStyle: "dashed", padding: "11px 13px" }} onClick={() => setSimilarSheet(true)}>
                  <span className="ic brand"><Images size={18} /></span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span className="gn" style={{ fontSize: 13.5 }}>Đồng bộ ảnh sang phòng tương tự</span>
                    <span className="gv" style={{ marginTop: 2 }}>{similarRooms.length > 0 ? `${similarRooms.length} phòng cùng mẫu` : "Dùng chung bộ ảnh trên"}</span>
                  </span>
                  <Plus className="chev" size={18} />
                </button>
                {similarRooms.length > 0 && (
                  <div className="sp-tags" style={{ marginTop: 10 }}>
                    {similarRooms.map((r) => (
                      <span key={r.id} className="sp-tag">{r.name}{r.code ? ` · ${r.code}` : ""}<button onClick={() => setSimilarIds((p) => p.filter((x) => x !== r.id))}><X size={11} /></button></span>
                    ))}
                  </div>
                )}
              </div>

              {roomGuard.stale && <div role="alert" className="sp-card"><p>Thông tin phòng đã đổi trên máy chủ. Bản nháp vẫn được giữ; đọc bản mới trước khi lưu.</p><button className="underline" onClick={roomGuard.reload}>Đọc bản mới, bỏ nháp phòng</button></div>}
              {roomSaveError && <p role="alert" className="text-sm text-destructive">{roomSaveError}</p>}
              <button className="sp-save" onClick={saveRoom} disabled={busy || roomGuard.stale}>
                {savingRoom ? "Đang lưu…" : similarIds.length > 0 ? `Lưu & đồng bộ (${similarIds.length + 1} phòng)` : "Lưu thông tin phòng"}
              </button>
            </fieldset>
          )}
        </>
      )}
      {uploading && <p role="status" className="sp-hint">Đang tải ảnh; chờ xong trước khi lưu hoặc chuyển phòng/toà.</p>}

      {/* building picker sheet */}
      <SaleSheet open={buildingSheet} onClose={() => setBuildingSheet(false)}>
        <h3>Chọn toà nhà</h3>
        {!buildings?.length && <p className="desc">Chưa có toà nhà để chọn.</p>}
        <div className="sp-picklist">
          {sortBuildingsByName(buildings ?? []).map((b) => (
            <button key={b.id} className={"sp-pickitem" + (b.id === buildingId ? " sel" : "")} style={{ padding: "11px 13px" }}
              disabled={busy} onClick={() => { if (b.id !== buildingId && !confirmSaleInfoSwitch(roomGuard.dirty || buildingGuard.dirty)) return; setBuildingId(b.id); setBuildingSheet(false); }}>
              <span className="tag">{tagOf(b.name)}</span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span className="nm">{b.name}</span>
                {b.code && b.code !== b.name && <span className="sub">{b.code}</span>}
              </span>
              {b.id === buildingId && <Check size={20} stroke="var(--brand)" />}
            </button>
          ))}
        </div>
      </SaleSheet>

      {/* room picker sheet */}
      <SaleSheet open={roomSheet} onClose={() => setRoomSheet(false)}>
        <h3>Chọn phòng</h3>
        {!rooms?.length && <p className="desc">Toà này chưa có phòng để chọn.</p>}
        <div className="sp-picklist" style={{ gap: 8 }}>
          {(rooms ?? []).map((r) => (
            <button key={r.id} className={"sp-pickitem" + (r.id === roomId ? " sel" : "")} style={{ padding: "11px 13px" }}
              disabled={busy} onClick={() => { if (r.id !== roomId && !confirmSaleInfoSwitch(roomGuard.dirty)) return; setRoomId(r.id); setRoomSheet(false); }}>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span className="nm" style={{ fontFamily: "var(--mono)", fontSize: 13.5 }}>{r.name}{r.code && r.code !== r.name ? ` · ${r.code}` : ""}</span>
                <span className="sub">Tầng {r.floor}{roomPhotoCount(toStrArr(r.images)) > 0 ? " · có ảnh" : ""}</span>
              </span>
              {r.id === roomId && <Check size={19} stroke="var(--brand)" />}
            </button>
          ))}
        </div>
      </SaleSheet>

      {/* similar room sheet */}
      <SaleSheet open={similarSheet} onClose={() => setSimilarSheet(false)}>
        <h3>Thêm phòng tương tự</h3>
        <p className="desc">Phòng cùng mẫu sẽ dùng chung bộ ảnh đang chọn khi lưu.</p>
        {similarOpts.length === 0 ? (
          <p className="desc" style={{ textAlign: "center", padding: "20px 0" }}>Không còn phòng khác trong toà.</p>
        ) : (
          <div className="sp-picklist" style={{ gap: 8 }}>
            {similarOpts.map((r) => (
              <button key={r.id} className="sp-pickitem" style={{ padding: "11px 13px" }} onClick={() => addSimilar(r.id)}>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span className="nm" style={{ fontFamily: "var(--mono)", fontSize: 13.5 }}>{r.name}{r.code && r.code !== r.name ? ` · ${r.code}` : ""}</span>
                  <span className="sub">Tầng {r.floor}{roomPhotoCount(toStrArr(r.images)) > 0 ? " · có ảnh" : ""}</span>
                </span>
                <span className="tag" style={{ width: 30, height: 30, borderRadius: 9, background: "var(--brand-50)" }}><Plus size={17} /></span>
              </button>
            ))}
          </div>
        )}
      </SaleSheet>
    </div>
  );
}
