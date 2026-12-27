/**
 * Setup chung cho mọi tệp test chạy trong môi trường có DOM (nạp qua `test.setupFiles` ở vite.config.ts).
 *
 * Radix `FocusScope` hẹn `setTimeout(…, 0)` lúc hộp thoại bị gỡ để trả focus. Tệp test kết thúc ngay sau
 * `cleanup()` thì vitest có thể dọn jsdom trước khi hẹn giờ đó chạy: `CustomEvent` lúc này là của Node, phần tử
 * vẫn là của jsdom, và cả lượt chạy đỏ vì "Failed to execute 'dispatchEvent' on 'EventTarget': parameter 1 is not
 * of type 'Event'" dù mọi ca đều đạt.
 *
 * Cách chữa: trước khi trả môi trường, chờ hết một vòng hẹn giờ 0 ms.
 * - Tệp setup nạp trước tệp test và hook `after*` chạy ngược thứ tự đăng ký, nên `afterAll` này chạy sau mọi
 *   `afterEach`/`afterAll` của tệp test.
 * - Node chạy các hẹn giờ cùng độ trễ theo thứ tự tạo, nên hẹn giờ của Radix luôn chạy trước hẹn giờ ở đây.
 * - Mỗi tệp chỉ chờ một lần, không phải mỗi ca. Test môi trường node không có gì để chờ.
 */
import { afterAll } from 'vitest';

// Giữ hẹn giờ thật ngay lúc nạp: tệp test có thể kết thúc khi vẫn đang bật `vi.useFakeTimers()`.
const realSetTimeout = globalThis.setTimeout;

if (typeof window !== 'undefined') {
  afterAll(() => new Promise<void>((resolve) => { realSetTimeout(resolve, 0); }));
}
