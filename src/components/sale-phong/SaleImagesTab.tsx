import { friendlyError } from "@/lib/friendlyError";
import { QueryRegion } from "@/components/errors/QueryRegion";
import { requireAccountWriteReceipt } from "@/lib/accountSettingsWriteReceipt";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { X, Building2, DoorOpen, Images } from "lucide-react";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { supabase } from "@/integrations/supabase/client";
import { useBuildings, useUpdateBuilding } from "@/hooks/useBuildings";
import { sortBuildingsByName } from "@/lib/roomSort";
import { useRoomsWithImages } from "@/hooks/useRooms";
import SaleImageManager from "./SaleImageManager";
import RoomSaleAlbums from "./RoomSaleAlbums";
import { confirmSaleInfoSwitch, useSaleInfoDraftGuard, type SaleInfoDraftState } from "./useSaleInfoDraftGuard";

/** jsonb images/amenities (string[] | null | gì khác) → string[]. */
const toStrArr = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/** Tag-input nội thất/tiện ích (Input + Thêm + badges) — đồng bộ EditRoomDialog. */
function AmenityEditor({ value, onChange }: { value: string[]; onChange: (next: string[]) => void }) {
  const [input, setInput] = useState("");
  const add = () => {
    const t = input.trim();
    if (t && !value.includes(t)) onChange([...value, t]);
    setInput("");
  };
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <Input
          placeholder="Nhập nội thất (VD: Máy lạnh, Tủ lạnh, Giường, Máy giặt...)"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
        />
        <Button type="button" variant="outline" onClick={add}>Thêm</Button>
      </div>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {value.map((item) => (
            <Badge key={item} variant="secondary" className="gap-1">
              {item}
              <button type="button" aria-label={`Xoá ${item}`} onClick={() => onChange(value.filter((a) => a !== item))}>
                <X className="h-3 w-3" />
              </button>
            </Badge>
          ))}
        </div>
      )}
      {value.length === 0 && (
        <p className="text-xs text-muted-foreground">Chưa có nội thất nào. Danh sách này hiển thị ở mục "Nội thất" trong chi tiết phòng trên trang công khai.</p>
      )}
    </div>
  );
}

/** Thông tin Sale của TỪNG PHÒNG: nội thất + ảnh phòng (kèm đồng bộ ảnh sang phòng tương tự).
 *  Toà nhà dùng chung với mục "Thông tin toà nhà" (nhận qua prop, không có dropdown riêng). */
function RoomInfoSection({ buildingId, onDraftStateChange }: { buildingId: string; onDraftStateChange: (state: SaleInfoDraftState) => void }) {
  const qc = useQueryClient();
  const { data: buildings } = useBuildings();
  const roomQuery = useRoomsWithImages(buildingId || undefined, { enabled: !!buildingId });
  const rooms = roomQuery.data;
  const [roomId, setRoomId] = useState("");

  const room = useMemo(() => (rooms ?? []).find((r) => r.id === roomId), [rooms, roomId]);
  const roomsById = useMemo(() => new Map((rooms ?? []).map((r) => [r.id, r])), [rooms]);
  const buildingName = useMemo(() => (buildings ?? []).find((b) => b.id === buildingId)?.name ?? "", [buildings, buildingId]);

  const [amenities, setAmenities] = useState<string[]>([]);
  const [images, setImages] = useState<string[]>([]);
  // Các phòng "cùng mẫu" cần đồng bộ CÙNG bộ ảnh với phòng chính.
  const [similarIds, setSimilarIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [roomSaveError, setRoomSaveError] = useState("");
  const errorRoomId = useRef("");

  const guard = useSaleInfoDraftGuard(roomId,
    JSON.stringify({ amenities: toStrArr(room?.amenities), images: toStrArr(room?.images), similarIds: [] }),
    JSON.stringify({ amenities, images, similarIds }), saving || uploading, () => {
    errorRoomId.current = "";
    setRoomSaveError("");
    setAmenities(toStrArr(room?.amenities));
    setImages(toStrArr(room?.images));
    setSimilarIds([]);
  });
  useEffect(() => { onDraftStateChange({ dirty: guard.dirty, busy: saving || uploading }); }, [guard.dirty, saving, uploading, onDraftStateChange]);
  // Đổi toà → reset phòng đang chọn.
  useEffect(() => { setRoomId(""); }, [buildingId]);

  const roomOpts = (rooms ?? []).map((r) => ({
    value: r.id,
    label: `${r.name}${r.code ? ` · ${r.code}` : ""} — Tầng ${r.floor}`,
    keywords: `${r.name} ${r.code ?? ""}`,
  }));
  // Phòng có thể thêm để đồng bộ: cùng toà, khác phòng chính, chưa được chọn.
  const similarOpts = (rooms ?? [])
    .filter((r) => r.id !== roomId && !similarIds.includes(r.id))
    .map((r) => {
      const has = toStrArr(r.images).length > 0;
      return {
        value: r.id,
        label: `${r.name}${r.code ? ` · ${r.code}` : ""} — Tầng ${r.floor}${has ? " · có ảnh" : ""}`,
        keywords: `${r.name} ${r.code ?? ""}`,
      };
    });
  const similarRooms = similarIds
    .map((id) => roomsById.get(id))
    .filter((r): r is NonNullable<typeof r> => !!r);

  /**
   * Thêm 1 phòng tương tự để đồng bộ ảnh. Quy tắc: cả nhóm (phòng chính + tương tự)
   * chỉ được 1 phòng có sẵn ảnh làm nguồn — nếu editor đã có ảnh mà thêm phòng cũng
   * có ảnh riêng → báo lỗi. Nếu editor đang rỗng mà phòng thêm có ảnh → lấy làm nguồn.
   */
  const addSimilar = (rid: string) => {
    const r = roomsById.get(rid);
    if (!r) return;
    const rHasImages = toStrArr(r.images).length > 0;
    if (rHasImages && images.length > 0) {
      toast.error(`Phòng ${r.name} đã có ảnh riêng — mỗi nhóm đồng bộ chỉ được 1 phòng có sẵn ảnh. Hãy xoá ảnh của phòng đó trước, hoặc bỏ ảnh đang chọn.`);
      return;
    }
    setSimilarIds((prev) => [...prev, rid]);
    if (rHasImages && images.length === 0) setImages(toStrArr(r.images));
  };
  const removeSimilar = (rid: string) => setSimilarIds((prev) => prev.filter((x) => x !== rid));

  const save = async () => {
    if (!room || saving || uploading || guard.stale) return;
    setSaving(true);
    setRoomSaveError("");
    const savedIds: string[] = [];
    try {
      const mainPatch = { amenities: amenities.length > 0 ? amenities : null, images: images };
      const write = supabase.from("rooms").update(mainPatch);
      if (room.updated_at) write.eq("updated_at", room.updated_at);
      const { data: main, error: e1 } = await write.eq("id", room.id).select("id,images,amenities").single();
      if (e1) throw e1;
      requireAccountWriteReceipt(main, { id: room.id, ...mainPatch });
      savedIds.push(room.id);
      if (similarIds.length > 0) {
        const { data: peers, error: e2 } = await supabase.from("rooms")
          .update({ images: images }).in("id", similarIds).select("id,images");
        if (e2) throw e2;
        if (!Array.isArray(peers)) throw new TypeError("Malformed room image receipts");
        for (const row of peers) {
          if (!similarIds.includes(row.id)) throw new TypeError("Unexpected room image receipt");
          requireAccountWriteReceipt(row, { id: row.id, images: images });
          if (!savedIds.includes(row.id)) savedIds.push(row.id);
        }
        if (peers.length !== similarIds.length || savedIds.length !== similarIds.length + 1)
          throw new TypeError("Incomplete room image receipts");
      }
      errorRoomId.current = "";
      guard.markSaved();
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
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><DoorOpen className="h-4 w-4" />Thông tin phòng</CardTitle>
        <CardDescription>Nội thất và ảnh của từng phòng, hiển thị trong chi tiết phòng trên trang công khai.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-1.5 sm:max-w-sm">
          <Label>
            Phòng
            {buildingName && <span className="text-xs font-normal text-muted-foreground"> · Toà {buildingName}</span>}
          </Label>
          <QueryRegion label="danh sách phòng" queries={buildingId ? [roomQuery] : []} rows={1}>
            <SearchableSelect value={roomId} onValueChange={id => { if (id === roomId || (!saving && !uploading && confirmSaleInfoSwitch(guard.dirty))) setRoomId(id); }} options={roomOpts}
              placeholder={buildingId ? "Chọn phòng" : "Chọn toà nhà trước"} emptyText="Không có phòng"
              disabled={!buildingId || saving || uploading} />
          </QueryRegion>
        </div>

        {room ? (
          <fieldset key={room.id} disabled={saving || uploading} className="contents">
            <div className="space-y-2 pt-4 border-t">
              <Label>Nội thất</Label>
              <AmenityEditor value={amenities} onChange={setAmenities} />
            </div>

            <div className="space-y-3 pt-4 border-t">
              <Label>Ảnh phòng</Label>
              <RoomSaleAlbums options={[{value: room.id, label: buildingName + ' · Phòng ' + room.name}]}
                disabled={saving || uploading || guard.dirty} />
              <p className="py-1 text-xs text-muted-foreground">Đang sửa bộ mặc định. Đồng bộ chỉ áp dụng cho bộ này. Lưu bản nháp trước khi chuyển bộ.</p>
              <SaleImageManager allowRoomVideo value={images} onChange={setImages} disabled={saving} onUploadingChange={setUploading} />

              {/* Đồng bộ ảnh sang các phòng cùng mẫu */}
              <div className="space-y-2 rounded-lg border border-dashed p-3">
                <Label className="flex items-center gap-1.5 text-sm">
                  <Images className="h-4 w-4" />Đồng bộ ảnh sang phòng tương tự
                </Label>
                <p className="text-xs text-muted-foreground">
                  Chọn các phòng cùng mẫu để dùng chung bộ ảnh trên. Khi lưu, ảnh sẽ ghi cho tất cả phòng đã chọn
                  (nội thất giữ riêng từng phòng). Mỗi nhóm chỉ 1 phòng được có sẵn ảnh làm nguồn — thêm phòng thứ 2
                  đã có ảnh sẽ báo lỗi.
                </p>
                <SearchableSelect
                  value=""
                  onValueChange={(v) => { if (v) addSimilar(v); }}
                  options={similarOpts}
                  placeholder="Thêm phòng tương tự…"
                  emptyText="Không còn phòng khác trong toà"
                />
                {similarRooms.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {similarRooms.map((r) => (
                      <Badge key={r.id} variant="secondary" className="gap-1">
                        {r.name}{r.code ? ` · ${r.code}` : ""}
                        <button type="button" aria-label={`Bỏ ${r.name}`} onClick={() => removeSimilar(r.id)}>
                          <X className="h-3 w-3" />
                        </button>
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {guard.stale && <div role="alert" className="space-y-2 text-sm text-amber-700"><p>Thông tin phòng đã đổi trên máy chủ. Bản nháp vẫn được giữ; đọc bản mới trước khi lưu.</p><Button variant="outline" onClick={guard.reload}>Đọc bản mới, bỏ nháp phòng</Button></div>}
            {uploading && <p role="status" className="text-sm text-muted-foreground">Đang tải ảnh; chờ xong trước khi lưu hoặc chuyển phòng/toà.</p>}
            {roomSaveError && <p role="alert" className="text-sm text-destructive">{roomSaveError}</p>}
            <div className="flex justify-end">
              <Button disabled={saving || uploading || guard.stale} onClick={save}>
                {saving
                  ? "Đang lưu..."
                  : similarIds.length > 0
                    ? `Lưu & đồng bộ (${similarIds.length + 1} phòng)`
                    : "Lưu thông tin phòng"}
              </Button>
            </div>
          </fieldset>
        ) : (
          <p className="text-sm text-muted-foreground">
            {buildingId
              ? "Chọn phòng để chỉnh sửa nội thất, ảnh."
              : 'Chọn toà nhà ở mục "Thông tin toà nhà" phía trên trước.'}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/** Thông tin Sale của TOÀ NHÀ: liên hệ quản lý + ảnh bìa toà. Toà nhà do component cha giữ (dùng chung với mục Phòng). */
function BuildingInfoSection({ buildingId, onBuildingChange, otherBusy, onDraftStateChange }: {
  buildingId: string; onBuildingChange: (id: string) => void; otherBusy: boolean; onDraftStateChange: (state: SaleInfoDraftState) => void;
}) {
  const qc = useQueryClient();
  const buildingQuery = useBuildings();
  const buildings = buildingQuery.data;
  const updateBuilding = useUpdateBuilding();

  const building = useMemo(() => (buildings ?? []).find((b) => b.id === buildingId), [buildings, buildingId]);
  const [contactName, setContactName] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const guard = useSaleInfoDraftGuard(buildingId,
    JSON.stringify({ contactName: building?.public_contact_name ?? "", contactPhone: building?.public_contact_phone ?? "", images: toStrArr(building?.images) }),
    JSON.stringify({ contactName, contactPhone, images }), uploading || updateBuilding.isPending, () => {
    setContactName((building as any)?.public_contact_name ?? "");
    setContactPhone((building as any)?.public_contact_phone ?? "");
    setImages(toStrArr(building?.images));
  });
  useEffect(() => { onDraftStateChange({ dirty: guard.dirty, busy: uploading || updateBuilding.isPending }); }, [guard.dirty, uploading, updateBuilding.isPending, onDraftStateChange]);

  const buildingOpts = sortBuildingsByName(buildings ?? []).map((b) => ({ value: b.id, label: `${b.name}${b.code && b.code !== b.name ? ` (${b.code})` : ""}` }));

  const save = () => {
    if (!building || uploading || updateBuilding.isPending || guard.stale) return;
    updateBuilding.mutate(
      {
        id: building.id,
        updates: {
          public_contact_name: contactName.trim() || null,
          public_contact_phone: contactPhone.trim() || null,
          images,
        },
      },
      { onSuccess: () => { guard.markSaved(); void qc.invalidateQueries({ queryKey: ["my-available-rooms"] }); } },
    );
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Building2 className="h-4 w-4" />Thông tin toà nhà</CardTitle>
        <CardDescription>SĐT liên hệ quản lý và ảnh bìa của toà, hiển thị ở đầu mỗi toà trên trang công khai.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-1.5 sm:max-w-sm">
          <Label>Toà nhà</Label>
          <QueryRegion label="danh sách toà nhà" queries={[buildingQuery]} rows={1}>
            <SearchableSelect value={buildingId} onValueChange={onBuildingChange} options={buildingOpts}
              placeholder="Chọn toà nhà" emptyText="Không có toà nhà" disabled={uploading || updateBuilding.isPending || otherBusy} />
          </QueryRegion>
        </div>

        {building ? (
          <fieldset key={building.id} disabled={uploading || updateBuilding.isPending} className="contents">
            <div className="space-y-3 pt-4 border-t">
              <Label>Liên hệ quản lý toà</Label>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground font-normal">Người liên hệ</Label>
                  <Input placeholder="VD: A. Tâm (QL toà)" value={contactName}
                    onChange={(e) => setContactName(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground font-normal">Số điện thoại</Label>
                  <Input type="tel" inputMode="tel" placeholder="VD: 0901234567" value={contactPhone}
                    onChange={(e) => setContactPhone(e.target.value)} />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Ưu tiên hiển thị cho phòng thuộc toà này (gọi/Zalo). Để trống sẽ dùng hotline chung ở "Cài đặt hiển thị".
              </p>
            </div>

            <div className="space-y-2 pt-4 border-t">
              <Label>Ảnh toà nhà</Label>
              <SaleImageManager value={images} onChange={setImages} disabled={updateBuilding.isPending} onUploadingChange={setUploading} />
            </div>

            <div className="flex justify-end">
              <Button disabled={updateBuilding.isPending || uploading || guard.stale} onClick={save}>
                {updateBuilding.isPending ? "Đang lưu..." : "Lưu thông tin toà nhà"}
              </Button>
            </div>
            {guard.stale && <div role="alert" className="space-y-2 text-sm text-amber-700"><p>Thông tin toà đã đổi trên máy chủ. Bản nháp vẫn được giữ.</p><Button variant="outline" onClick={guard.reload}>Đọc bản mới, bỏ nháp toà</Button></div>}
            {uploading && <p role="status" className="text-sm text-muted-foreground">Đang tải ảnh; chờ xong trước khi lưu hoặc chuyển toà.</p>}
          </fieldset>
        ) : (
          <p className="text-sm text-muted-foreground">Chọn toà nhà để chỉnh sửa liên hệ, ảnh.</p>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Tab "Thông tin Sale": gom thông tin hiển thị trang công khai "Phòng trống"
 * theo 2 cấp — Toà nhà (liên hệ quản lý + ảnh bìa) và Phòng (nội thất + ảnh).
 * Bố cục responsive (shadcn Card + grid) dùng tốt trên cả desktop lẫn mobile.
 */
export default function SaleImagesTab({ onBusyChange, onDirtyChange }: { onBusyChange?: (busy: boolean) => void; onDirtyChange?: (dirty: boolean) => void } = {}) {
  // Toà nhà chọn 1 lần, dùng chung cho cả mục "Thông tin toà nhà" lẫn "Thông tin phòng".
  const [buildingId, setBuildingId] = useState("");
  const [roomState, setRoomState] = useState<SaleInfoDraftState>({ dirty: false, busy: false });
  const [buildingState, setBuildingState] = useState<SaleInfoDraftState>({ dirty: false, busy: false });
  useEffect(() => { onBusyChange?.(roomState.busy || buildingState.busy); return () => onBusyChange?.(false); }, [roomState.busy, buildingState.busy, onBusyChange]);
  // Trang cha hỏi trước khi đổi tab làm mất bản nháp thông tin sale (đổi phòng/toà đã hỏi ở đây).
  useEffect(() => { onDirtyChange?.(roomState.dirty || buildingState.dirty); }, [roomState.dirty, buildingState.dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const changeBuilding = (id: string) => {
    if (roomState.busy || buildingState.busy) return;
    if (id === buildingId || confirmSaleInfoSwitch(roomState.dirty || buildingState.dirty)) setBuildingId(id);
  };
  return (
    <div className="space-y-4">
      <BuildingInfoSection buildingId={buildingId} onBuildingChange={changeBuilding} otherBusy={roomState.busy} onDraftStateChange={setBuildingState} />
      <RoomInfoSection buildingId={buildingId} onDraftStateChange={setRoomState} />
    </div>
  );
}
