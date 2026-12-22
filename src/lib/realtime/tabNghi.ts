// =============================================================
// Cho tab không ai nhìn NGHỈ — một bộ điều phối cho mọi kênh realtime của tab.
// (23/12/2026)
//
// VẤN ĐỀ ĐO ĐƯỢC (production 22/12/2026)
//   - Realtime giữ 12 kết nối database chừng nào còn MỘT tab nối, kể cả tab bị bỏ
//     quên từ sáng; database gói nhỏ hết bộ nhớ khi mở nhiều kết nối.
//   - Một người mở 4–5 tab: có mạng lại hay có một thay đổi là cả 4–5 tab cùng tải
//     lại, dù chỉ một tab đang được xem.
//
// LUẬT
//   1. Tab ẩn: sự kiện, lượt bắt kịp, lượt tải lại của React Query chỉ được GHI NHỚ.
//      Tab hiện lại mới chạy, mỗi việc một lần (`khiDuocXem`).
//   2. Ẩn đủ AN_QUA_LAU_MS: rời mọi kênh và đóng socket (`choNghi`). Hiện lại: mở
//      kênh mới rồi bắt kịp một lượt (`danhThuc`).
//   3. Hiện lại mà kênh chưa nhận được sự kiện (vừa nghỉ xong, hoặc rớt lúc ẩn): đợi
//      kênh sẵn sàng rồi mới tải, để một lượt là đủ. Quá CHO_SAN_SANG_MS thì tải bằng
//      HTTP trước, kênh sẵn sàng sau đó mới bù thêm.
//   4. Tab đang xem mà mạng rớt rồi có lại: cùng cách đợi ở luật 3, và nối lại socket
//      ngay (`coMangLai`). Bản trước tải mỗi danh sách ba lần cho một lần rớt: React
//      Query tải, lượt bắt kịp huỷ rồi gọi lại, kênh nối xong (tới 10 giây sau) tải nữa.
//
// THỨ TỰ LÚC HIỆN LẠI — vì sao chỉ có MỘT listener visibilitychange cho mọi kênh
//   Lượt làm tươi của hub huỷ request đang chạy rồi gọi lại (cancelRefetch), còn lượt
//   focus/online của React Query thì nhập vào request đang chạy. Hub phải đi TRƯỚC,
//   nếu không mỗi query bị tải hai lần. Listener này gắn ở `document` nên chạy trước
//   listener ở `window` của React Query. `online` thì cả hai cùng ở `window` và React Query
//   gắn trước, nên QueryCacheTheoTab lùi lượt của nó một nhịp.
// =============================================================

import type { RealtimeChannel } from "@supabase/supabase-js";
import { onlineManager } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/** Ẩn liên tục chừng này thì ngắt hẳn realtime. */
export const AN_QUA_LAU_MS = 10 * 60_000;
/** Chờ kênh sẵn sàng tối đa chừng này trước khi tải bù bằng HTTP. */
export const CHO_SAN_SANG_MS = 4_000;

export function tabDangAn(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

/** Phần vòng đời mà một kênh giao cho bộ điều phối (subscribeResilient cài đặt). */
export interface KenhTheoTab {
  /** Tab vừa hiện lại khi kênh chưa bị ngắt; `anMs` là quãng ẩn vừa qua. */
  hienLai(anMs: number): void;
  /** Trình duyệt báo có mạng lại (tab ẩn hay đang xem đều gọi). */
  coMang(): void;
  /** Bỏ kênh hiện tại khỏi vòng đời và trả nó lại để gỡ. */
  ngu(): RealtimeChannel | null;
  /** Tab vừa hiện lại sau khi nghỉ: bắt đầu tính giờ chờ (kênh mở ngay sau đó). */
  choKenh(): void;
  /** Socket cũ đã đóng xong: mở kênh mới. */
  mo(): void;
  /** Đang chờ kênh sẵn sàng để tải bù. */
  dangCho(): boolean;
}

interface ViecCho {
  viec: () => void;
  sau: boolean;
}

const cacKenh = new Set<KenhTheoTab>();
const viecCho = new Set<ViecCho>();
let anTu: number | null = null;
let henNghi: ReturnType<typeof setTimeout> | null = null;
let dangNghi = false;
let dangDong: Promise<void> = Promise.resolve();
let goNghe: (() => void) | null = null;

function duocXem(): boolean {
  if (tabDangAn()) return false;
  for (const kenh of cacKenh) if (kenh.dangCho()) return false;
  return true;
}

/**
 * Chạy `viec` ngay nếu tab đang được xem, nếu không thì giữ tới lúc đó.
 * Trả hàm huỷ khi việc bị giữ, `null` khi đã chạy.
 * `sau`: chạy sau các việc thường — dành cho lượt focus/online của React Query.
 */
export function khiDuocXem(viec: () => void, { sau = false } = {}): (() => void) | null {
  batDauNghe();
  if (duocXem()) {
    viec();
    return null;
  }
  const cho: ViecCho = { viec, sau };
  viecCho.add(cho);
  return () => {
    viecCho.delete(cho);
  };
}

/** Một kênh vừa chờ xong (hoặc vừa rời đi): nhả các việc đang giữ nếu đã được xem. */
export function xetViecCho(): void {
  if (viecCho.size === 0 || !duocXem()) return;
  const ds = [...viecCho].sort((a, b) => Number(a.sau) - Number(b.sau));
  viecCho.clear();
  for (const { viec } of ds) chayRieng(viec);
}

/** Một việc hỏng không được kéo các việc sau hỏng theo. */
function chayRieng(viec: () => void): void {
  try {
    viec();
  } catch (error) {
    console.warn("[realtime] tab hiện lại: một việc đang giữ bị lỗi", error);
  }
}

/** Ghi danh một kênh. `nghi: true` ⇒ tab đang nghỉ, kênh đợi lệnh `mo()`. */
export function ghiDanhKenh(kenh: KenhTheoTab): { nghi: boolean; roi: () => void } {
  batDauNghe();
  cacKenh.add(kenh);
  return {
    nghi: dangNghi,
    roi: () => {
      if (cacKenh.delete(kenh)) xetViecCho();
    },
  };
}

function henGioNghi(): void {
  anTu ??= Date.now();
  henNghi ??= setTimeout(() => {
    henNghi = null;
    if (tabDangAn()) choNghi();
  }, AN_QUA_LAU_MS);
}

function choNghi(): void {
  if (dangNghi) return;
  dangNghi = true;
  const cu: RealtimeChannel[] = [];
  for (const kenh of cacKenh) {
    const channel = kenh.ngu();
    if (channel) cu.push(channel);
  }
  if (cu.length > 0) dangDong = dangDong.then(() => dongKetNoi(cu));
}

/** Đóng hẳn socket chứ không chỉ gỡ kênh: gỡ hết kênh thì realtime-js còn giữ socket thêm một quãng. */
async function dongKetNoi(cu: readonly RealtimeChannel[]): Promise<void> {
  try {
    await supabase.realtime.disconnect();
    for (const channel of cu) await supabase.removeChannel(channel);
  } catch (error) {
    console.warn("[realtime] tab nghỉ: đóng kết nối lỗi", error);
  }
}

async function danhThuc(): Promise<void> {
  for (const kenh of cacKenh) kenh.choKenh();
  // Mở kênh khi socket cũ còn đang đóng thì realtime-js bỏ qua lệnh nối và kênh chết im lặng.
  await dangDong;
  if (cacKenh.size > 0) {
    try {
      // Ẩn lâu thì token đã hết hạn; lấy token mới trước, nếu không lần join đầu bị từ chối.
      await supabase.realtime.setAuth();
    } catch (error) {
      console.warn("[realtime] tab nghỉ: chưa làm mới được phiên trước khi nối lại", error);
    }
  }
  // Nhường một nhịp để listener visibilitychange của phoenix (gắn ở window) chạy trước: nó
  // thấy socket chưa mở thì đóng rồi nối lại, tức phá đúng socket sắp mở ở đây.
  await new Promise<void>((xong) => setTimeout(xong, 0));
  // Ẩn lại trong lúc chờ: vẫn nghỉ, lần hiện sau lo. Lượt gọi khác đã mở rồi: thôi.
  if (tabDangAn() || !dangNghi) return;
  dangNghi = false;
  for (const kenh of [...cacKenh]) chayRieng(() => kenh.mo());
}

function doiHienThi(): void {
  if (tabDangAn()) {
    henGioNghi();
    return;
  }
  const anMs = anTu === null ? 0 : Date.now() - anTu;
  anTu = null;
  if (henNghi !== null) clearTimeout(henNghi);
  henNghi = null;
  // iPhone treo hẳn JS ở nền nên hẹn giờ chưa kịp chạy: ngắt bây giờ, vì socket cũ
  // thường đã chết mà chưa ai biết.
  if (anMs >= AN_QUA_LAU_MS) choNghi();
  if (dangNghi) void danhThuc();
  else for (const kenh of [...cacKenh]) kenh.hienLai(anMs);
  xetViecCho();
}

/**
 * Thư viện thử nối lại theo nhịp giãn dần, tới 10 giây một lần, và không nghe `online`: có
 * mạng rồi mà màn vẫn đứng ở số cũ. Đóng hẳn rồi mở lại để bỏ nhịp chờ đó; lần mở này hỏng
 * thì thư viện tự thử tiếp như thường.
 */
async function noiLaiNgay(): Promise<void> {
  try {
    const { realtime } = supabase;
    // Mất mạng lâu thì token đã hết hạn, như lúc thức dậy.
    await realtime.setAuth();
    if (tabDangAn() || dangNghi || realtime.isConnected() || realtime.isConnecting()) return;
    // Hiếm: nhịp tự nối của phoenix đang dọn socket cũ đúng lúc này thì có thể mở hai socket; cái
    // thừa bị server đóng sau khoảng một phút và kênh tự vào lại.
    const dong = realtime.disconnect();
    dangDong = dangDong.then(() => dong).then(() => undefined, () => undefined);
    await dong;
    // Vừa bị cho nghỉ trong lúc đóng thì `danhThuc` sẽ mở; vừa đăng xuất thì không còn ai cần.
    if (!dangNghi && cacKenh.size > 0) realtime.connect();
  } catch (error) {
    console.warn("[realtime] có mạng lại: chưa nối lại ngay được", error);
  }
}

function coMangLai(): void {
  // Lượt tải bắt đầu khi React Query còn tưởng mất mạng thì bị treo tới khi mọi lệnh ghi bấm lúc
  // mất mạng gửi xong. Báo trước để không phụ thuộc listener nào chạy trước.
  onlineManager.setOnline(true);
  for (const kenh of [...cacKenh]) chayRieng(() => kenh.coMang());
  if ([...cacKenh].some((kenh) => kenh.dangCho())) void noiLaiNgay();
}

function batDauNghe(): void {
  if (goNghe !== null) return;
  // Test và vài webview có `document` rút gọn không có addEventListener: khi đó tab luôn
  // được coi theo visibilityState hiện thời, không có nhịp nghỉ.
  if (typeof document === "undefined" || typeof document.addEventListener !== "function") return;
  const doc = document;
  const win = typeof window !== "undefined" && typeof window.addEventListener === "function" ? window : null;
  doc.addEventListener("visibilitychange", doiHienThi);
  win?.addEventListener("online", coMangLai);
  goNghe = () => {
    doc.removeEventListener("visibilitychange", doiHienThi);
    win?.removeEventListener("online", coMangLai);
  };
  // Tab mở sẵn ở nền (chuột giữa) chưa từng hiện: tính giờ từ lúc này.
  if (tabDangAn()) henGioNghi();
}

export function __resetTabNghiForTest(): void {
  goNghe?.();
  goNghe = null;
  if (henNghi !== null) clearTimeout(henNghi);
  henNghi = null;
  anTu = null;
  dangNghi = false;
  dangDong = Promise.resolve();
  cacKenh.clear();
  viecCho.clear();
}
