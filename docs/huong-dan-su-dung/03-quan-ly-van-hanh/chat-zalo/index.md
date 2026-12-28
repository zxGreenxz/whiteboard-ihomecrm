---
title: "Chat Zalo — cuộc chat"
description: "Nhắn tin với khách, môi giới và nhóm sale qua các nick Zalo đã nối vào CRM: danh sách, cuộc chat, hồ sơ khách, lịch sử đã lưu và tự động hoá, trên điện thoại lẫn máy tính."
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

# Chat Zalo — cuộc chat

Màn **Chat Zalo** đưa tin nhắn Zalo vào thẳng CRM: bạn nhắn với khách trọ, người hỏi phòng, môi giới và nhóm sale mà không phải mở app Zalo. Giao diện này có từ 28/12/2026, thay cho màn ba cột cũ.

- **Trên điện thoại** là ba màn nối nhau: **danh sách**, **cuộc chat**, **hồ sơ khách**. Nút quay lại của máy (hoặc vuốt mép màn) đóng bảng đang mở trước, rồi lùi từng màn một.
- **Trên máy tính** là ba cột cùng hiện: danh sách, cuộc chat, hồ sơ. Màn hẹp thì cột hồ sơ mở bằng nút **Hồ sơ** ở đầu cuộc chat.

CRM không nói chuyện trực tiếp với Zalo. Mỗi **nick Zalo** phải được nối bằng mã QR, và một chương trình chạy nền giữ phiên đăng nhập của nick đó. **Chưa nối nick nào thì danh sách trống.**

::: info Điều kiện tiên quyết
- Quyền **Chat Zalo => Xem** (module `chat_zalo`, action `view`) để mở trang. Không có quyền này thì mục **Chat Zalo** không hiện ở menu và ở màn chính của app điện thoại.
- Quyền **Gửi / soạn tin nhắn** (`send`) để nhắn tin, thả cảm xúc, thu hồi, gắn hồ sơ và gửi hàng loạt. Chỉ có quyền xem thì chỗ ô soạn ghi rõ «Bạn chỉ được xem cuộc chat này».
- Quyền **Quản lý mẫu tin / ZNS** (`manage_templates`) để thêm, sửa, xoá mẫu tin; quyền **Bật/tắt luồng tự động hoá** (`manage_automation`) để đổi phần tự động và đánh dấu nhóm sale. Tên quyền theo trang [Phân quyền](/05-cai-dat/phan-quyen/), nhóm **Kênh chat**.
- Nên dùng một **nick Zalo phụ** dành riêng cho CRM. Đây là kênh Zalo cá nhân nên gửi quá nhiều có thể bị Zalo khoá nick; mở cùng nick đó trên Zalo Web ở máy khác có thể làm rớt phần nhận tin.
:::

## Hướng dẫn từng bước

**Bước 1**: Mở **Chat Zalo**. Trên máy tính vào **Kênh chat** => **Chat Zalo**; trên điện thoại chạm ô **Chat Zalo** ở màn chính của app.

![Chat Zalo trên máy tính với dữ liệu ví dụ: danh sách bên trái, cuộc chat ở giữa, hồ sơ khách bên phải](./images/buoc-01-man-hinh.webp)

Đầu danh sách có chữ **Chat Zalo** và ngay dưới là dòng tình trạng các nick, ví dụ «3 nick đang nối». Chấm xanh là các nick đều đang nối, chấm cam là có nick cần xem lại, chấm đỏ là chưa nối được nick nào.

**Bước 2**: Nối nick Zalo. Bấm vào dòng tình trạng nick để mở bảng **Nick Zalo**, rồi bấm **Thêm nick Zalo**. Mã QR hiện ra: trong app Zalo vào **Cá nhân**, bấm hình QR và quét mã. Nối xong bảng tự đóng, danh bạ, nhóm và các tin gần đây bắt đầu được đưa về.

![Bảng Nick Zalo với dữ liệu ví dụ: từng nick kèm tình trạng, nút Quét QR ở nick mất kết nối, nút Thêm nick Zalo](./images/buoc-02-chon-tai-khoan.webp)

::: tip Zalo nằm ngay trên chiếc điện thoại đang cầm?
Bấm **Gửi mã sang máy khác** rồi mở ảnh mã ở máy kia, lấy điện thoại này quét. Mã chỉ dùng được vài phút, hết hạn thì bấm **Mã hết hạn, đổi mã mới**.
:::

Trong bảng **Nick Zalo**:

- **Bỏ chọn** một nick thì tin của nick đó tạm ẩn khỏi danh sách. Bấm **Xem cả N nick** để hiện lại.
- Nút **ba chấm** cạnh từng nick có **Đồng bộ nhóm và nhãn**, **Giao cho quản lý**, **Chỉ xem nick này**, **Quét QR để nối lại**, **Gỡ nick này**. Bạn chỉ thấy những việc mình có quyền làm. Gỡ nick thì cả công ty thôi nhắn bằng nick đó, tin cũ vẫn còn.
- Khi một nick mất kết nối, băng báo hiện ngay trên danh sách và trong cuộc chat của nick đó, bấm **Quét lại** là ra mã.

**Bước 3**: Tìm và mở cuộc chat.

- **Thẻ nhỏ cuối tên** cho biết phòng và toà, ví dụ `302 - 32PVC`. Khách đã gắn hồ sơ thì thẻ ghi phòng trong hợp đồng đang còn hiệu lực. Chưa gắn thì thẻ ghi toà theo nhãn trong Zalo, kèm số phòng khi tên gợi nhớ ghi đúng toà đó, ví dụ `Hoa - 302 - 32PVC`. Nhóm sale và môi giới mang thẻ **Sale**.
- Ô tìm nhận **tên, số phòng, toà, số điện thoại**. Gõ `302 32PVC` hay `32pvc 302` đều ra cùng một người, không cần gõ dấu.
- Nút lọc: **Tất cả**, **Chưa đọc**, **Khách trọ**, **Nhóm sale**, **Danh bạ** (xếp theo tên, có cả người chưa nhắn lần nào) và **Phân loại** (nhãn đặt trong Zalo, cùng mục **Khách hỏi phòng**). Mỗi lúc chỉ một cách lọc; đổi cách lọc thì chữ đang tìm được xoá.
- Mở một cuộc chat là đánh dấu đã đọc và báo «đã xem» sang Zalo. Trên máy tính, cuộc chat đầu danh sách mở sẵn nhưng chưa báo đã xem cho tới khi bạn bấm vào.
- **Giữ tay** vào một dòng (máy tính: chuột phải hoặc nút ba chấm) để **Ghim lên đầu**, **Tắt thông báo**, **Đánh dấu chưa đọc**, **Gắn hồ sơ khách**; nhóm thì có **Đánh dấu nhóm sale**.

Muốn nhắn cho người chưa có trong danh sách, bấm **Soạn tin mới** (hình bút), gõ số điện thoại và chọn nick để nhắn. Số đó đã có cuộc chat thì mở luôn, chưa có thì bấm **Tìm trên Zalo**.

**Bước 4**: Nhắn tin. Gõ vào ô soạn rồi bấm nút gửi. Trên máy tính **Enter** để gửi, **Shift + Enter** để xuống dòng; trên điện thoại phím xuống dòng của bàn phím chỉ xuống dòng, không gửi.

- Hàng nút **Gửi thêm**: **Mẫu tin**, **Ảnh**, **Chụp** (mở máy ảnh, chỉ trên điện thoại), **Tệp**, **Ghi âm**, sticker và biểu tượng cảm xúc. Mỗi lần gửi tối đa 12 ảnh, mỗi tệp tối đa 25 MB. Máy tính kéo thả hoặc dán ảnh vào cuộc chat cũng được. Vừa có ảnh vừa đang trả lời hoặc nhắc tên ai thì chữ đi sau ảnh, thành một tin riêng.
- Gõ `/` ở đầu ô soạn để chọn nhanh **mẫu tin**; trong nhóm gõ `@` để **nhắc tên** từng người hoặc cả nhóm.
- Chữ đang gõ dở ở lại với đúng cuộc chat đó khi bạn mở cuộc khác, và mất khi rời trang.
- Dưới tin của bạn có dòng **Đang gửi**, **Đã gửi** hoặc **Đã xem**. Tin lỗi ghi **Chưa gửi được** kèm nút **Gửi lại**.

::: warning «Chưa rõ tin này đã gửi chưa»
Mạng rớt đúng lúc gửi thì CRM không biết tin đã đi hay chưa. Mở Zalo xem lại cuộc chat trước, đừng gửi ngay lần nữa kẻo khách nhận hai lần.
:::

**Bước 5**: Việc với từng tin. **Giữ tay** vào tin (máy tính: rê chuột hoặc chuột phải) để thả cảm xúc, **Trả lời**, **Chép chữ**, **Lưu về máy** (ảnh, video, tệp), **Gửi cho người khác**, **Thu hồi ở cả hai phía** (chỉ tin của bạn) và **Xoá ở phía bạn**. Tin còn ghi **Đang gửi** thì chưa thu hồi hay xoá được, chờ gửi xong đã.

- **Gửi cho người khác** đưa tin hoặc ảnh sang nhiều cuộc chat, tối đa 100 nơi một lần, xem lại rồi mới gửi. Mỗi lần mở là chọn người lại từ đầu.
- Chạm vào ảnh hay video để xem lớn; nhiều ảnh thì lướt qua từng tấm.
- **Tìm tin** ở đầu cuộc chat (điện thoại: nút ba chấm => **Tìm trong cuộc chat**) tìm chữ trong các tin đang mở và nhảy tới từng chỗ khớp.

**Bước 6**: Xem và gắn hồ sơ khách. Chạm vào tên ở đầu cuộc chat để mở **Hồ sơ khách**: gọi điện, chép số, phòng, giá thuê, hợp đồng, công tắc **Ghim lên đầu**, **Tắt thông báo** và **Sale, môi giới**.

Chưa có hồ sơ thì bấm **Gắn hồ sơ**, tìm khách theo tên, số điện thoại hoặc số phòng rồi bấm **Gắn**. Khách có cùng số điện thoại được gợi ý sẵn. Gắn nhầm thì mở lại, bấm **Tháo**; hồ sơ khách trong CRM vẫn còn nguyên. Phòng và hợp đồng luôn lấy từ hợp đồng đang còn hiệu lực, nên khách dời phòng hay trả phòng thì hồ sơ tự đổi theo. Thẻ phòng trong danh sách đổi sau, chậm nhất khoảng 10 phút.

CRM cũng tự gắn khi số điện thoại Zalo khớp với khách trong công ty, và dò lại mỗi lần nick đăng nhập. Vì vậy cuộc chat bạn đã tháo có thể được gắn lại khi số điện thoại vẫn trùng. Gắn nhầm do hồ sơ khách ghi sai số thì sửa số ở hồ sơ đó.

**Bước 7**: Xem **Lịch sử đã lưu**. Mở từ nút **Lịch sử** ở đầu cuộc chat hoặc trong hồ sơ. Đây là các tin CRM còn giữ, chỉ để xem; chọn ngày ở ô **Đến ngày** hoặc bấm **Cũ hơn**, **Mới hơn**. Với **nhóm**, đầu cuộc chat còn có **Tải thêm tin cũ** để xin Zalo gửi về tin cũ hơn, chờ vài giây mới thấy.

**Bước 8**: Gửi một tin cho nhiều người bằng **Gửi hàng loạt**: máy tính có nút ở đầu danh sách, điện thoại bấm nút ba chấm **Thêm** trên danh sách. Cách chọn người và soạn tin ở trang [Chat Zalo — gửi hàng loạt, mẫu tin](/03-quan-ly-van-hanh/zalo-mau-tin/).

## Tự động hoá

Máy tính: cột bên phải, mục **Tự động hoá**. Điện thoại: nút ba chấm **Thêm** trên danh sách => **Tự động hoá**. Có hai công tắc, dưới mỗi công tắc ghi rõ đang chạy, đang tắt hay còn thiếu gì và lượt tới lúc nào.

Các phần cài đặt: **Lịch gửi**, **Người nhận**, **Nội dung tin**, **Giữ an toàn**, **Tự động trả lời**, **Nhật ký**. Sửa xong phải bấm **Lưu** (điện thoại: **Lưu thay đổi**); thoát khi chưa lưu thì màn hình hỏi lại.

### Gửi phòng trống cho sale

Máy gửi danh sách phòng trống tới các nhóm và môi giới bạn chọn, theo giờ và theo kiểu của từng ngày:

| Kiểu | Máy gửi gì |
|---|---|
| **Gọn** | Lời mở đầu kèm link, và ảnh bảng danh sách phòng |
| **Đầy đủ** | Như trên, thêm từng phòng kèm ảnh |
| **Nghỉ** | Không gửi theo giờ trong ngày đó |

Ba công tắc ở **Tự điều chỉnh**:

- **Có phòng mới thì gửi Đầy đủ**, kể cả ngày đang để Gọn.
- **Không có gì mới thì bỏ lượt**, để nhóm khỏi nhận lại đúng danh sách cũ.
- **Phòng vừa trống thì gửi thêm**: gom các phòng vừa trống trong ít phút vào một tin.

::: warning Ai nhận tin: phải tự chọn, máy không đoán
Mục **Người nhận** chỉ hiện **nhóm Zalo** và người đã bật **Sale, môi giới** trong hồ sơ. **Mỗi nick chọn riêng**: công ty có nhiều nick thì chọn nick ở đầu mục, số cạnh tên nick là số nơi nick đó đang gửi. Nơi nào nick khác đang gửi rồi thì ghi «Đã chọn qua nick …» và không chọn thêm được, để nhóm khỏi nhận hai lần; muốn đổi thì bỏ chọn ở nick kia, lưu, rồi chọn ở nick này. Nhóm có thể giới hạn chỉ nhận phòng của một toà; nhóm đó luôn nhận từng phòng kèm ảnh, gửi đủ rồi mới gửi câu liên hệ có `@all`; lượt nào còn sót phòng hay ảnh thì không có `@all`.
:::

Mục **Nội dung tin** cho xem trước đúng tin sale sẽ thấy, với một phòng ví dụ.

### Trả lời khi sale hỏi phòng

Người đã đánh dấu **Sale, môi giới** nhắn tin có từ trong ô **Thấy từ này thì trả lời** thì máy trả lời ngay bằng lời chào và danh sách phòng trống mới nhất.

- Khách thuê nhắn thì máy im lặng.
- Tin có từ trong ô **Thấy từ này thì im lặng** (tiền, cọc, hợp đồng, khiếu nại) thì máy không trả lời, để bạn tự trả lời.
- Trả lời một người rồi thì nghỉ một lúc mới trả lời tiếp người đó, và mỗi ngày có mức nhiều nhất.

### Giữ an toàn

Khoảng giờ được gửi, thời gian nghỉ giữa hai nhóm và giữa hai phòng, số phòng gửi chi tiết mỗi lượt, số tin nhiều nhất mỗi ngày. Nới các số này thì tin đi nhanh hơn nhưng nick dễ bị Zalo khoá hơn.

### Dừng hết tin tự động

Nút đỏ **Dừng hết tin tự động** luôn hiện, kể cả khi hai công tắc đang tắt.

::: warning Vì sao gạt công tắc là chưa đủ
Tới lượt, máy xếp cả đợt tin vào hàng chờ và gửi dần trong nhiều phút. Tắt công tắc chỉ ngăn **lượt sau**, đợt đang gửi vẫn đi tiếp. Muốn chặn ngay thì bấm **Dừng hết tin tự động**.
:::

Bấm nút này thì tin đang chờ bị huỷ và cả hai công tắc tắt đi, cho mọi nick của công ty. Tin bạn tự nhắn vẫn đi bình thường. Tin nào đang gửi dở thì vẫn đi. Tin đã huỷ không lấy lại được; muốn gửi thì bật công tắc rồi chờ lượt sau.

### Nhật ký

Mỗi lượt gửi, bỏ lượt hay lỗi đều ghi ở đây kèm lý do. Đang bật mà mấy ngày liền không có dòng nào thì xem lại kết nối của nick Zalo: nick rớt phiên thì phần tự động ngừng mà không có thông báo nào khác.

## Các tính năng khác trên màn hình

| Nút / Khu vực | Công dụng |
| --- | --- |
| Dòng tình trạng nick dưới chữ **Chat Zalo** | Mở bảng **Nick Zalo**: chọn nick để xem, nối thêm, nối lại, đồng bộ nhóm, gỡ nick. |
| Nút **ba chấm** trên danh sách (điện thoại) | **Gửi hàng loạt**, **Tự động hoá**, **Quản lý mẫu tin**. |
| Nút **Gọi** trong cuộc chat | Gọi điện thoại theo số trên Zalo, không có thì số trong hồ sơ khách. |
| **Gửi phòng trống** trong hồ sơ môi giới và nhóm sale | Viết sẵn lời nhắn kèm link phòng trống vào ô soạn để bạn xem lại rồi gửi. Nút chỉ hiện khi đã đặt link ở **Tự động hoá => Nội dung tin**. |
| Vạch **N tin chưa đọc** và nút **Xuống tin mới nhất** | Cho biết phần chưa đọc bắt đầu từ đâu, và về nhanh tin cuối khi đang xem tin cũ. |

## Tình huống & lỗi thường gặp

| Tình huống | Cách xử lý |
| --- | --- |
| Danh sách **trống** | Chưa nối nick Zalo nào, hoặc đang bỏ chọn hết các nick. Bấm dòng tình trạng nick để xem. |
| Băng đỏ **Zalo mất kết nối** | Chương trình giữ phiên Zalo đã dừng: tin mới chưa về, tin bạn gửi nằm chờ và tự đi khi nối lại, nên đừng gửi thêm lần nữa. Báo người quản trị Zalo của công ty. |
| Băng vàng **… cần quét mã lại** | Riêng nick đó rớt phiên. Bấm **Quét lại** và quét mã bằng điện thoại giữ nick. |
| Tin đứng mãi ở **Đang gửi** | Nick mất kết nối hoặc chương trình nền đang bận. Xem băng báo ở đầu cuộc chat rồi nối lại nick. Tin vẫn nằm chờ và tự đi khi nick nối lại, nên đừng gửi thêm lần nữa. |
| Bấm **Khách trọ** mà thiếu người, hoặc không thấy thẻ phòng | Chỉ hiện khách đã gắn hồ sơ có hợp đồng còn hiệu lực, hoặc người có **đúng một nhãn** trong Zalo và nhãn đó trùng tên toà. Mở hồ sơ rồi bấm **Gắn hồ sơ**, hoặc sửa nhãn trong app Zalo rồi đồng bộ lại. Nhãn chỉ đọc được khi nick đã giao cho người quản lý toà đó. |
| Người đã trả phòng **vẫn nằm trong Khách trọ** | Người đó còn mang nhãn toà trong Zalo. Bỏ nhãn trong app Zalo rồi đồng bộ lại. |
| Nhóm Zalo vừa lập **chưa thấy trong CRM** | Mở bảng **Nick Zalo**, bấm ba chấm cạnh nick, chọn **Đồng bộ nhóm và nhãn**. |
| Không thấy **Thu hồi** ở một tin | Chỉ thu hồi được tin do bạn gửi và đã gửi xong. |
| Bật **Tự động hoá** mà không thấy tin đi | Xem dòng chữ dưới công tắc và mục **Nhật ký**: chưa chọn người nhận, danh sách không đổi, ngoài giờ được gửi, hoặc nick mất kết nối. |
| **Trả lời khi sale hỏi phòng** im lặng với một người | Xem người đó đã bật **Sale, môi giới** chưa, tin có từ khoá không, có nhắc tới tiền, cọc, hợp đồng không. |
| Điện thoại **không báo** khi có tin Zalo mới | CRM chưa báo tin Zalo ra điện thoại hay trình duyệt. Mở màn **Chat Zalo** để xem. |

## Thử trực tiếp trên sandbox

<SandboxTry account="demo.chunha" app-path="/chat-zalo" app-label="Mở màn Chat Zalo" fixtures="DEMO chưa nối nick Zalo nào nên danh sách trống; ảnh trong bài dùng dữ liệu ví dụ." view-only>

Đây là bài **chỉ xem giao diện**, DEMO chưa nối nick Zalo nên danh sách trống. Bạn nên nhìn thấy:

- Chữ **Chat Zalo** kèm dòng **Chưa nối nick nào**; bấm vào để thấy bảng **Nick Zalo** với nút **Thêm nick Zalo**. **Không bấm** nút này.
- Ô tìm, các nút lọc, nút **Gửi hàng loạt** và **Soạn tin mới**.
- Danh sách ghi **Chưa có trò chuyện nào**.

Mục tiêu: biết chỗ của từng phần để khi nối nick thật là dùng được ngay.

</SandboxTry>

## Quy trình liên quan

- [Chat Zalo — gửi hàng loạt, mẫu tin](/03-quan-ly-van-hanh/zalo-mau-tin/) — chọn người theo toà, theo nhãn và mẫu tin dùng chung.
- [Sale phòng](/03-quan-ly-van-hanh/sale-phong/) — nơi quản lý phòng trống mà phần tự động gửi đi.
- [Thông báo](/02-theo-doi-nhanh/thong-bao/) — các việc CRM báo ra điện thoại (chưa gồm tin Zalo mới).
- [Phân quyền](/05-cai-dat/phan-quyen/) — cấp các quyền **Chat Zalo** cho nhân viên.
