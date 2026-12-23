// =============================================================
// QueryCache không tải lại ở tab đang ẩn. (23/12/2026)
//
// React Query gọi `onOnline` khi trình duyệt có mạng lại và tải mọi query đã cũ đang
// gắn trên màn, KỂ CẢ ở tab ẩn: một người mở 5 tab thì máy vừa thức dậy là 5 tab cùng
// tải, trong đó có `get_my_permissions_v2` × 5. Ở đây lượt đó được giữ tới khi tab hiện.
//
// `onFocus` chỉ chạy khi tab hiện, nhưng ngay lúc hiện lại sau khi nghỉ thì kênh realtime
// chưa sẵn sàng và lượt bắt kịp sắp tới sẽ tải đúng các query đó lần nữa. Giữ nó tới sau
// lượt bắt kịp để hai lượt nhập làm một. `onOnline` ở tab đang xem cũng vậy khi kênh rớt
// theo mạng; riêng query chưa có gì để hiện (màn mở lúc mất mạng) thì chạy ngay.
//
// Lệnh ghi không đi qua đây: ảnh đang gửi ở tab ẩn vẫn đi tiếp. Lệnh ghi bấm lúc mất mạng
// vốn đợi tab hiện lại mới gửi (retryer của React Query xét focus), lớp này không đổi điều đó.
// =============================================================

import { notifyManager, QueryCache } from "@tanstack/react-query";
import { khiDuocXem, tabDangAn } from "@/lib/realtime/tabNghi";

export class QueryCacheTheoTab extends QueryCache {
  #choFocus = false;
  #choOnline = false;

  override onFocus(): void {
    if (this.#choFocus) return;
    this.#choFocus = true;
    khiDuocXem(() => {
      this.#choFocus = false;
      super.onFocus();
    }, { sau: true });
  }

  override onOnline(): void {
    // Lùi một nhịp: listener `online` của React Query gắn trước nên chạy trước listener của tabNghi,
    // mà lượt bắt kịp của kênh phải đi trước (nó huỷ request đang chạy rồi gọi lại).
    setTimeout(() => {
      if (!this.#choOnline) {
        this.#choOnline = true;
        khiDuocXem(() => {
          this.#choOnline = false;
          super.onOnline();
        }, { sau: true });
      }
      // Lượt trên đã chạy xong thì nó phủ hết; còn bị giữ mới cần chạy riêng phần này.
      if (!this.#choOnline || tabDangAn()) return;
      notifyManager.batch(() => {
        for (const query of this.getAll()) if (query.state.data === undefined) query.onOnline();
      });
    }, 0);
  }
}
