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
    await Promise.all([
      fonts.load(font(500, 15)),
      fonts.load(font(600, 15)),
      fonts.load(font(700, 15)),
      fonts.load(font(800, 20)),
      fonts.load(font(800, 28), "Phòng trống"),
      fonts.load(font(900, 36), "0123456789"),
    ]);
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
 * Dựng và tải ảnh danh sách phòng trống. Trả về số phòng đã đưa vào ảnh để
 * chỗ gọi báo toast cho đúng (0 phòng thì không tải file rỗng).
 */
export async function downloadRoomListImage(buildings: Building[], now = new Date()): Promise<number> {
  const table = buildRoomListTable(buildings);
  if (!table.totalRooms) return 0;

  await ensureFonts();
  const canvas = drawRoomListImage(table);
  const blob = await toBlob(canvas);

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = exportFileName(now);
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Chờ hết nhịp hiện tại rồi mới thu hồi URL (Safari huỷ tải nếu revoke ngay).
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);

  return table.totalRooms;
}
