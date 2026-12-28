// Trình duyệt báo mất kết nối bằng một câu riêng, không kèm mã: Chrome và Edge «Failed to fetch», Firefox «NetworkError
// when attempting to fetch resource», Safari cùng MỌI trình duyệt trên iPhone «Load failed».
//
// supabase-js không ném lỗi đó: nó trả một đối tượng thường `{message: 'TypeError: Load failed', code: ''}`, nên
// `instanceof TypeError` không còn nhận ra và chỉ còn câu chữ. Trước 28/12/2026 mỗi nơi tự viết danh sách câu, năm nơi
// quên câu của Safari: iPhone rớt mạng lúc lưu bị báo như máy chủ từ chối, và bấm lưu lại có thể tạo bản ghi thứ hai.
//
// Câu này KHÔNG cho biết lệnh đã tới máy chủ hay chưa: WebKit 26.5 nói y một câu khi mất phản hồi sau lúc máy chủ đã
// nhận, khi đứt giữa chừng, khi bị từ chối kết nối và khi ngoại tuyến. Lệnh ghi gặp nó thì phải coi là chưa rõ kết quả.
//
// `\b` để «Upload failed» và «Download failed» (lỗi nghiệp vụ) không bị đọc thành mất mạng.
const LOST_CONNECTION = /Failed to fetch|\bLoad failed|NetworkError|network error/i;

/** Câu báo này là của trình duyệt khi mất kết nối. Nơi nào cần thêm chữ khác thì dò thêm bên cạnh, không chép lại danh sách. */
export function isLostConnectionText(message: unknown): boolean {
  return typeof message === 'string' && LOST_CONNECTION.test(message);
}
