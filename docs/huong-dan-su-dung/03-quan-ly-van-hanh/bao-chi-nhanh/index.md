---
title: "Báo chi nhanh — ghi thu chi bằng chữ, giọng nói, ảnh bill"
description: "Gõ, nói hoặc chụp bill để tạo thẻ nháp thu chi công ty hoặc cá nhân; soát lại rồi bấm Lưu."
routes: ["/chi-tieu"]
permissions: [{module: income_expenses, action: create}, {module: personal_finance, action: create}]
viewport: mobile
audience: [quan-ly-toa, ke-toan, chu-nha]
captured:
  date: "2026-10-07"
  commit: "81c5a3cdf03740321061db919a40991c772bd4b4"
  account: demo.chunha
status: published
---

# Báo chi nhanh

Màn **Báo chi nhanh** cho bạn ghi thu hoặc chi bằng cách **gõ một câu**, **nói**, hoặc **chụp bill**. Mỗi khoản thành một **thẻ nháp** — bạn soát, sửa ô nào chưa đúng, rồi bấm **Lưu**. Chưa có khoản nào vào sổ khi bạn chưa bấm Lưu.

- Khoản **công ty** thành **phiếu thu hoặc chi** y như lập ở màn [Thu chi](/03-quan-ly-van-hanh/thu-chi/): cùng sổ quỹ, cùng hạng mục, cùng luật duyệt.
- Khoản **cá nhân** ghi vào [Ví thu chi cá nhân](/03-quan-ly-van-hanh/vi-ca-nhan/) — không chạm sổ sách công ty.

::: info Mở màn ở đâu
- **Điện thoại**: màn hình chính, nhóm **Tài chính**, ô **Báo chi nhanh**.
- **Máy tính**: menu **Tài chính → Báo chi nhanh**.
- Ô và mục menu Báo chi nhanh hiện với người có quyền **Thu chi ⇒ Tạo**. Người chỉ có quyền Ví cá nhân cũng có ô ghi nhanh ngay tại **Cá nhân → Ví cá nhân**, hoặc mở đường dẫn `/chi-tieu`.
:::

![Màn Báo chi nhanh trên điện thoại: khung gợi ý cách gõ, hai nút Công ty và Cá nhân, dòng Mô hình AI và ô nhập với các nút ảnh kèm nội dung, chụp bill, chọn ảnh, micro](./images/buoc-01-man-hinh.webp)

## Chọn ghi vào Công ty hay Cá nhân

Có cả hai quyền thì dùng hai nút **Công ty** | **Cá nhân** ngay trên ô nhập để chọn nơi gửi; dòng dưới tiêu đề đổi theo: **Ghi phiếu chi công ty** hoặc **Ghi vào Ví cá nhân**. Đổi nơi gửi vẫn giữ chữ và ảnh đang điền; thẻ đã gửi giữ nguyên nơi nhận ban đầu. Chỉ có một quyền thì chỉ nhập được vào nơi đó.

Phần AI chạy theo **công ty đang chọn**. Nếu tài khoản chưa chọn công ty, màn hiện ô **Chọn công ty để dùng AI** (khoản cá nhân vẫn lưu vào ví cá nhân); chưa có công ty nào thì vẫn nhập tay được.

## Cách 1 — Gõ một câu

Gõ như nhắn tin rồi bấm **Gửi** (hoặc Enter). Ví dụ:

| Bạn gõ | Thẻ nháp |
| --- | --- |
| `102LVT sơn 300k, keo 20k` | Toà 102LVT, hai dòng: sơn 300.000đ, keo 20.000đ |
| `hôm qua sửa điện p301 405PVB 350 nghìn` | Ngày hôm qua, toà 405PVB phòng 301, 350.000đ |
| `bún bò 50k, xăng 100k` (Cá nhân) | Hai dòng ví cá nhân |

Máy đọc được `50k`, `1tr2` (1,2 triệu), `1 triệu 2`, `1.200.000`, `một trăm hai mươi nghìn`, `ba lít` (300 nghìn), `hôm qua`, `25/9`, `tháng 9`, mã toà và số phòng. Một câu nhắc nhiều toà hoặc nhiều phòng thì tách thành nhiều thẻ — mỗi thẻ một phiếu.

Gõ thêm một dòng tổng riêng (`sơn 300k, keo 20k, tổng 320k`) thì dòng đó chỉ dùng để đối chiếu, không thành khoản chi; tổng khác cộng các dòng thì thẻ nhắc kiểm lại. Chữ "cộng" giữa hai khoản (`sơn 300k cộng keo 20k`) được hiểu là hai khoản.

## Cách 2 — Nói

1. Chạm nút **micro** ở bên phải ô nhập và cho phép trình duyệt dùng micro (lần đầu).
2. Nói câu như khi gõ (tối đa 30 giây), rồi chạm **Xong**. Chạm **✕** để huỷ.
3. Khi bấm **Xong**, nội dung tự gửi để tạo thẻ nháp, kèm ảnh/chữ đang chờ nếu có. **Soát lại số tiền, loại Thu/Chi và nơi nhận trên thẻ**, rồi bấm Lưu. Không cần bấm Gửi thêm lần nữa.

Nói tên toà theo cách quen gọi, ví dụ `nhà một lẻ hai Lê Văn Thọ, phòng ba lẻ một, sơn ba trăm nghìn`. Máy nhận cả `một trăm lẻ hai LVT`, `102 Lê Văn Thọ` và các chữ máy hay nghe lệch (`một lá hai`, `1 L 2`, `lọ VT`); mô tả phiếu ghi mã toà như khi gõ (`102LVT sơn`). Máy chỉ nghe ra số nhà (vd `một lá hai sơn`) hoặc chỉ tên đường thì thẻ **gợi ý** toà để bạn bấm chọn — không tự điền.

Âm thanh chỉ dùng để chuyển thành chữ, **không được lưu**. Máy không ghi âm được (hoặc giọng nói đang tắt) thì màn gợi ý dùng **nút micro trên bàn phím điện thoại**.

## Cách 3 — Chụp hoặc chọn ảnh bill

Chạm biểu tượng **máy ảnh** để chụp, hoặc **ảnh** để chọn từ thư viện; trên máy tính có thể **dán ảnh** (Ctrl+V) vào ô nhập. AI đọc tổng tiền, cửa hàng, ngày, từng món; bill điện nước thì đọc thêm **mã khách hàng** và **kỳ** để tự tìm toà và hạng mục.

Nút **Ảnh kèm nội dung** (kẹp giấy, ngoài cùng bên trái) dùng khi muốn nói thêm về ảnh: chọn ảnh xong, máy **bắt đầu ghi âm ngay** ("Nói nội dung bổ sung, bấm Xong để gửi cùng ảnh"); bấm **Xong** để gửi ảnh cùng lời nói. Máy không ghi âm được thì gõ thêm chữ rồi bấm Gửi. Huỷ ghi âm vẫn giữ ảnh và chữ đã nhập.

- Ảnh khoản **công ty** được lưu làm **chứng từ** của phiếu khi bạn bấm Lưu.
- Ảnh khoản **cá nhân** chỉ để AI đọc, **không lưu**.
- Tổng các món lệch số tiền thực trả (phí ship, giảm giá…) thì thẻ ghi **một dòng bằng số thực trả** và nhắc bạn kiểm lại.

## Hạng mục được chọn thế nào

Thẻ công ty tự chọn **hạng mục** trong danh mục chi chuẩn của công ty (từ 03/10/2026 quản lý không tạo hạng mục mới — cần mục mới thì nhờ chủ công ty). Máy chọn theo thứ tự:

1. **Luật chủ đặt** và **từ hay nói** của từng hạng mục — chắc chắn thì chọn ngay, không cần AI. Ví dụ: mọi khoản vệ sinh, dọn phòng, bTaskee ⇒ **Dọn vệ sinh theo lượt**; mọi khoản về máy lạnh, máy giặt, tủ lạnh — vệ sinh, sửa, tháo lắp, sạc gas, thay hay mua linh kiện ⇒ **Điện lạnh** (mua, bán, thanh lý máy — kể cả mua máy kèm ống đồng, vật tư, hay "mua ống đồng và máy lạnh" —, mua remote, pin, điều khiển và tiền điện, nước của máy thì không); camera, wifi, cửa vân tay, hộp lưu điện ⇒ **Camera, wifi, cửa vân tay**; hoàn cọc cho khách ⇒ **Bổ sung hoàn cọc**; kết sổ quỹ, bàn giao tiền về sổ ⇒ **Chuyển tiền nội bộ**. Câu bàn giao / chi hộ / trả cọc khác thì máy **không tự điền** — AI chọn, AI không chọn được thì ô để trống cho bạn chọn, vì khoản nội bộ không tính vào lợi nhuận nên chọn nhầm là mất một khoản chi thật khỏi báo cáo.
2. Chưa chắc thì **AI chọn** dựa trên phần "dùng cho" của từng hạng mục.
3. AI cũng không chắc thì ô hạng mục để trống — bạn chọn tay.

Một số hạng mục **không có** ở Báo chi nhanh vì chỉ lập ở màn Thu chi hoặc do máy tự lập: **Vệ sinh tòa nhà định kỳ**, **Quản Lý**, hoa hồng môi giới, HHMG, thưởng nóng sale, lương và ứng lương, chia lợi nhuận cổ đông.

## Soát thẻ rồi Lưu

Thẻ công ty có: loại **Thu/Chi**, ngày giao dịch (nút nhanh **Hôm nay**, **Hôm qua**), người nhận/cửa hàng, toà, phòng (hoặc **Cả toà (không gắn phòng)**), **Sổ quỹ chi tiền** và các dòng mô tả, hạng mục, số tiền; **Thêm dòng** để thêm khoản. Thẻ có dấu **AI đọc — soát lại** cần được kiểm tra trước khi lưu. Ô bạn đã tự sửa được giữ nguyên khi AI trả lời sau đó. Còn thiếu toà hoặc hạng mục thì thẻ nhắc ngay dưới các dòng và nút Lưu bị mờ.

![Thẻ nháp Công ty 320.000đ từ câu "sơn 300k, keo 20k": loại Chi, ngày 07/10/2026, ô Toà chưa chọn, Phòng Cả toà, Sổ quỹ chi tiền DEMO Quỹ tiền mặt, dòng sơn 300.000 đ; phía trên có câu AI chưa đọc được lần này và nút Thử AI lại](./images/buoc-02-the-nhap.webp)

*Ảnh chụp ở chế độ chỉ đọc nên AI bị chặn: màn báo **AI chưa đọc được lần này. Thử lại hoặc nhập tay.** kèm nút **Thử AI lại**, thẻ chỉ có phần máy tự tách từ câu gõ, toà và hạng mục để trống cho bạn chọn tay. Khi AI chạy bình thường, hai ô này thường được điền sẵn.*

- Sổ quỹ chọn sẵn trong các sổ **bạn được chi**. Chưa được giao sổ nào thì thẻ báo rõ và không lưu được phiếu công ty — nhờ quản trị giao sổ.
- Kỳ này toà đã có phiếu cùng hạng mục thì thẻ nhắc mã phiếu đó để bạn khỏi chi trùng (chỉ nhắc, không chặn).

Bấm **Lưu phiếu thu/chi** (theo loại khoản công ty) hoặc **Lưu vào ví** (cá nhân). Thẻ cá nhân có ví, loại Thu/Chi và danh mục tương ứng; nhiều dòng được lưu cùng một lần. Kết quả:

| Thẻ hiện | Nghĩa là |
| --- | --- |
| **Đã lưu PC… · Đã duyệt** / **Chờ duyệt** | Phiếu đã tạo; trạng thái duyệt do luật chi của công ty quyết, y như phiếu lập tay. **Đã duyệt** chưa chắc là tiền đã ra sổ — chỉ khi phiếu ở Thu chi mang nhãn **Đã Chi**/**Đã Thu** mới là tiền thật đã ghi sổ quỹ. Bấm **Xem trong Thu chi** để mở. |
| **Đã ghi vào Ví cá nhân** | Khoản cá nhân đã ghi. |
| Thẻ khoá + **Gửi lại y nguyên** | Mất mạng giữa chừng, chưa biết đã lưu chưa. Gửi lại đúng yêu cầu cũ để tránh tạo thêm khoản; áp dụng cả cá nhân và phiếu công ty có khóa chống trùng. Thẻ cũ chưa xác minh được có thể yêu cầu kiểm tra sổ trước. |
| Lỗi đỏ | Bị từ chối (vd thiếu quyền ở toà đó) — sửa rồi lưu lại. |

Thẻ chưa lưu được giữ lại khi bạn tải lại trang (trong 48 giờ, trên chính máy đó). Riêng thẻ từ ảnh bill công ty mà chưa lưu thì không giữ được ảnh — chụp lại.

## Chọn mô hình AI (để tự so sánh)

Bấm dòng **Mô hình AI** ngay trên ô nhập để mở ba ô chọn. Chưa chọn gì thì cả hai ô để **Mặc định (máy chủ chọn)** — dùng bộ mô hình công ty đặt sẵn, không cần chỉnh nếu chỉ nhập chi bình thường.

![Bảng chọn mô hình AI mở ra với ba ô Giọng nói (chép lời), Đọc chữ / ảnh để lập phiếu đều là Mặc định (máy chủ chọn) và ô Mức suy nghĩ đang mờ](./images/buoc-05-mo-hinh-ai.webp)

- **Giọng nói (chép lời)** — Mặc định hoặc 1 trong 5 mô hình chép tiếng Việt tốt nhất: **Google Chirp 3** (chính xác nhất, ~3 giây); **Deepgram Nova 3** và **OpenAI Whisper** nhanh hơn (~1,4 giây)…
- **Đọc chữ / ảnh để lập phiếu** — Mặc định hoặc GPT-6.1 Sol, GPT-6 Astra, GPT-6 Sol, GPT-6 Luna (nhanh nhất), GPT-6.1 Terra (máy chủ dùng mặc định), GPT-5.6 Luna.
- **Mức suy nghĩ** — chỉ chọn được sau khi chọn một mô hình đọc: từ Tự động, Tối thiểu, Thấp… đến Ultra. Mức càng cao càng chậm (mức cao nhất có thể 15–20 giây).

Bấm vào ô nhập là bảng chọn tự thu gọn. Màn nhớ lựa chọn của bạn cho lần sau. Mỗi lần nói, dưới ô nhập hiện **Chép bằng …**; mỗi thẻ AI đọc hiện **AI đọc · <mô hình>** — đó là mô hình thật đã trả lời (mô hình bạn chọn lỗi thì máy tự dùng mô hình dự phòng và nhãn ghi đúng mô hình đó).

## Khi AI không giúp được

AI chỉ là phần trợ giúp. Khi AI tắt, hết lượt trong ngày (150 lượt/người/ngày — mỗi lần chuyển giọng nói, mỗi thẻ cần AI đọc và mỗi ảnh tính một lượt) hoặc lỗi, màn vẫn **nhập tay được bình thường**: bạn điền thẳng vào thẻ rồi Lưu. Tin chữ lỗi AI tạm thời thì có nút **Thử AI lại**.
