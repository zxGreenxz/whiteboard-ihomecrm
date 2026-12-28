---
title: "Sale Phòng (đăng phòng cho thuê)"
description: "Trang quản trị Sale Phòng: tạo và thu hồi link chia sẻ trang phòng trống công khai, cài đặt hiển thị, ảnh và thông tin sale, khách nhờ sale, sơ đồ toà nhà kéo-thả và thống kê truy cập kèm nhật ký lỗi."
routes: ["/sale-phong"]
permissions: [{module: sale_phong, action: view}]
viewport: desktop
audience: [chu-nha, quan-ly-toa, ke-toan]
captured:
  date: "2026-10-07"
  commit: "81c5a3cdf03740321061db919a40991c772bd4b4"
  account: demo.chunha
status: published
---

# Sale Phòng (đăng phòng cho thuê)

Màn **Sale Phòng** là nơi bạn vận hành trang phòng trống công khai — một trang web mà **khách xem không cần đăng nhập**. Bạn tạo **link chia sẻ** để gửi cho sale/khách, chỉnh **cách hiển thị** (số ngày báo "sắp trống", hotline, chính sách sale trên ảnh danh sách phòng trống), đăng **ảnh và thông tin sale** cho từng phòng/toà, đăng lại **phòng khách nhờ sale**, vẽ **sơ đồ tầng** bằng kéo-thả và xem **thống kê** người xem đã bấm gì. Trang công khai luôn hiển thị **đúng phòng đang trống tại thời điểm hiện tại** vì hệ thống suy trạng thái từ hợp đồng thật, giữ chỗ và lịch dọn/sửa phòng, không phụ thuộc bạn có nhớ cập nhật hay không.

::: info Điều kiện tiên quyết
- Quyền **Sale Phòng => Xem** (module `sale_phong`, action `view`) để mở màn.
- Tab **Cập nhật phòng** luôn hiện; sửa được gì ở từng phòng (giá, ảnh, lock, cọc, pass) do quyền của bạn ở toà đó quyết định. Sáu tab còn lại mỗi tab cần một quyền chi tiết riêng: **Link chia sẻ** (`manage_tokens`), **Cài đặt hiển thị** (`manage_settings`), **Thông tin sale** (`manage_images`), **Khách nhờ sale** (`manage_pass_listings`), **Sơ đồ tòa nhà** (`edit_floor_plan`), **Thống kê** (`view_analytics`). Thiếu quyền nào thì ẩn tab đó.
- Đã có **toà nhà** và **phòng** trong hệ thống. Trang công khai chỉ hiện toà có ít nhất một phòng **trống / sắp trống / khách nhờ sale**.
- Là nhân viên, bạn chỉ thao tác trên các toà được gán phạm vi cho mình.
:::

## Hướng dẫn từng bước

**Bước 1**: Tại menu bên trái, vào **Danh mục dữ liệu** => **Sale Phòng**. Màn mở ra với **7 tab**: **Cập nhật phòng**, **Link chia sẻ**, **Cài đặt hiển thị**, **Thông tin sale**, **Khách nhờ sale**, **Sơ đồ tòa nhà** và **Thống kê**. Bạn chỉ thấy những tab mà mình có quyền (tab **Cập nhật phòng** luôn có).

Tab **Cập nhật phòng** liệt kê mọi phòng trong phạm vi được giao để sửa nhanh:

- Ô **Tìm tòa hoặc phòng** tìm theo từng từ, không cần đúng thứ tự: gõ `111PVC · 101` (chép từ nhãn phòng) hay `101 111pvc` đều ra cùng phòng; không cần gõ dấu.
- Ô **Giá niêm yết** nhận cả kiểu có dấu chấm như `4.250.000`; chỉ đổi cách viết (`4250000` thành `4.250.000`) không tính là sửa giá. Giá 0 đ, dưới 500.000 đ hoặc trên 100.000.000 đ/tháng hiện dòng cảnh báo màu cam để bạn kiểm lại số 0 — vẫn lưu được nếu đúng ý.
- Nút **Báo pass** và **Báo sắp trống** chỉ hiện ở phòng đang có khách (đã thuê, sắp trống, khách pass). Phòng trống, phòng đang **Lock tạm** và phòng đang giữ cho khách sang nhượng không có các nút này.
- Trên điện thoại, danh sách mở sẵn bộ lọc **Còn chào được** (mọi phòng trừ phòng đã thuê / giữ chỗ — vẫn gồm phòng đang lock, khách pass, chờ khách sang nhượng). Dòng **Đang ẩn N phòng đã thuê / giữ chỗ** cho biết số phòng bị ẩn, bấm **Hiện cả phòng đã thuê** để xem. Ô tìm nằm trên cùng; gõ tên phòng thì tìm trên mọi tình trạng (ví dụ gõ `101` để **Báo sắp trống** phòng đang có khách). Chọn toà và tình trạng khác ở nút **Bộ lọc** (chạm để mở/thu gọn).
- **Cập nhật nhiều phòng / chính sách** lấy đúng các phòng đang hiện trong danh sách; nếu bộ lọc đang ẩn phòng đã thuê, khung lô ghi rõ số phòng không nằm trong lô.

![Màn Sale Phòng, tab Link chia sẻ: DEMO chưa có link nào, nút Tạo link mới ở góc phải](./images/buoc-01-man-hinh.webp)

**Bước 2**: Tạo link chia sẻ — ở tab **Link chia sẻ**, ấn **Tạo link mới**. Hộp **Tạo link chia sẻ mới** cho nhập **Nhãn (tuỳ chọn)** gợi nhớ (ví dụ "Gửi sale khu Gò Vấp"), rồi ấn **Tạo link**. Hệ thống sinh một **mã token ngẫu nhiên**, copy sẵn vào clipboard và tạo đường dẫn dạng `https://ptcrm.vercel.app/r/<token>`. Mã này **không chứa thông tin của bạn** nên chia sẻ an toàn. Mỗi link hiển thị **tất cả toà** của bạn đang có phòng trống.

**Bước 3**: Bảng link có các cột nhãn, **Trạng thái** (**Đang hoạt động** / **Đã thu hồi**), **Ngày tạo** và **Thao tác**: **Copy link**, **Mở link** (xem đúng những gì khách sẽ thấy), **Đổi nhãn**, **Thu hồi** (hoặc **Khôi phục** với link đã thu hồi) và **Xoá**. Dán link vào Zalo/Facebook/tin nhắn để gửi cho khách hoặc cộng tác viên sale.

::: warning Thu hồi khác Xoá
**Thu hồi** một link làm nó ngừng hoạt động ngay (khách mở sẽ thấy "Liên kết không hợp lệ hoặc đã hết hạn"), nhưng bạn có thể **Khôi phục** lại sau. **Xoá** thì mất hẳn, không lấy lại được. Nếu chỉ muốn tạm ngưng một chiến dịch sale, hãy **Thu hồi** thay vì Xoá.
:::

**Bước 4**: Chỉnh cách hiển thị — sang tab **Cài đặt hiển thị** (khối **Cài đặt hiển thị trang "Phòng trống"**, áp chung cho mọi link của tài khoản):

- **Số ngày báo "sắp trống"** (mặc định 30): phòng có hợp đồng còn hiệu lực sẽ hết hạn trong vòng số ngày này được đánh dấu **Sắp trống** trên trang công khai.
- Công tắc **Hiển thị phòng đã thuê (trên sơ đồ)**: hiện chỉ lưu cấu hình cho lần cập nhật sau — trang công khai luôn vẽ phòng đã thuê (làm mờ) để giữ đủ sơ đồ tầng.
- **Bảng phòng trống — điền như Excel**: bảng có bố cục y như ảnh **Danh sách phòng trống** (nút **DS TỔNG** trên link và tin gửi Zalo). Ô nền trắng viền đứt là ô điền:
  - **Hotline chung cho tất cả nhà** (ô đỏ góc trên trái): chọn số in ở dòng **LIÊN HỆ ADMIN ĐỂ MỞ CỬA** và cho nút **Gọi / Zalo**; để **Mặc định (hotline đầu tiên)** thì lấy hotline đang bật tạo sớm nhất. Chưa có số thì bấm **Thêm / sửa số hotline**.
  - **Chính sách sale chung** (khối trên đầu): mỗi dòng một ý — tự ghi cả giá điện, nước, phí dịch vụ, nội quy; ảnh in đúng các dòng này.
  - **SĐT riêng** trong ô địa chỉ của từng nhà: chỉ điền khi nhà đó dùng số khác hotline — ảnh sẽ in số này kèm icon điện thoại trong ô địa chỉ. Để trống là dùng hotline chung.
  - **Chính sách sale** từng phòng đang trống: in chữ đỏ ở cột **CHÍNH SÁCH SALE** và hiện trên trang link cho sale. Trang này tách ô làm hai: ưu đãi của khách hiện thành dòng xanh; câu có chữ **thưởng**, **hoa hồng**, **sale**, cùng các mức tiền gõ tiếp ngay sau, hiện ở **Phần của sale** và không vào tin gửi khách. Muốn ưu đãi có trong tin gửi khách thì gõ đúng kiểu "Giảm còn 3Tr2 cho HĐ tới 30/6"; ưu đãi kiểu khác (giảm, tặng, miễn phí…) chỉ vào tin khi cả ô không nhắc thưởng sale. Có gõ thêm điều kiện (ví dụ "cọc 2 tháng", "áp dụng HĐ 12 tháng") thì tin không ghi ưu đãi nào, để khỏi hứa thiếu với khách; trang nhắc sale tự ghi thêm.
  - **Giá**, **Loại phòng**, **Nội thất** từng phòng: lưu là sửa thẳng dữ liệu phòng (cùng chỗ với màn sửa phòng). Ô **Loại phòng** gõ như ảnh in, ví dụ `Phòng 20m², ban công` — phần `Phòng 20m²` thành diện tích, phần còn lại thành loại phòng; không có cụm `Phòng …m²` thì diện tích giữ nguyên. Ô **Nội thất** phân cách bằng dấu phẩy; để trống thì ảnh in mô tả phòng (hiện mờ trong ô). Phòng **khách pass** lấy giá khách đặt, sửa ở tab **Khách nhờ sale**.
  - **Tình trạng** từng phòng: để trống thì tự tính theo hợp đồng (**TRỐNG SẴN**, **1/8 TRỐNG**…); gõ chữ thì ảnh in đúng chữ đó (viết hoa). Chữ gõ tay chỉ còn hiệu lực khi tình trạng tự tính vẫn như lúc gõ: khách vào/ra hay giữ chỗ cọc thì chữ tự xoá; gia hạn hay đổi ngày trả phòng, bật/tắt tin pass, phòng sửa xong… thì chữ cũ tự ẩn — ảnh quay về chữ tự tính. Chỉ ảnh và bảng dùng chữ này; trang công khai vẫn hiện trạng thái tự tính.
  - Địa chỉ trong ảnh tự rút tới phường (phường đánh số giữ thêm quận), bỏ thành phố; loại thang in cùng dòng kèm icon.

Ấn **Tải ảnh xem trước** để tải ảnh theo đúng nội dung đang nhập (chưa cần lưu). Ấn **Lưu cài đặt** để lưu tất cả.

Trên điện thoại (màn **Quản lý** => **Cài đặt hiển thị**), bảng này là danh sách thẻ theo từng nhà: nút điện thoại ở mỗi nhà đặt **SĐT riêng**; mỗi phòng có giá (**chạm 2 lần** để sửa) và 4 tab **Chính sách / Loại phòng / Nội thất / Tình trạng** (chấm xanh là tab đã điền). Nút sao chép cạnh ô chính sách chép chính sách sang các phòng khác — mặc định bổ sung xuống dòng dưới, bật **Thay thế chính sách cũ** thì ghi đè. Số ngày "sắp trống", hotline chung, chính sách chung và công tắc phòng đã thuê nằm sau **nút bánh răng** trên thanh tiêu đề.

![Tab Cài đặt hiển thị: Số ngày báo sắp trống, Hotline hiển thị, công tắc Hiển thị phòng đã thuê và nút Lưu cài đặt](./images/buoc-02-cai-dat-hien-thi.webp)

**Bước 5**: Đăng ảnh và thông tin sale — sang tab **Thông tin sale**, gồm hai khối:

- **Thông tin toà nhà**: chọn **Toà nhà**, nhập **Liên hệ quản lý toà** (**Người liên hệ**, **Số điện thoại**) và **Ảnh toà nhà** — hiển thị ở đầu mỗi toà trên trang công khai.
- **Thông tin phòng**: chọn **Phòng** (sau khi đã chọn toà ở khối trên), nhập **Nội thất** dạng thẻ (ví dụ Máy lạnh, Tủ lạnh, Giường) và **Ảnh phòng** (thêm nhiều ảnh PNG, JPG hoặc WEBP — ảnh lưu từ Zalo, Android thường là WEBP; sắp thứ tự, **Đặt làm ảnh bìa**). Mục **Đồng bộ ảnh sang phòng tương tự** cho chọn các phòng cùng mẫu để dùng chung bộ ảnh — nội thất vẫn giữ riêng từng phòng.

![Tab Thông tin sale: khối Thông tin toà nhà và Thông tin phòng, chờ chọn toà](./images/buoc-03-thong-tin-sale.webp)

**Bước 6**: Vẽ sơ đồ tầng — sang tab **Sơ đồ tòa nhà**. Chọn **Toà nhà** và **Tầng**, rồi **kéo-thả** vị trí từng phòng, thang máy/cầu thang, hành lang cho khớp thực tế. Thanh công cụ có công tắc **Bắt lưới**, nút **Tự sắp xếp**, **Hoàn tác** và **Lưu sơ đồ**. Nhân viên mở **Phòng trống** trên điện thoại, chế độ **Sơ đồ**, sẽ thấy đúng bố trí bạn đã vẽ; phòng chưa đặt vị trí thì hệ thống tự xếp tạm. Link công khai chỉ xếp phòng theo tầng, không dùng bố trí này.

- **Lưu sơ đồ** chỉ ghi các tầng bạn đã sửa (thanh công cụ ghi **Chưa lưu: tầng …**); tầng bạn chỉ mở xem giữ nguyên bản trên máy chủ.
- Còn tầng chưa lưu mà đổi toà, đổi tab hoặc đóng/tải lại trang thì màn hỏi trước khi bỏ thay đổi.
- Người khác đã lưu đúng tầng bạn đang sửa sau lúc bạn mở toà: màn báo **Đã có người sửa sơ đồ tầng …**, không ghi đè. Bấm **Tải bản mới nhất** để xem bản của họ rồi sửa lại. Người khác lưu tầng khác thì hai bên không mất việc của nhau.

![Tab Sơ đồ tòa nhà: ô chọn Toà nhà, Tầng và các nút Bắt lưới, Tự sắp xếp, Hoàn tác, Lưu sơ đồ](./images/buoc-04-so-do.webp)

**Bước 7**: Đo hiệu quả — sang tab **Thống kê**. Thanh lọc trên cùng gồm **Khoảng thời gian** (mặc định 30 ngày gần nhất), **Link chia sẻ**, **Toà nhà** và công tắc **Loại trừ lượt xem nội bộ**. Bên dưới là 5 tab con:

- **Tổng quan**: 8 thẻ số — Lượt xem trang, Thời gian xem TB, Lượt mở chi tiết phòng, Lượt hiển thị phòng, Lượt bấm liên hệ (gọi / Zalo), Phòng quan tâm (lưu), Số phòng được xem, Số lỗi phát sinh — và biểu đồ **Lưu lượng theo ngày**.
- **Phòng được xem nhiều**, **Theo thời gian**, **Theo link**.
- **Lỗi**: nhật ký lỗi của trang công khai, lọc theo **Lỗi ứng dụng** / **Ngoài app** / **Tất cả**, xem dạng **Nhóm lỗi** (gộp theo loại, xếp theo số lần) hoặc **Dòng thời gian**. Lỗi "Ngoài app" thường do trình duyệt trong ứng dụng Zalo tự chèn script — không phải lỗi của trang.

![Tab Thống kê, tab con Tổng quan: thanh lọc khoảng thời gian, link, toà và 8 thẻ số (DEMO đang 0 lượt xem)](./images/buoc-05-thong-ke.webp)

## Các tính năng khác

### Khách nhờ sale (đăng lại phòng đang có khách)

Khi khách đang thuê nhờ công ty **sale / pass phòng** giùm, phòng đó vẫn đang có hợp đồng nên bình thường không lên kênh công khai. Tab **Khách nhờ sale** là lớp đăng riêng cho tình huống này — **không đụng tới trạng thái phòng hay hợp đồng**. Ấn **Thêm phòng pass** để mở form:

- Chọn **Phòng**, hệ thống **tự điền khách đại diện** (tên + SĐT khách); bấm biểu tượng người để chọn khách khác.
- Nhập **Giá pass (đ/tháng)** (bỏ trống thì theo giá phòng), **Ngày trống phòng (tuỳ chọn)**, **Chính sách sale (của khách)** (ví dụ "Giảm khách 500k tháng đầu").
- Bật **Liên hệ quản lý (ẩn SĐT khách)** nếu khách không muốn lộ số: trên trang công khai nút **Gọi** trỏ về quản lý thay vì số khách.
- Công tắc **Hiển thị trên trang công khai** — tắt để tạm ẩn mà không xoá. Ấn **Lưu**.

Bảng liệt kê **Phòng**, **Liên hệ khách**, **Chính sách sale**, **Giá pass**, **Hiển thị** (**Đang hiện** / **Đang ẩn**). Phòng đăng ở đây hiện trên trang công khai với màu riêng (hồng) kèm chính sách và giá pass của khách.

### Trang công khai khách nhìn thấy gì

Xem chi tiết ở trang [Trang phòng trống công khai](/03-quan-ly-van-hanh/trang-phong-trong/): phòng đang chào theo khu vực và khoảng giá, ảnh **DS TỔNG**, từng phòng với các nút **Tải ảnh / Chép tin / Gọi / Chỉ đường / Gửi giấy cọc**. Riêng nút **Tạo cọc** chỉ hiện khi **người mở đang đăng nhập và có quyền** **Đặt cọc => Tạo phiếu cọc** (`deposits.create`) ở đúng toà đó, và nút **Lock tạm** chỉ hiện khi có quyền **Lock tạm phòng** (`lock_room`) — khách vãng lai không bao giờ thấy.

### Lock tạm phòng

Quyền **Lock tạm phòng** (`sale_phong.lock_room`, nhóm Sale Phòng) mặc định chỉ vai Chủ sở hữu tổ chức có; chủ tự gán cho người cần trong [Phân quyền](/05-cai-dat/phan-quyen/). Người có quyền mở thẻ phòng đang **Trống** / **Sắp trống** trong danh sách phòng trống của app (bản điện thoại `/sale-phong`, hoặc link `/r/...` khi đã đăng nhập), ấn **Lock tạm**, chọn 6, 12 hoặc 24 giờ (mặc định 24) và ghi chú tuỳ chọn. Không tạo phiếu, không thu tiền, không cần khách.

- Phòng biến khỏi link công khai, ảnh **Danh sách phòng trống** và tin Zalo ngay; trong app nhân viên vẫn thấy phòng với nhãn **Đã chốt tạm · còn X giờ · bởi …**.
- Hết giờ mà chưa ai tạo phiếu cọc thì phòng tự hiện lại, không cần ai bấm. Phòng hiện lại được coi như phòng mới với worker gửi tin Zalo phòng trống.
- Gỡ lock sớm: người đã lock (còn quyền) hoặc người có quyền tạo cọc ở toà đó, có bước xác nhận. Quản lý tạo phiếu cọc cho phòng đang lock thì lock tự gỡ trong cùng lần lưu (xem [Đặt cọc](/03-quan-ly-van-hanh/dat-coc/)).

### Phòng chờ khách sang nhượng

Khi khách cũ trả phòng trước hạn theo trường hợp **Nhờ sale tìm khách sang phòng** hoặc **Tự tìm khách sang phòng** (xem [Gia hạn, chuyển phòng & sang nhượng phòng](/03-quan-ly-van-hanh/gia-han-chuyen-phong/)), phòng được giữ **3 ngày** cho khách nhận: không được chào trên link công khai, bot và Hermes. Trong app, nhân viên đăng nhập vẫn thấy phòng với nhãn **Chờ khách Sang/Nhượng phòng** kèm khách cũ (tên và số hợp đồng), trường hợp (kèm tên sale), người ghi và giờ **giữ đến**. Người khác vẫn nhận cọc hoặc tạo hợp đồng cho phòng này được.

- **Mở bán lại**: rao phòng ngay (khi khách nhận huỷ). Hộp xác nhận nhắc rằng hợp đồng mới tạo sau đó **không tự nối** với hồ sơ trả phòng cũ; lý do là tuỳ chọn.
- **Giữ tiếp**: giữ phòng thêm 1 đến 7 ngày (mặc định 3), tính từ lúc bấm.
- Hết hạn giữ: phòng tự rao lại, thẻ phòng ghi "Hết hạn giữ cho khách sang nhượng" và chỉ còn **Giữ tiếp**; hồ sơ trả phòng vẫn chờ hợp đồng khách nhận.
- Hai nút này chỉ hiện với người có quyền **Thanh lý hợp đồng** ở toà đó (`contracts.terminate`).

### Phiên bản điện thoại

Mở `/sale-phong` trên điện thoại, màn chuyển sang bản mobile: xem nhanh **phòng trống của chính bạn** (không cần link) và chế độ **Quản lý** với các chức năng như bản máy tính, cùng ràng buộc quyền.

## Tình huống & lỗi thường gặp

| Tình huống | Cách xử lý |
| --- | --- |
| Khách mở link báo **"Liên kết không hợp lệ hoặc đã hết hạn"** | Link đã bị **Thu hồi**, **Xoá** hoặc gõ sai. Vào tab **Link chia sẻ**: nếu link còn trong danh sách ở trạng thái **Đã thu hồi** thì **Khôi phục**, nếu đã xoá thì **Tạo link mới**. |
| Một **toà không lên** trang công khai | Trang chỉ hiện toà có ít nhất một phòng **trống / sắp trống / khách nhờ sale**. Toà đã kín khách sẽ không xuất hiện, trừ khi có phòng đăng ở tab **Khách nhờ sale**. |
| Phòng **còn hợp đồng nhưng vẫn hiện trống** trên trang | Trang suy trạng thái từ **hợp đồng thật**, không từ công tắc phòng. Kiểm tra hợp đồng của phòng còn **hiệu lực** không; nếu hợp đồng đã kết thúc thì phòng đúng là trống. |
| Phòng hiện **"Cần xác nhận ngày trống"** hoặc **"Đang chuẩn bị"** | Khách đã báo trả nhưng ngày trống đã qua mà chưa ghi trả phòng, hoặc phòng đang dọn/sửa. Cập nhật trả phòng ở [hợp đồng](/03-quan-ly-van-hanh/thanh-ly-move-out/) hoặc **Cập nhật dọn/sửa** ở màn [Căn hộ](/03-quan-ly-van-hanh/can-ho-phong/). |
| Ô **Thưởng sale** khách có nhìn thấy không | Không. **Thưởng sale** chỉ hiện cho người đang đăng nhập; khách vãng lai không thấy. **Khuyến mãi** (nếu có) thì hiện cho khách. Nếu ô **Khuyến mãi** ghi lẫn thưởng hay hoa hồng của sale (vd «Giảm còn 3Tr8 cho HĐ tới 31/8 + Thưởng Sale 500K»), tin gửi khách (nút **Chia sẻ** trong app, **Chép tin** trên link) bỏ phần của sale, chỉ giữ giá ưu đãi đọc được: «Hợp đồng tới 31/8 còn 3,8 triệu/tháng». Ưu đãi khác gõ chung ô đó không tự vào tin. Nút **Chia sẻ** báo «Tin gửi khách đã bỏ thưởng sale»; còn ưu đãi chưa vào tin thì báo thêm «ưu đãi còn thiếu bạn tự ghi thêm», bạn đọc ô **Khuyến mãi** trên thẻ phòng rồi tự nhắn cho khách. |
| Phòng trống **biến mất** khỏi link, ảnh và tin Zalo dù chưa có hợp đồng hay cọc | Phòng có thể đang bị **Lock tạm**. Trong app (danh sách phòng trống đăng nhập) phòng vẫn hiện với nhãn **Đã chốt tạm · còn X giờ · bởi …**; hết giờ phòng tự hiện lại, hoặc người đã lock / người có quyền tạo cọc gỡ lock sớm. |
| Phòng **biến khỏi link** và hiện nhãn **Chờ khách Sang/Nhượng phòng** trong app | Phòng đang giữ 3 ngày cho khách sang nhượng. Hết hạn giữ phòng tự rao lại; cần rao ngay thì **Mở bán lại**, cần giữ thêm thì **Giữ tiếp** (cần quyền thanh lý hợp đồng ở toà). |
| Không thấy một số tab | Mỗi tab cần quyền chi tiết riêng (xem Điều kiện tiên quyết). Nhờ quản trị bật quyền `sale_phong.*` tương ứng ở [Phân quyền](/05-cai-dat/phan-quyen/). |
| Tab **Lỗi** có hàng nghìn dòng | Mặc định chỉ xem **Lỗi ứng dụng**. Lỗi **Ngoài app** chủ yếu do trình duyệt trong Zalo chèn script, không cần xử lý. |

## Thử trực tiếp trên sandbox

<SandboxTry account="demo.chunha" app-path="/sale-phong" app-label="Mở màn Sale Phòng" fixtures="Snapshot 07/10/2026: DEMO chưa có link chia sẻ, chưa có phòng khách nhờ sale, thống kê 0 lượt xem." view-only>

Thực hành làm quen các tab, chỉ xem:

1. Lần lượt mở **7 tab**: **Cập nhật phòng**, **Link chia sẻ**, **Cài đặt hiển thị**, **Thông tin sale**, **Khách nhờ sale**, **Sơ đồ tòa nhà**, **Thống kê**.
2. Ở tab **Link chia sẻ**, quan sát dòng "Chưa có link chia sẻ nào" và nút **Tạo link mới** — không tạo link trên tài khoản dùng chung.
3. Ở tab **Sơ đồ tòa nhà**, chọn **DEMO Toà A** và một tầng để xem bố trí, không bấm **Lưu sơ đồ**.
4. Ở tab **Thống kê**, mở tab con **Lỗi** để xem bộ lọc **Lỗi ứng dụng / Ngoài app / Tất cả**.

Kết quả mong đợi: bạn biết mỗi tab dùng để làm gì và không có dữ liệu DEMO nào bị tạo hoặc sửa.

</SandboxTry>

## Quy trình liên quan

- [Trang phòng trống công khai](/03-quan-ly-van-hanh/trang-phong-trong/) — những gì khách thấy khi mở link `/r/<token>`.
- [Hotline](/05-cai-dat/hotline/) — quản lý số điện thoại khách bấm Gọi/Zalo trên trang công khai (chọn ở tab Cài đặt hiển thị).
- [Đặt cọc](/03-quan-ly-van-hanh/dat-coc/) — giữ chỗ và cọc trước hợp đồng; phòng đã giữ chỗ tự biến khỏi danh sách trống trên trang công khai.
- [Căn hộ / Phòng](/03-quan-ly-van-hanh/can-ho-phong/) — nơi nhập giá, trạng thái và theo dõi dọn/sửa phòng.
- [Gia hạn, chuyển phòng & sang nhượng phòng](/03-quan-ly-van-hanh/gia-han-chuyen-phong/) — luồng trả phòng trước hạn sinh ra nhãn **Chờ khách Sang/Nhượng phòng**.
- [Toà nhà](/03-quan-ly-van-hanh/toa-nha/) — thông tin toà và địa chỉ dùng cho trang công khai.
- [Phân quyền](/05-cai-dat/phan-quyen/) — bật các quyền chi tiết `sale_phong.*` cho từng tab và quyền tạo cọc nhanh.
- [Chat Zalo](/03-quan-ly-van-hanh/chat-zalo/) — kênh trả lời khách nhắn tới từ trang phòng trống.
