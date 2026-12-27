// =============================================================================
// tickLoader — gộp các lần ĐỌC cùng loại phát trong CÙNG MỘT NHỊP thành một lệnh.
//
// Vì sao (đo 22–23/12/2026): mở một màn báo cáo, nhiều hook cùng hỏi một bảng với cùng danh sách id, hoặc cùng một
// hàm với hai khoảng tháng lồng nhau. Mỗi hook có khoá cache riêng nên React Query không gộp được, và cổng API chỉ
// có 12 kết nối: lệnh thừa đẩy lệnh thật vào hàng chờ.
//
// KHÔNG PHẢI CACHE. Chỉ gộp những yêu cầu tới trong cùng một nhịp (React chạy effect của cả lượt render, hoặc hub
// realtime làm mới nhiều khoá liền nhau). Yêu cầu tới sau khi lệnh đã gửi đi luôn đọc lại từ đầu, nên một lần làm mới
// sau khi có người sửa dữ liệu không bao giờ nhận phải kết quả đọc trước lúc sửa.
//
// Kết quả dùng chung cho nhiều nơi: nơi nhận KHÔNG được sửa tại chỗ.
// =============================================================================

interface Waiting<Req, Res> {
  req: Req;
  resolve: (value: Res) => void;
  reject: (error: unknown) => void;
}

/**
 * @param groupOf khoá nhóm: chỉ các yêu cầu cùng khoá mới được gộp.
 * @param load    nhận mọi yêu cầu của một nhóm, trả kết quả ĐÚNG THỨ TỰ và đủ số lượng. Ném lỗi ⇒ cả nhóm nhận lỗi.
 */
export function createTickLoader<Req, Res>(
  groupOf: (req: Req) => string,
  load: (reqs: readonly Req[]) => Promise<readonly Res[]>,
): (req: Req) => Promise<Res> {
  const groups = new Map<string, Waiting<Req, Res>[]>();

  const flush = async (key: string, waiting: readonly Waiting<Req, Res>[]) => {
    groups.delete(key); // từ đây yêu cầu mới mở nhóm mới
    try {
      const results = await load(waiting.map((w) => w.req));
      if (results.length !== waiting.length) throw new Error('Gộp lệnh đọc trả thiếu kết quả.');
      waiting.forEach((w, i) => w.resolve(results[i] as Res));
    } catch (error) {
      for (const w of waiting) w.reject(error);
    }
  };

  return (req) => new Promise<Res>((resolve, reject) => {
    const key = groupOf(req);
    const open = groups.get(key);
    if (open) {
      open.push({ req, resolve, reject });
      return;
    }
    const waiting: Waiting<Req, Res>[] = [{ req, resolve, reject }];
    groups.set(key, waiting);
    setTimeout(() => void flush(key, waiting), 0);
  });
}
