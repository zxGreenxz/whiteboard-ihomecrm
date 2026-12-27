import { buildRoomListTable, exportFileName, type RoomListTable } from "./roomListTable";
import type { Building } from "./sampleData";
import { drawRoomList, roomListFont as font } from "../../../worker/lib/room-list-layout.js";

/** Dùng cùng hàm tính kích thước, xuống dòng và vẽ với ảnh gửi Zalo. Bảng lớn hơn `maxPixels` thì vẽ nhỏ lại, vẫn đủ hàng. */
export function drawRoomListImage(table: RoomListTable, maxPixels = Infinity): HTMLCanvasElement {
  return drawRoomList(table, (width, height) => {
    const canvas = document.createElement("canvas");
    const k = Math.min(1, Math.sqrt(maxPixels / (width * height)));
    canvas.width = Math.floor(width * k);
    canvas.height = Math.floor(height * k);
    if (k < 1) canvas.getContext("2d")?.scale(k, k);
    return canvas;
  });
}

/** Nạp sẵn font trước khi đo chữ — đo bằng font fallback sẽ lệch bề rộng ô. */
async function ensureFonts(): Promise<void> {
  const fonts = (document as unknown as { fonts?: FontFaceSet }).fonts;
  if (!fonts?.load) return;
  try {
    // Tải cả tập ký tự tiếng Việt và Latin cho từng độ đậm trước khi đo.
    await Promise.all([500, 600, 700, 800, 900].map(weight =>
      fonts.load(font(weight, 16), "Điện nước, phòng trống 0123456789"),
    ));
  } catch {
    /* font bị chặn → rơi về system-ui, bảng vẫn đúng */
  }
}

function toBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Không tạo được ảnh PNG."))), "image/png"),
  );
}

/** iPhone vẽ ra ảnh trắng khi khung vẽ quá 4096 × 4096 điểm. */
export const PHONE_MAX_PIXELS = 4096 * 4096;

/** Vẽ ảnh danh sách phòng trống; null khi không còn phòng nào để vẽ. */
export async function createRoomListPicture(
  buildings: Building[], { now = new Date(), maxPixels }: { now?: Date; maxPixels?: number } = {},
): Promise<{ file: File; rooms: number } | null> {
  const table = buildRoomListTable(buildings);
  if (!table.totalRooms) return null;
  await ensureFonts();
  const blob = await toBlob(drawRoomListImage(table, maxPixels));
  return { file: new File([blob], exportFileName(now), { type: "image/png" }), rooms: table.totalRooms };
}

/**
 * Dựng và tải ảnh danh sách phòng trống. Trả về số phòng đã đưa vào ảnh để
 * chỗ gọi báo toast cho đúng (0 phòng thì không tải file rỗng).
 */
export async function downloadRoomListImage(buildings: Building[], now = new Date()): Promise<number> {
  const picture = await createRoomListPicture(buildings, { now });
  if (!picture) return 0;
  const url = URL.createObjectURL(picture.file);
  const a = document.createElement("a");
  a.href = url;
  a.download = picture.file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Chờ hết nhịp hiện tại rồi mới thu hồi URL (Safari huỷ tải nếu revoke ngay).
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);

  return picture.rooms;
}
