// Bộ nạp phông và PNG cho Zalo. Trình duyệt dùng chung bộ đo và vẽ.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { exportFileName } from './room-list-table.js';

import { drawRoomList, WIDTH, SCALE } from './room-list-layout.js';

const THU_MUC_FONT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fonts');
const HO_FONT_CHINH = 'Be Vietnam Pro';
const DUOI_FONT = new Set(['.ttf', '.otf', '.ttc', '.woff', '.woff2']);

/** Ghi nhớ kết quả lần nạp đầu — đăng ký lại mỗi lần vẽ là phí và ồn log. */
let ketQuaNapFont = null;

/**
 * Nạp font trước khi ĐO chữ. Đo bằng font khác thì bề rộng ô lệch → số dòng
 * xuống hàng lệch → chiều cao ảnh lệch. Vì thế hàm này phải chạy TRƯỚC
 * `measure()`, không phải trước lúc vẽ.
 *
 * TUYỆT ĐỐI KHÔNG NÉM LỖI. Thiếu font là chuyện thường trên máy mới dựng
 * (`worker/fonts/` chưa tồn tại, chưa ai chép file vào). Khi đó ảnh vẫn phải
 * ra — chỉ là chữ dùng font khác và bảng rộng/hẹp hơn bản web một chút. Ảnh
 * xấu hơn thì Sale gửi lại được; broadcast chết vì một exception thì không ai
 * biết cho tới lúc khách phàn nàn.
 *
 * @returns {{nguon: string, soTep: number, ghiChu: string}} để chỗ gọi log lại.
 */
export function napFont() {
  if (ketQuaNapFont) return ketQuaNapFont;
  const ra = { nguon: 'mac-dinh', soTep: 0, ghiChu: '' };

  try {
    const tepFont = fs
      .readdirSync(THU_MUC_FONT, { withFileTypes: true })
      .filter((d) => d.isFile() && DUOI_FONT.has(path.extname(d.name).toLowerCase()))
      .map((d) => path.join(THU_MUC_FONT, d.name))
      // Sắp xếp cho thứ tự đăng ký ổn định giữa các máy — cùng bộ file thì
      // cùng kết quả, không phụ thuộc thứ tự thư mục trả về.
      .sort();
    for (const tep of tepFont) {
      try {
        // Alias về cùng một họ: napi-rs đọc weight/style trong metadata file
        // nên Regular/Bold/ExtraBold nằm chung họ vẫn chọn đúng cân nặng.
        if (GlobalFonts.registerFromPath(tep, HO_FONT_CHINH)) ra.soTep += 1;
      } catch (e) {
        ra.ghiChu = `Bỏ qua font lỗi ${path.basename(tep)}: ${e?.message || e}`;
      }
    }
    if (ra.soTep) ra.nguon = 'thu-muc-fonts';
  } catch (e) {
    // Thư mục không tồn tại / không đọc được — đúng đường đi bình thường khi
    // chưa ai chép font vào, không phải sự cố.
    ra.ghiChu = `Không đọc được ${THU_MUC_FONT}: ${e?.message || e}`;
  }

  if (!ra.soTep) {
    try {
      // Rơi về font hệ thống. Trên Windows/macOS thường đủ dấu tiếng Việt;
      // trên container Linux trần có thể trắng trơn → napi-rs tự dùng font
      // dựng sẵn của nó. Vẫn không ném lỗi.
      GlobalFonts.loadSystemFonts();
      ra.nguon = 'font-he-thong';
    } catch (e) {
      ra.ghiChu = `${ra.ghiChu} · loadSystemFonts lỗi: ${e?.message || e}`.trim();
    }
  }

  ketQuaNapFont = ra;
  return ra;
}

export function veBangRaCanvas(table) {
  napFont();
  return drawRoomList(table, createCanvas);
}

/**
 * Vẽ bảng ra PNG. Đây là cửa vào duy nhất mà worker cần: đưa `table` từ
 * `buildRoomListTable()` vào, nhận Buffer PNG để nạp thẳng vào zca-js
 * (`{ data: buffer, filename, metadata }` — xem `media.js`).
 */
export function veAnhDanhSach(table) {
  return veBangRaCanvas(table).toBuffer('image/png');
}

/** Tên tệp ảnh: danh-sach-phong-trong-YYYYMMDD.png — dùng chung một bản thuật
 * toán với `room-list-table.js` để tên file gửi Zalo trùng tên file người dùng
 * tải từ web. */
export function tenTepAnh(now = new Date()) {
  return exportFileName(now);
}

/** Bề rộng ảnh @scale 1 — chỗ gọi cần khai `metadata.width/height` cho Zalo thì
 * lấy từ đây (bề rộng thật của PNG là `KHO_ANH * 2`, do SCALE). */
export const KHO_ANH = WIDTH;
export const TY_LE_ANH = SCALE;
