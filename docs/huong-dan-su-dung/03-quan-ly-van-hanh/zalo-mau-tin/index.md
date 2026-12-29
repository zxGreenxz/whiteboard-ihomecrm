---
title: "Chat Zalo — gửi hàng loạt, mẫu tin"
description: "Gửi một tin Zalo tới nhiều khách theo toà hoặc theo nhãn, viết sẵn mẫu tin dùng chung cho cả công ty, và những việc Zalo OA, ZNS hiện chưa làm được."
routes: ["/chat-zalo"]
permissions: [{module: chat_zalo, action: view}]
viewport: desktop
audience: [chu-nha, quan-ly-toa, ke-toan]
captured:
  date: "2026-12-28"
  commit: null
  account: null
status: published
---

# Chat Zalo — gửi hàng loạt, mẫu tin

Trang này nói về ba việc trong màn **Chat Zalo**: gửi một tin tới nhiều người, viết sẵn **mẫu tin**, và dùng **nhãn phân loại** của Zalo để chọn người. Nhắn từng người, gắn hồ sơ và phần tự động gửi phòng trống ở trang [Chat Zalo — cuộc chat](/03-quan-ly-van-hanh/chat-zalo/). Giao diện này có từ 28/12/2026.

::: info Điều kiện tiên quyết
- Quyền **Chat Zalo => Xem** (module `chat_zalo`, action `view`) để mở trang.
- Quyền **Gửi / soạn tin nhắn** (`send`) để gửi hàng loạt; quyền **Quản lý mẫu tin / ZNS** (`manage_templates`) để thêm, sửa, xoá mẫu. Người không có quyền mẫu tin vẫn chọn được mẫu có sẵn lúc soạn.
- Đã nối ít nhất một **nick Zalo**. Chưa nối thì không có ai để chọn.
:::

::: warning Đây là kênh Zalo cá nhân, nên dùng nick phụ
Gửi quá nhiều tin trong thời gian ngắn có thể khiến Zalo khoá nick. CRM vì vậy gửi lần lượt từng người, có nghỉ giữa hai tin. Đừng gửi nhiều đợt lớn liền nhau.
:::

## Gửi một tin tới nhiều người

**Bước 1**: Mở **Gửi hàng loạt**. Máy tính: nút ở đầu danh sách. Điện thoại: nút ba chấm **Thêm** trên danh sách. Trên máy tính, chọn người và soạn tin nằm cạnh nhau; trên điện thoại là hai màn nối nhau.

![Hộp Gửi hàng loạt trên máy tính với dữ liệu ví dụ: bên trái chọn nơi nhận theo toà, bên phải soạn tin và xem lại](./images/buoc-01-gui-hang-loat.webp)

**Bước 2**: Chọn nơi nhận.

- Lọc theo **Theo toà**, **Khách trọ**, **Nhóm sale** hoặc **Phân loại**, hoặc gõ vào ô tìm: tên, số phòng, toà.
- Bấm từng dòng để chọn, hoặc **Chọn cả N** để chọn hết phần đang lọc. Ví dụ nhắn cả toà 32PVC: bấm **Theo toà**, chọn **Toà 32PVC**, rồi bấm **Chọn cả N**.
- Đổi cách lọc không làm mất những nơi đã chọn; dòng nhỏ phía trên cho biết còn bao nhiêu nơi đã chọn nằm ngoài phần đang xem. Bấm **Đã chọn N** để xem lại đủ.
- Một nhóm có ở nhiều nick thì chỉ nhận **một tin**, gửi từ nick của dòng bạn chọn. Dòng ở nick kia ghi «Đã chọn qua nick khác», bấm vào đó là đổi nick. Với từng người cũng vậy, khi CRM nhận ra họ nhờ số điện thoại Zalo hoặc ảnh đại diện họ tự đặt. Người không có cả hai mà nhắn với hai nick thì hiện thành hai dòng, bạn tự bỏ bớt một.
- Nick đang mất kết nối thì người của nick đó không hiện để chọn, đầu danh sách ghi rõ còn thiếu mấy nơi. Quét mã nối lại nick rồi mở lại **Gửi hàng loạt**.

Toà của một người lấy từ hợp đồng đang còn hiệu lực trong hồ sơ đã gắn, chưa gắn thì lấy theo nhãn toà trong Zalo. Ai không có cả hai thì không nằm trong **Theo toà**; người đã đánh dấu **Sale, môi giới** cũng vậy, trừ khi đang thuê phòng. Ngược lại, người đã trả phòng mà còn mang nhãn toà thì vẫn nằm trong đó. Với tin quan trọng hãy xem lại từng tên và so số người với số phòng của toà.

**Bước 3**: Soạn tin. Viết vào ô **Nội dung tin** hoặc bấm một mẫu ở **Dùng mẫu tin** rồi sửa lại; ô đang có chữ bạn viết thì mẫu được nối xuống dưới. Có nhóm trong danh sách thì gõ `@all` để nhắc cả nhóm.

Phía trên ô soạn ghi rõ **Gửi tới N nơi** và gửi bằng nick nào. Mỗi người nhận tin từ đúng nick đang có cuộc chat với họ.

**Bước 4**: Đánh dấu **Tôi đã xem lại nội dung và N nơi nhận**, rồi bấm **Gửi tới N nơi**. Sửa nội dung hay đổi người nhận thì phải đánh dấu lại.

::: warning Tin đi thật và không thu hồi cả đợt được
Gửi rồi chỉ thu hồi được **từng tin một** trong từng cuộc chat. Kiểm kỹ người nhận, nội dung và nick trước khi bấm.
:::

**Bước 5**: Đọc kết quả.

- Đủ người thì hiện «Đã xếp N/N nơi vào hàng chờ gửi» và hộp đóng lại. Tin đi lần lượt, đợt lớn mất vài phút.
- Thiếu người thì hiện màn **Kết quả gửi**: «Mới xếp được 20 trong 23 nơi». **Đừng gửi lại cả danh sách**, khách sẽ nhận trùng. Bấm **Mở chat** ở từng nơi để xem, chỗ nào chưa có tin thì nhắn riêng.
- Mạng rớt đúng lúc gửi thì ghi **Chưa rõ tin đã đi hay chưa**, cách xử lý giống như trên.

Chưa bấm **Tôi đã xem hết, đóng lại** thì mở lại **Gửi hàng loạt** vẫn thấy đúng kết quả đó, để không ai lỡ tay gửi thêm một đợt nữa. Rời trang hoặc tải lại trang thì kết quả này mất.

Muốn chuyển một tin hay ảnh có sẵn cho nhiều người thì không cần soạn lại: giữ tay vào tin (máy tính: rê chuột) rồi bấm **Gửi cho người khác**.

## Mẫu tin

Mẫu tin là câu viết sẵn, cả công ty dùng chung.

- **Dùng lúc nhắn**: bấm **Mẫu tin** ở hàng nút dưới ô soạn, hoặc gõ `/` ở đầu ô soạn rồi gõ tiếp vài chữ của tên mẫu. Nội dung vào ô soạn để bạn sửa lại rồi mới gửi.
- **Thêm, sửa**: bấm **Thêm, sửa mẫu** trong bảng mẫu tin, hoặc trên điện thoại vào nút ba chấm **Thêm** => **Quản lý mẫu tin**. Mỗi mẫu có **Tên mẫu**, **Nội dung**, **Màu** và công tắc **Đang dùng**; tắt đi thì mẫu không hiện lúc soạn tin nhưng vẫn còn để bật lại.
- **Xoá**: cả công ty sẽ không còn mẫu đó và không lấy lại được. Chỉ muốn tạm ngưng thì tắt **Đang dùng**.

## Nhãn phân loại

Nhãn **Phân loại** đặt trong app Zalo, CRM chỉ đọc về để lọc và chọn người.

- Tạo nhãn, đổi tên và gắn nhãn cho khách đều làm trong app Zalo. Muốn thấy ngay thì mở bảng **Nick Zalo**, bấm ba chấm cạnh nick rồi chọn **Đồng bộ nhóm và nhãn**.
- Hai nick có thể có nhãn cùng tên. CRM coi là hai nhãn riêng và ghi tên nick kèm theo.

## ZNS và Zalo OA: chưa hỗ trợ

Mọi tin đang đi qua **nick Zalo cá nhân** đã nối. Tin ZNS và Zalo OA (kênh chính thức cho doanh nghiệp) chưa gửi được từ CRM.

## Tình huống & lỗi thường gặp

| Tình huống | Cách xử lý |
| --- | --- |
| Không thấy nút **Gửi hàng loạt** | Tài khoản thiếu quyền **Gửi / soạn tin nhắn**. Nhờ quản trị cấp quyền. |
| Người cần gửi **không có trong danh sách** | Người đó thuộc nick đang mất kết nối hoặc đang bỏ chọn ở bảng **Nick Zalo**, hoặc cuộc chat không còn nick nào để nhắn. |
| **Theo toà** thiếu người | Người đó chưa gắn hồ sơ và không có nhãn toà trong Zalo. Gắn hồ sơ rồi chọn lại, hoặc tìm theo tên và chọn thêm. |
| Báo «nơi đã chọn không còn nhắn được nữa» | Nick của nơi đó vừa mất kết nối, vừa bị gỡ, hoặc bạn vừa đổi nick đang xem. Người đó còn dòng ở nick khác thì bấm vào dòng ấy để đổi nick; không còn thì bấm **Bỏ N nơi này** để gửi phần còn lại. |
| Tin **tới chậm**, rải trong vài phút | Đúng cách làm: gửi lần lượt để Zalo không khoá nick. |
| **Phân loại** không có nhãn nào | Nhãn đặt trong app Zalo. Tạo và gắn nhãn ở đó rồi đồng bộ lại. |
| Không thấy **Thêm, sửa mẫu** | Tài khoản thiếu quyền **Quản lý mẫu tin / ZNS**. Bạn vẫn dùng được các mẫu có sẵn. |

## Thử trực tiếp trên sandbox

<SandboxTry account="demo.chunha" app-path="/chat-zalo" app-label="Mở Chat Zalo" fixtures="DEMO chưa nối nick Zalo nên không có người nhận; ảnh trong bài dùng dữ liệu ví dụ." view-only>

Bài này chỉ **xem để biết chỗ**, không nối nick và không gửi tin:

1. Mở **Chat Zalo**, thấy dòng **Chưa nối nick nào** và danh sách trống.
2. Bấm **Gửi hàng loạt**, xem các nút **Theo toà**, **Khách trọ**, **Nhóm sale**, **Phân loại**, ô **Nội dung tin** và dòng **Tôi đã xem lại nội dung**, rồi đóng bằng dấu X.
3. Không bấm **Thêm nick Zalo** vì cần nick Zalo thật.

</SandboxTry>

## Quy trình liên quan

- [Chat Zalo — cuộc chat](/03-quan-ly-van-hanh/chat-zalo/) — nhắn từng người, gắn hồ sơ, lịch sử đã lưu, tự động hoá.
- [Thu tiền tại phòng (điện thoại)](/03-quan-ly-van-hanh/thu-tien-mobile/) — nút **Zalo** trên từng ô phòng để nhắn nhanh cho khách đại diện.
- [Phân quyền](/05-cai-dat/phan-quyen/) — cấp các quyền **Chat Zalo** cho nhân viên.
- [Nhân viên & đội ngũ](/05-cai-dat/nhan-vien-doi-ngu/) — giao phạm vi và tài khoản để nhân viên dùng Chat Zalo.
