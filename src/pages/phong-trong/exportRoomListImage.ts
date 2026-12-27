import { buildRoomListTable, exportFileName, type RoomListTable } from "./roomListTable";
import type { Building } from "./sampleData";
import { drawRoomList, roomListFont as font } from "../../../worker/lib/room-list-layout.js";

/** Dùng cùng hàm tính kích thước, xuống dòng và vẽ với ảnh gửi Zalo. */
export function drawRoomListImage(table: RoomListTable): HTMLCanvasElement {
  return drawRoomList(table, (width, height) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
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

/**
 * Dựng ảnh danh sách phòng trống thành một tệp PNG (chưa giao đi đâu). null khi không có
 * phòng nào để xuất. Trang /r/:token tự chọn cách giao: chia sẻ, tải về hay lớp phủ nhấn giữ.
 */
export async function createRoomListImageFile(buildings: Building[], now = new Date()): Promise<{ file: File; rooms: number } | null> {
  const table = buildRoomListTable(buildings);
  if (!table.totalRooms) return null;

  await ensureFonts();
  const canvas = drawRoomListImage(table);
  const blob = await toBlob(canvas);
  return { file: new File([blob], exportFileName(now), { type: "image/png" }), rooms: table.totalRooms };
}

/**
 * Dựng và tải ảnh danh sách phòng trống (màn Sale phòng trên máy tính). Trả về số phòng đã
 * đưa vào ảnh để chỗ gọi báo toast cho đúng (0 phòng thì không tải file rỗng).
 */
export async function downloadRoomListImage(buildings: Building[], now = new Date()): Promise<number> {
  const out = await createRoomListImageFile(buildings, now);
  if (!out) return 0;

  const url = URL.createObjectURL(out.file);
  const a = document.createElement("a");
  a.href = url;
  a.download = out.file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Chờ hết nhịp hiện tại rồi mới thu hồi URL (Safari huỷ tải nếu revoke ngay).
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);

  return out.rooms;
}
