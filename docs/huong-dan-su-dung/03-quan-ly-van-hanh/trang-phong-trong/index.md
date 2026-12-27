---
title: "Trang phòng trống công khai (link cho sale)"
description: "Chia sẻ một liên kết /r/:token để sale và khách xem phòng đang chào, tải cả bộ ảnh, chép tin gửi khách, mở ảnh DS TỔNG và gửi giấy cọc — không cần đăng nhập; nhân viên đã đăng nhập có quyền thì tạo cọc hoặc Lock tạm ngay trên trang."
routes: ["/r/:token", "/phongtrong"]
permissions: []
viewport: desktop
audience: [chu-nha, quan-ly-toa, ke-toan]
captured:
  date: "2026-10-07"
  commit: "81c5a3cdf03740321061db919a40991c772bd4b4"
  account: demo.chunha
status: published
---

# Trang phòng trống công khai (link cho sale)

Trang **Phòng trống** công khai là một liên kết dạng `https://ptcrm.vercel.app/r/<token>` mà bạn gửi cho cộng tác viên sale hoặc khách để họ tự xem các phòng còn trống — **không cần đăng nhập, không cần tài khoản**. Người mở link thấy phòng đang chào kèm ảnh, giá, địa chỉ, tải được cả bộ ảnh, chép được tin gửi khách và gọi được admin. Bạn tạo và quản lý liên kết này ở trang [Sale Phòng](/03-quan-ly-van-hanh/sale-phong/), còn bài này mô tả **những gì người mở link nhìn thấy**. Nếu bạn đang đăng nhập và có quyền, bạn còn có thể **tạo cọc** hoặc **Lock tạm** phòng ngay trên trang.

::: info Điều kiện tiên quyết
- **Người xem trang không cần quyền gì** — chỉ cần liên kết `/r/<token>` còn hiệu lực. Liên kết mở với vai trò ẩn danh, không lộ thông tin chủ nhà, hợp đồng hay công nợ. Trang có ghi **hoa hồng** và phần **thưởng sale** gõ trong ô khuyến mãi, ai có link cũng xem được.
- Để **tạo và quản lý liên kết chia sẻ**, bạn cần quyền **Sale Phòng => Xem** (`sale_phong.view`) và **Quản lý link chia sẻ** (`manage_tokens`). Xem cách tạo ở [Sale Phòng](/03-quan-ly-van-hanh/sale-phong/).
- Để **tạo cọc ngay trên trang công khai**, bạn phải **đang đăng nhập** và có quyền **Đặt cọc => Tạo phiếu cọc** (`deposits.create`) ở đúng toà đó. Mục **Sale Phòng => Tạo cọc nhanh** trong Phân quyền không còn quyết định nút này. Khách ẩn danh không bao giờ thấy nút này.
- Để **Lock tạm** phòng, bạn cần quyền **Sale Phòng => Lock tạm phòng** (`sale_phong.lock_room`). Mặc định chỉ vai Chủ sở hữu tổ chức có quyền này; chủ tự gán thêm cho người cần trong [Phân quyền](/05-cai-dat/phan-quyen/).
- Trang chỉ hiện các toà đang có **ít nhất một phòng trống / sắp trống / khách nhờ sale**; toà đã kín phòng sẽ không xuất hiện.
:::

::: tip Bài này không kèm ảnh chụp
Tài khoản DEMO chưa có link chia sẻ nào, còn địa chỉ thương hiệu `/phongtrong` hiển thị phòng thật của công ty, nên bài chỉ mô tả bằng chữ. Muốn xem tận mắt, hãy tạo một link ở **Sale Phòng** rồi mở nó trong tab ẩn danh.
:::

## Tạo liên kết chia sẻ để gửi khách

Trang công khai không tự có sẵn — bạn phải tạo một **token chia sẻ** trước:

1. Vào **Sale Phòng => tab Link chia sẻ**, ấn **Tạo link mới** và đặt một **nhãn** dễ nhớ (ví dụ "Gửi khách khu Gò Vấp").
2. Hệ thống sinh token ngẫu nhiên và ghép thành liên kết `https://ptcrm.vercel.app/r/<token>`. Ấn **Copy link** rồi gửi qua Zalo / SMS cho khách.
3. Bạn có thể tạo **nhiều liên kết** khác nhau (để biết khách đến từ nguồn nào); mọi liên kết đều hiển thị cùng bộ phòng trống của bạn.

Ngoài liên kết có token, hệ thống còn một địa chỉ thương hiệu cố định là **`/phongtrong`** (dùng cho tên miền riêng) — cùng một trang, chỉ khác là token cố định.

::: tip Muốn xem đúng góc nhìn của khách
Mở liên kết `/r/<token>` trong một **tab ẩn danh** (hoặc trình duyệt chưa đăng nhập). Khi đó bạn thấy chính xác những gì người khác thấy — không có khối **Dành cho nhân viên**.
:::

## Người mở link thấy gì

**Danh sách phòng**

- **Đầu trang** ghi số phòng đang chào: **Còn 10P** trên điện thoại, **Còn 10 phòng** trên máy tính. Bên cạnh có **DS TỔNG**, chọn khoảng giá và hàng **Khu vực** (`Tất cả` / từng khu).
- Phòng chia ba nhóm: **Trống sẵn**, **Sắp trống**, **Khách pass**. Mỗi thẻ có ảnh, giá, khu vực, tên phòng, địa chỉ, khuyến mãi, phần của sale và hai nút **Tải … ảnh**, **Chép tin**.
- **Thanh dưới** (trên máy tính nằm ở góc phải phía trên): **Gọi admin**, **Nhắn Zalo**, **Giấy cọc**.

**DS TỔNG**

Bấm **DS TỔNG** để mở ảnh bảng tổng các phòng đang chào, giống ảnh **Danh sách phòng trống** gửi Zalo. Bấm **Phóng ra** hoặc dùng hai ngón để phóng, kéo qua lại để xem, bấm **Thu nhỏ lại** để về cỡ thường. Nút mũi tên xuống lưu ảnh này về máy. Mỗi lần mở, trang lấy danh sách mới nhất rồi mới vẽ ảnh.

**Xem một phòng**

Bấm vào thẻ phòng để xem đủ ảnh (bấm vào ảnh để xem cả màn hình), video nếu có, giá, địa chỉ kèm **Chỉ đường**, **Phần của sale**, **Chi phí mỗi tháng**, nội thất, quy định và **Vị trí trong toà** (**Xem sơ đồ cả toà** hiện khi toà còn phòng ở nhiều tầng). **Gửi giấy cọc phòng này** mở biểu mẫu giấy cọc đã chọn sẵn phòng.

**Tải ảnh** lưu cả bộ ảnh của phòng:

- Máy tính: ảnh vào thẳng thư mục **Tải về**.
- iPhone: máy hiện bảng chọn, bấm **Lưu hình ảnh** hoặc chọn Zalo để gửi luôn. Mỗi lần tối đa 10 ảnh, phòng nhiều ảnh hơn thì bấm thêm lần nữa.
- Android mở bằng trình duyệt: bấm **Lưu … ảnh vào máy**, ảnh vào thư mục **Tải về**, mở Thư viện ảnh là thấy.
- Mở trong Zalo trên Android, hoặc máy không nhận cả bộ: nhấn giữ từng ảnh rồi chọn **Lưu ảnh**. Muốn lưu một lần thì mở trang bằng trình duyệt.

**Chép tin** chép sẵn một tin về phòng để dán vào Zalo gửi khách. Tin này **không có** hoa hồng và thưởng sale. Tin lấy giá, tình trạng, loại phòng, **Mô tả phòng gửi khách**, nội thất, chi phí mỗi tháng và phần ưu đãi của khách gõ ở ô **Khuyến mãi** (cách gõ: xem [Sale Phòng](/03-quan-ly-van-hanh/sale-phong/)). Thấy dòng "Tin chưa có đủ ưu đãi, bạn tự ghi thêm" thì đọc dòng khuyến mãi trên thẻ phòng rồi tự nhắn thêm cho khách.

**Nút quay lại**

Bấm quay lại chỉ đóng thứ đang mở: ảnh, phòng, DS TỔNG. Đang phóng ảnh thì bấm quay lại không làm mất ảnh. Ở danh sách, trang hỏi **Bạn muốn thoát trang này?**; bấm **Ở lại**, hoặc bấm quay lại thêm lần nữa để thoát. Hai trường hợp không chặn được: mở trang mà chưa chạm vào màn hình lần nào, và nút ✕ của Zalo.

**Số liên hệ**: **Gọi admin** và **Nhắn Zalo** dùng **hotline** chọn ở **Cài đặt hiển thị**. Nút gọi trong từng phòng dùng **Liên hệ quản lý toà** đã nhập ở **Sale Phòng => Thông tin sale**, toà chưa có thì dùng hotline. Phòng **Khách pass** có ô hẹn xem riêng, gọi khách hoặc quản lý tuỳ cách khách chọn.

::: tip Trang tự cập nhật
Khi trang đang mở, danh sách tự làm mới mỗi phút và ngay lúc quay lại trang. Phòng vừa được thuê hoặc vừa được giữ chỗ sẽ tự biến mất ở lần làm mới kế tiếp; đang xem đúng phòng đó thì trang đóng phòng và báo **Phòng này không còn trong danh sách**. Mất mạng hoặc máy chủ chưa trả lời thì trang giữ danh sách cũ và ghi rõ là của lúc mấy giờ.
:::

## Trạng thái phòng trên trang

Trang tự tính trạng thái từng phòng dựa trên **hợp đồng thật, báo trả phòng, giữ chỗ và lịch dọn/sửa**, không dựa vào công tắc trạng thái thủ công của phòng:

| Nhãn trên trang | Ý nghĩa |
| --- | --- |
| **Trống sẵn** | Phòng đang trống thật, sẵn sàng cho thuê. |
| **Trống từ dd/mm** | Còn hợp đồng nhưng sắp kết thúc hoặc khách đã báo trả, trong khoảng "Số ngày báo sắp trống" bạn cấu hình. |
| **Đang chuẩn bị** | Phòng trống nhưng đang dọn/sửa, xếp trong nhóm **Sắp trống**; có ngày dự kiến thì ghi kèm. |
| **Cần hỏi lại ngày trống** | Phòng sắp trống nhưng chưa rõ ngày, hoặc ngày trống dự kiến đã qua mà chưa ghi nhận trả phòng thật. |
| **Khách pass** | Phòng đang có khách thuê nhưng khách nhờ tìm người sang lại — hiện chính sách và giá do khách đặt, số của khách hoặc quản lý tuỳ khách chọn. |

Phòng đã thuê, đã giữ chỗ, đang **Lock tạm** hoặc đang chờ khách sang nhượng không có trên link; trong sơ đồ toà chúng hiện mờ là **Đã thuê**. Nhân viên đăng nhập xem các phòng này ở **Sale Phòng** trên điện thoại, với nhãn **Đã chốt tạm** hoặc **Chờ khách Sang/Nhượng phòng** (xem [Sale Phòng](/03-quan-ly-van-hanh/sale-phong/)).

Khoảng "sắp trống" (mặc định 30 ngày) và hotline hiển thị được chỉnh trong **Sale Phòng => Cài đặt hiển thị**.

## Tạo cọc ngay trên trang (khi bạn đã đăng nhập)

Nếu bạn — chủ nhà hoặc sale — mở **chính liên kết công khai đó** trong lúc **đang đăng nhập** và có quyền `deposits.create` ở toà đó, khi mở một phòng bạn sẽ thấy thêm khối **Dành cho nhân viên** với nút **Tạo cọc**. Hộp thoại **Nhận cọc giữ phòng** mở ra:

1. Ô **Khách hàng \***: ấn **Danh bạ** để chọn khách có sẵn, **hoặc** gõ một **tên khách gợi nhớ** (tối đa 120 ký tự, ví dụ "anh Tuấn xem phòng 18h") — không cần tạo khách mới.
2. Nhập **Số tiền cọc** (phải lớn hơn 0) và chọn **Sổ quỹ nhận cọc** (mặc định sổ quỹ mặc định của chính bạn).
3. Tuỳ chọn **Giữ chỗ đến**, **Ngày dự kiến vào** và **Ngày bổ sung cọc**.
4. Ấn **Lưu cọc & giữ phòng**.

Hộp thoại không còn lựa chọn **Giữ chỗ 0 đồng**. Muốn giữ phòng mà chưa thu tiền, dùng **Lock tạm** (mục bên dưới). Giữ chỗ 0 đồng đã tạo từ trước vẫn còn hiệu lực và vẫn hiện trong [Đặt cọc](/03-quan-ly-van-hanh/dat-coc/).

Giữ chỗ và phiếu cọc nguồn được tạo **trong cùng một lần ghi** ở máy chủ: thành công thì trang báo "Đã lưu cọc và giữ phòng …" (hoặc "… nhớ gắn khách trước khi ký" nếu bạn chỉ nhập tên gợi nhớ); lỗi thì không có bản ghi nào được tạo. Hạn giữ chỗ **chỉ để nhắc**: quá hạn, phòng vẫn giữ cho khách này đến khi bạn huỷ giữ chỗ hoặc ký hợp đồng.

::: danger Tạo phiếu cọc chưa phải là đã thu tiền
Phiếu cọc còn **Chờ thu** chưa tính là đã nhận. Chỉ phiếu **Đã thu** trên một sổ quỹ thật mới chứng minh tiền đã vào quỹ. Sau khi tạo, mở [Đặt cọc](/03-quan-ly-van-hanh/dat-coc/) hoặc [Thu chi](/03-quan-ly-van-hanh/thu-chi/) để kiểm trạng thái phiếu. Khoản cọc được ghi riêng và **không tính vào KQKD**.
:::

::: warning Khách gợi nhớ phải được gắn khách thật trước khi ký hợp đồng
Tên gợi nhớ được ghi làm **người nộp** và vào ghi chú phiếu thu cọc ("Khách gợi nhớ lúc nhận cọc: …"). Trước khi ký hợp đồng, vào [Đặt cọc](/03-quan-ly-van-hanh/dat-coc/), mở hồ sơ giữ chỗ và ấn **Gắn khách** để chọn khách trong danh bạ; màn ký hợp đồng từ chối ký nếu chưa gắn.
:::

::: warning Trang công khai chỉ tạo, không huỷ
Trang công khai không có nút gỡ giữ chỗ. Khi khách đổi ý, vào [Đặt cọc](/03-quan-ly-van-hanh/dat-coc/), khối **Giữ chỗ / Cọc trước hợp đồng**, dùng **Hủy giữ chỗ** (giữ chỗ 0 đồng tạo từ trước) hoặc **Xử lý cọc hiện tại** (đã nhận cọc) trước khi mở bán lại phòng.
:::

## Lock tạm phòng (ẩn phòng 6, 12 hoặc 24 giờ)

Lock tạm dùng khi cần giữ một phòng trong thời gian ngắn mà **chưa có khách, chưa thu tiền, chưa tạo phiếu**. Nút chỉ có trong app khi bạn đã đăng nhập và có quyền `sale_phong.lock_room`: danh sách phòng trống trong **Sale Phòng** trên điện thoại (`/sale-phong`), hoặc link `/r/...` khi bạn đang đăng nhập.

1. Mở phòng đang **Trống** hoặc **Sắp trống**, ấn **Lock tạm** (trên link, nút nằm trong khối **Dành cho nhân viên**).
2. Chọn **6 giờ**, **12 giờ** hoặc **24 giờ** (mặc định 24), nhập **Ghi chú** nếu cần (tuỳ chọn), rồi ấn nút **Lock** của hộp thoại.

Sau khi lock:

- Phòng **biến khỏi link công khai**, khỏi ảnh **Danh sách phòng trống** và khỏi tin Zalo phòng trống ngay lập tức.
- Trong app, nhân viên vẫn thấy phòng với nhãn **Đã chốt tạm · còn X giờ · bởi …**.
- Hết giờ mà chưa ai tạo phiếu cọc thì phòng **tự hiện lại**, không cần ai bấm. Với worker gửi tin Zalo phòng trống, phòng hiện lại được coi như phòng mới.
- **Gỡ lock sớm**: người đã lock (còn quyền) hoặc người có quyền tạo cọc ở toà đó; có bước xác nhận.
- Khi quản lý tạo phiếu cọc cho phòng đang lock (nút **Tạo phiếu cọc** trên thẻ phòng đang chốt tạm, hoặc khối **Phòng đang lock chờ tạo phiếu** ở [Đặt cọc](/03-quan-ly-van-hanh/dat-coc/)), lock **tự gỡ trong cùng lần lưu**.

## Đo đếm lượt xem của khách

Mọi thao tác của khách trên trang — mở trang, thời gian xem, phòng nào được hiện ra / mở xem, bấm Gọi / Zalo / Chép tin / Tải ảnh / DS TỔNG — đều được **ghi nhận ẩn danh**, cùng lỗi phát sinh trên trình duyệt của khách. Bạn xem ở **Sale Phòng => tab Thống kê**: Tổng quan, Phòng được xem nhiều, Theo thời gian, Theo link và **Lỗi**. Có công tắc **Loại trừ lượt xem nội bộ** để không tính những lần chính nhân viên mở trang.

## Các nút trên trang

| Nút / khu vực | Công dụng |
| --- | --- |
| **DS TỔNG** | Mở ảnh bảng tổng các phòng đang chào, phóng ra, kéo xem, lưu về máy. |
| **Khu vực** / khoảng giá | Lọc nhanh phòng theo khu hoặc dải giá. |
| **Tải … ảnh** | Lưu cả bộ ảnh của phòng về máy. |
| **Chép tin** | Chép tin về phòng để gửi khách, không kèm hoa hồng và thưởng. |
| **Gọi admin**, **Nhắn Zalo** | Liên hệ hotline của công ty. |
| **Chỉ đường** | Mở bản đồ tới toà (link riêng của toà nếu có, không thì tìm theo địa chỉ). |
| **Giấy cọc** / **Gửi giấy cọc phòng này** | Gửi ảnh giấy cọc và thông tin khách cho quản lý. |
| **Tạo cọc** | Chỉ hiện khi bạn đăng nhập + có quyền `deposits.create` ở toà đó — mở hộp **Nhận cọc giữ phòng**. |
| **Lock tạm** | Chỉ hiện khi bạn đăng nhập + có quyền `lock_room`, trên phòng Trống / Sắp trống — ẩn phòng khỏi danh sách sale 6 / 12 / 24 giờ. |

## Tình huống & lỗi thường gặp

| Tình huống | Cách xử lý |
| --- | --- |
| Khách mở link báo **"Liên kết không hợp lệ hoặc đã hết hạn"** | Liên kết đã bị **thu hồi**, bị xoá hoặc gõ sai token. Vào **Sale Phòng => Link chia sẻ** để **Khôi phục** link đã thu hồi hoặc tạo link mới rồi gửi lại. |
| Trang báo **"Chưa tải được danh sách phòng"** | Lỗi mạng tạm thời. Bấm **Thử lại**; trang cũng tự thử lại. Đã từng mở link trên máy này thì vẫn gọi admin được ngay ở thanh dưới. |
| **Ảnh không lưu được** trên điện thoại | Bấm **Không lưu được? Lưu từng ảnh** rồi nhấn giữ từng ảnh. Mở trong Zalo thì bấm dấu ⋯ ở góc trên, chọn mở bằng trình duyệt để lưu cả bộ. |
| **Không thấy toà nào** trên trang | Trang chỉ hiện toà có ít nhất một phòng **trống / sắp trống / khách nhờ sale**. Toà đã kín phòng sẽ không xuất hiện — đúng thiết kế. |
| **Không thấy nút "Tạo cọc"** dù đang đăng nhập | Bạn thiếu quyền **Đặt cọc => Tạo phiếu cọc** (`deposits.create`) ở đúng toà đó, hoặc đang mở ở tab chưa đăng nhập. Xem [Phân quyền](/05-cai-dat/phan-quyen/). |
| Hộp **Nhận cọc giữ phòng** báo "Gõ tên khách gợi nhớ hoặc chọn khách trong danh bạ." | Chọn khách bằng **Danh bạ** hoặc gõ tên gợi nhớ (tối đa 120 ký tự). |
| Hộp **Nhận cọc giữ phòng** không cho lưu vì số tiền | Số tiền cọc phải lớn hơn 0 và phải chọn **Sổ quỹ nhận cọc**. Muốn giữ phòng không thu tiền thì dùng **Lock tạm**. |
| Không thấy nút **Lock tạm** | Bạn thiếu quyền **Lock tạm phòng** (`sale_phong.lock_room`; mặc định chỉ vai Chủ sở hữu tổ chức có, chủ gán thêm trong [Phân quyền](/05-cai-dat/phan-quyen/)), hoặc phòng không ở trạng thái Trống / Sắp trống. |
| Phòng vừa giữ chỗ **vẫn còn** trên link của khách | Bảo khách tải lại trang; trạng thái đổi ở lần làm mới kế tiếp. |
| Số liên hệ hiển thị **sai** | Đặt **Liên hệ quản lý toà** trong **Sale Phòng => Thông tin sale**, hoặc chỉnh hotline chung ở [Hotline](/05-cai-dat/hotline/). |

## Thử trực tiếp trên sandbox

<SandboxTry account="demo.chunha" app-path="/sale-phong" app-label="Mở trang Sale Phòng" fixtures="Snapshot 07/10/2026: DEMO chưa có link chia sẻ nào." view-only>

Trang công khai cần một token chia sẻ, mà DEMO hiện chưa có link nào, nên bài thử chỉ xem:

1. Vào **Sale Phòng => tab Link chia sẻ**, quan sát dòng "Chưa có link chia sẻ nào" và nút **Tạo link mới** — không tạo link trên tài khoản dùng chung.
2. Sang tab **Cài đặt hiển thị** để xem **Số ngày báo "sắp trống"** và **Hotline hiển thị** — hai thiết lập quyết định nhãn **Sắp trống** và số liên hệ khách thấy.
3. Sang tab **Thống kê** để xem các chỉ số sẽ được ghi khi khách mở link.

Kết quả mong đợi: bạn biết nơi tạo link, nơi chỉnh cách trang công khai hiển thị và nơi xem lượt truy cập, không có dữ liệu DEMO nào bị tạo.

</SandboxTry>

## Quy trình liên quan

- [Sale Phòng](/03-quan-ly-van-hanh/sale-phong/) — nơi tạo liên kết chia sẻ, cấu hình hiển thị, ảnh sale, sơ đồ tầng và xem thống kê lượt truy cập.
- [Đặt cọc](/03-quan-ly-van-hanh/dat-coc/) — theo dõi, bổ sung, huỷ giữ chỗ và xử lý cọc sau khi tạo trên trang công khai.
- [Thu chi](/03-quan-ly-van-hanh/thu-chi/) — kiểm phiếu cọc đã là **Đã thu** hay chưa.
- [Hotline](/05-cai-dat/hotline/) — cấu hình số hotline mặc định hiển thị trên trang công khai.
- [Phân quyền](/05-cai-dat/phan-quyen/) — cấp quyền `sale_phong.view`, `manage_tokens` và `deposits.create` (nút Tạo cọc) cho nhân viên.
- [Căn hộ / Phòng](/03-quan-ly-van-hanh/can-ho-phong/) — quản lý phòng, giá và theo dõi dọn/sửa làm nguồn cho trang công khai.
