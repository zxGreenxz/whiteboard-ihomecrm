// Trạng thái mở/đóng và chuỗi đang gõ của ô tìm ở trang chủ di động, giữ trên URL (`/?q=…`).
//
// VÌ SAO Ở URL CHỨ KHÔNG PHẢI useState
//   - Nút Back của Android / vuốt-back của iPhone phải ĐÓNG màn tìm, không thoát ứng dụng:
//     lúc mở ta đẩy một mục lịch sử, Back gỡ đúng mục đó.
//   - Bấm một kết quả rồi quay lại thì màn tìm còn nguyên chuỗi và kết quả (đọc lại từ URL,
//     dữ liệu còn trong cache), không phải gõ lại.
//
// Màn tìm MỞ khi URL có tham số `q` (kể cả rỗng). Chuỗi đang gõ nằm ở state cục bộ để gõ không
// giật; chỉ khi ngừng gõ mới chép lên URL bằng `replace` (không sinh thêm mục lịch sử).

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate, type Location } from "react-router-dom";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { HOME_SEARCH_DEBOUNCE_MS, HOME_SEARCH_MAX_LENGTH } from "@/lib/homeSearch";

export const HOME_SEARCH_PARAM = "q";
/** Đánh dấu mục lịch sử do chính ô tìm đẩy vào — «Huỷ» chỉ lùi lịch sử khi có dấu này. */
const OPENED_HERE = "homeSearchOpened";

const readParam = (search: string): string | null => new URLSearchParams(search).get(HOME_SEARCH_PARAM);

function withParam(search: string, value: string | null): string {
  const params = new URLSearchParams(search);
  if (value === null) params.delete(HOME_SEARCH_PARAM);
  else params.set(HOME_SEARCH_PARAM, value);
  const next = params.toString();
  return next ? `?${next}` : "";
}

const clamp = (value: string | null): string => (value ?? "").slice(0, HOME_SEARCH_MAX_LENGTH);

/** `history.state` do react-router ghi: `key` của mục và `idx` (vị trí trong lịch sử của phiên). */
function browserEntry(): { key: string; idx: number } | null {
  const state: unknown = window.history.state;
  if (state === null || typeof state !== "object") return null;
  const { key, idx } = state as { key?: unknown; idx?: unknown };
  if (typeof idx !== "number") return null;
  return { key: typeof key === "string" ? key : "default", idx };
}

/**
 * Router đã theo kịp trình duyệt chưa. BrowserRouter cập nhật `location` trong một lượt render
 * chuyển tiếp, nên ngay sau Back / vuốt-back có một quãng ngắn `location` còn là mục CŨ trong khi
 * trình duyệt đã đứng ở mục mới. Ghi URL hay lùi lịch sử trong quãng đó là thao tác lên NHẦM mục:
 * màn tìm bật lại sau khi bấm Back, hoặc «Huỷ» lùi ra khỏi trang chủ.
 * Không đọc được mục của trình duyệt (MemoryRouter trong test) thì coi như đã khớp.
 */
function routerInSync(at: Location): boolean {
  const entry = browserEntry();
  return entry === null || entry.key === at.key;
}

export interface HomeSearchState {
  isOpen: boolean;
  /** Chuỗi đang gõ (đổi theo từng phím). */
  text: string;
  /** Chuỗi đã ngừng gõ — dùng để hỏi máy chủ. */
  query: string;
  setText: (value: string) => void;
  open: () => void;
  close: () => void;
  /**
   * Chép ngay chuỗi đang gõ lên URL, không đợi ngừng gõ. Gọi trước khi rời trang chủ sang một
   * kết quả: phòng khớp tức thì nên người dùng bấm được trước khi hết thời gian chờ — thiếu bước
   * này thì lúc quay lại ô tìm hiện chuỗi cũ.
   */
  flush: () => void;
}

export function useHomeSearchState(): HomeSearchState {
  const location = useLocation();
  const navigate = useNavigate();
  const urlQuery = readParam(location.search);
  const isOpen = urlQuery !== null;

  const [text, setTextState] = useState(() => clamp(urlQuery));
  const query = useDebouncedValue(text, HOME_SEARCH_DEBOUNCE_MS);

  /** Giá trị `q` mà chính hook này vừa đưa lên URL; URL khác đi nghĩa là người dùng Back/Forward. */
  const written = useRef<string | null>(urlQuery);
  /** Người dùng vừa gõ và chuỗi đó chưa được chép lên URL. */
  const edited = useRef(false);
  /** Lệnh đóng đã gửi, URL chưa kịp đổi: bấm «Huỷ» lần nữa không được lùi thêm một bước. */
  const closing = useRef(false);
  // Hàm open/close đọc vị trí và chuỗi mới nhất qua ref để giữ danh tính ổn định giữa các lần
  // render. Gán trong layout effect (không gán lúc render) để ref chỉ mang giá trị ĐÃ commit.
  const here = useRef(location);
  const latestText = useRef(text);
  useLayoutEffect(() => {
    here.current = location;
    latestText.current = text;
  });

  // Vị trí đổi (kể cả do chính lệnh đóng): lệnh đóng đã xong.
  useEffect(() => {
    closing.current = false;
  }, [location.key]);

  // URL đổi từ bên ngoài (Back, Forward, liên kết): ô tìm đi theo URL.
  useEffect(() => {
    if (urlQuery === written.current) return;
    written.current = urlQuery;
    edited.current = false;
    setTextState(clamp(urlQuery));
  }, [urlQuery]);

  // Ngừng gõ: chép chuỗi lên URL. Chỉ chạy cho thay đổi do người dùng gõ — nếu không, lượt Back
  // vừa đổi URL sẽ bị chuỗi cũ còn trong state ghi đè ngược lại.
  useEffect(() => {
    if (!isOpen || !edited.current || query !== text) return;
    const at = here.current;
    // Vừa bấm Back mà router chưa kịp render: KHÔNG ghi (sẽ ghi đè lên mục trang chủ). Vị trí đổi
    // thì effect này chạy lại; nếu đó là Back thì effect phía trên đã huỷ lượt ghi.
    if (!routerInSync(at)) return;
    edited.current = false;
    if (query === urlQuery) return;
    written.current = query;
    navigate(
      { pathname: at.pathname, search: withParam(at.search, query), hash: at.hash },
      { replace: true, state: at.state },
    );
  }, [isOpen, query, text, urlQuery, navigate, location.key]);

  const open = useCallback(() => {
    const at = here.current;
    // `written` khác null khi lệnh mở trước đó đã gửi mà URL chưa kịp đổi (focus rồi gõ liền nhau):
    // không đẩy mục lịch sử thứ hai.
    if (readParam(at.search) !== null || written.current !== null) return;
    written.current = "";
    const state = at.state !== null && typeof at.state === "object" ? (at.state as Record<string, unknown>) : {};
    navigate(
      { pathname: at.pathname, search: withParam(at.search, ""), hash: at.hash },
      { state: { ...state, [OPENED_HERE]: true } },
    );
  }, [navigate]);

  const setText = useCallback(
    (value: string) => {
      edited.current = true;
      setTextState(clamp(value));
      // Gõ được mà chưa mở (dán chữ, bàn phím ngoài): mở luôn để kết quả có chỗ hiện.
      open();
    },
    [open],
  );

  const close = useCallback(() => {
    edited.current = false;
    setTextState("");
    const at = here.current;
    // Đã gửi lệnh đóng (bấm «Huỷ» hai lần liền) hoặc router chưa theo kịp trình duyệt: không điều
    // hướng thêm — lùi lần hai sẽ đưa người dùng ra khỏi trang chủ.
    if (closing.current || readParam(at.search) === null || !routerInSync(at)) return;
    closing.current = true;
    const openedHere =
      at.state !== null && typeof at.state === "object" && (at.state as Record<string, unknown>)[OPENED_HERE] === true;
    // Mục lịch sử này do ô tìm đẩy vào ⇒ lùi đúng một bước là về trang chủ, không để lại mục thừa.
    // Trừ khi nó là mục ĐẦU của phiên (khôi phục tab): không có gì phía sau để lùi.
    if (openedHere && browserEntry()?.idx !== 0) {
      navigate(-1);
      return;
    }
    // Vào thẳng `/?q=…` (tải lại, liên kết): không có gì để lùi, thay mục hiện tại.
    written.current = null;
    navigate({ pathname: at.pathname, search: withParam(at.search, null), hash: at.hash }, { replace: true, state: at.state });
  }, [navigate]);

  const flush = useCallback(() => {
    if (!edited.current) return;
    const at = here.current;
    const onUrl = readParam(at.search);
    if (onUrl === null || !routerInSync(at)) return;
    edited.current = false;
    const value = latestText.current;
    if (value === onUrl) return;
    written.current = value;
    navigate(
      { pathname: at.pathname, search: withParam(at.search, value), hash: at.hash },
      { replace: true, state: at.state },
    );
  }, [navigate]);

  // Ô trống thì chuỗi «đã ngừng gõ» cũng trống ngay, không đợi hết thời gian chờ: xoá chữ hoặc mở
  // lại ô tìm ngay sau khi đóng không được hỏi máy chủ bằng chuỗi cũ.
  return { isOpen, text, query: isOpen && text !== "" ? query : "", setText, open, close, flush };
}
