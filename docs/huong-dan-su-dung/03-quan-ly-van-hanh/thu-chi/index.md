---
title: "Thu chi — lập phiếu, Chi, Hoàn tác, Huỷ"
description: "Lập phiếu thu/chi, bấm Chi một lần từ sổ bạn đang giữ, chi nhiều phiếu cùng lúc, sửa phiếu chưa chi, hoàn tác và huỷ phiếu."
routes: ["/income-expense", "/income-expense/voucher/:id"]
permissions: [{module: income_expenses, action: view}]
viewport: desktop
audience: [ke-toan, chu-nha, quan-ly-toa]
captured:
  date: "2026-10-07"
  commit: "81c5a3cdf03740321061db919a40991c772bd4b4"
  account: demo.chunha
status: published
---

# Thu chi — lập phiếu, Chi, Hoàn tác, Huỷ

Màn **Thu chi** (menu **Tài chính → Thu chi**, đường dẫn `/income-expense`) quản lý mọi phiếu thu/chi của công ty: phiếu lập tay, phiếu ghi nhanh từ [Ví cá nhân](/03-quan-ly-van-hanh/vi-ca-nhan/), và phiếu máy lập từ hoá đơn, cọc, hoa hồng, lương, trả phòng, chia lợi nhuận. Mọi việc với phiếu đều làm được ở đây. Các trang khác có nút **Chi** hay **Huỷ** thì cũng mở đúng hộp của màn này.

::: tip Cách làm từ 25/12/2026
Phiếu chi chỉ còn hai trạng thái: **Chưa chi** và **Đã chi**. Không còn bước Duyệt. Người giữ sổ chọn sổ, thêm ảnh, bấm **Chi** một lần là xong. Phiếu thu vẫn làm như trước.
:::

::: info Trước khi bắt đầu
- Cần quyền **Thu chi ⇒ Xem** để mở màn. **Tạo**, **Huỷ**, **In** là các quyền riêng.
- Muốn bấm **Chi** hoặc **Thu**, bạn phải đang **giữ sổ quỹ** đó. Xem [Sổ quỹ](/03-quan-ly-van-hanh/so-quy/).
- Ảnh trong trang chụp trước ngày 25/12/2026 nên vài nút, vài dòng chữ khác với màn hiện nay. Làm theo phần chữ.
:::

## Đọc màn danh sách

**Bước 1**: Vào **Tài chính → Thu chi**.

- **Thanh nút**: **Thêm phiếu** (chọn **Thêm phiếu lẻ**, hoặc **Thêm phiếu tổng** để gom nhiều toà), **Import**, **Sinh phiếu lặp lại** (lập các phiếu định kỳ đã đến hạn), **Lọc dữ liệu**.
- **Hàng bộ lọc**: từ ngày – đến ngày, toà, phòng, sổ quỹ, hạng mục thu, hạng mục chi, nhóm (loại), loại phiếu, người tạo…
- **Ba thẻ Thu / Chi / Thu - chi**: số lớn chỉ tính tiền **đã vào sổ quỹ**. Số trong ngoặc là số sẽ thành nếu chi hết các phiếu chưa chi. Dấu ✓ nghĩa là chi hết các phiếu chưa chi cũng không đổi số này.
- **Hai kiểu xem**: **Phiếu lẻ** và **Phiếu tổng (gom nhóm)**.
- **Hàng thẻ trạng thái**: **Tất cả**, **Chưa chi** (kèm số phiếu), **Đã chi**, **Đã thu**, **Đã huỷ**. Bấm **Chưa chi** để thấy các khoản còn phải trả.
- **Ô tìm kiếm** nhận mã phòng, tên hoặc mã phiếu, hoặc số tiền (lệch ±5.000đ vẫn ra).

Mỗi phiếu có một nhãn:

| Nhãn | Nghĩa |
| --- | --- |
| **Chưa chi** | Phiếu chi đã lập, tiền chưa ra khỏi sổ. Ô sổ quỹ để trống. |
| **Đã chi** | Tiền đã ra khỏi sổ quỹ. |
| **Chờ thu** | Phiếu thu đã lập, tiền chưa vào sổ. |
| **Đã thu** | Tiền đã vào sổ quỹ. |
| **Ghi nhận nội bộ** | Bút toán không có tiền ra vào, ví dụ cấn trừ cọc. Không nằm trong trang này, xem ở hồ sơ hợp đồng hoặc thanh lý. |
| **Trả qua lương** | Hoa hồng trả chung với lương, không chi riêng từ sổ. Xem ở thẻ **Tất cả**. |
| **Đã huỷ** | Phiếu đã huỷ, giữ lại để tra cứu. |

Dấu tam giác vàng cạnh nhãn là lời nhắc, ví dụ khoản chi vượt mức. Mở phiếu để đọc đủ câu.

## Lập phiếu

**Bước 2**: Bấm **Thêm phiếu → Thêm phiếu lẻ**. Hộp **THÊM PHIẾU THU/CHI** mở ra.

![Hộp Thêm phiếu thu/chi với hai nút Phiếu thu và Phiếu chi, các ô Tòa nhà, Phòng, Sổ quỹ, Người gửi, Ngày thực thu, Tên phiếu thu, công tắc Hạch toán kết quả kinh doanh, phần Hạng mục và Cài đặt lặp lại](./images/buoc-02-form-phieu-le.webp)

**Bước 3**: Chọn **Phiếu thu** hoặc **Phiếu chi**, rồi điền **Tòa nhà**, **Phòng** (nếu có), người gửi/nhận, ngày và **Tên phiếu**. Công tắc **Hạch toán kết quả kinh doanh?** mặc định tự tính vào lợi nhuận.

**Bước 4**: Bấm **Thêm hạng mục** để thêm từng dòng hạng mục và số tiền; tổng phiếu cộng từ các dòng. Ô chọn hạng mục chi xếp theo nhóm của **danh mục chi chuẩn**; gõ vài chữ để tìm. Chỉ chủ công ty thêm được hạng mục mới. Quản lý cần mục mới thì báo chủ công ty.

**Bước 5**: Với phiếu chi, làm một trong hai cách:

- **Đã trả tiền rồi:** chọn **Sổ quỹ** bạn đang giữ, thêm ảnh ở **Ảnh chứng từ**, bấm **Lưu**. Phiếu thành **Đã chi** ngay và máy báo đã chi bao nhiêu, từ sổ nào.
- **Chưa trả tiền:** để trống sổ quỹ hoặc chưa thêm ảnh, bấm **Lưu**. Phiếu nằm ở **Chưa chi**, máy nói rõ còn thiếu gì: chưa có ảnh, chưa chọn sổ, bạn không giữ sổ này, sổ đã chốt ngày đó, hoặc chưa tới ngày ghi trên phiếu.

Phiếu thu vẫn phải chọn **Sổ quỹ**.

Nếu có quyền tạo vật tư, bạn sẽ thấy bảng **Nhập kho** sau khi lưu và đóng phiếu chi thuộc loại đang theo dõi. So lại món và số lượng máy điền từ tên phiếu và ảnh. Bạn có thể [nhập kho, để chờ hàng hoặc ghi dùng ngay cho phòng](/03-quan-ly-van-hanh/kho-vat-tu/) mà không đổi số tiền trên phiếu chi.

**Bước 6** (nếu cần): đặt **Cài đặt lặp lại** (hàng tuần/tháng/quý/năm, số lần lặp hoặc lặp vô hạn). Tới kỳ, máy lập sẵn phiếu **Chưa chi**; bạn trả tiền rồi bấm **Chi**. Phiếu thu lặp có thêm công tắc **Tới kỳ tự ghi nhận đã thu**.

::: info Hạng mục không lập tay được
**Hoa hồng môi giới** và **Thưởng nóng Sale** chỉ tạo từ hợp đồng, phiếu cọc, "Tạo phiếu hoa hồng" hoặc "Tạo lại" ở Cần rà soát. Lập tay ở Thu chi bị từ chối với câu "Không lập tay được hạng mục này". **Chuyển tiền nội bộ** và **Chia lợi nhuận cổ đông** luôn ghi ngoài lãi lỗ. Một phiếu thu có thể vừa có dòng cọc vừa có dòng doanh thu; dòng cọc không vào lãi lỗ.
:::

::: tip Ảnh chứng từ khi mạng chập chờn
Ảnh được nén và tải lên ngay khi chọn; mạng đứng thì máy tự tải lại. Trong lúc ảnh đang tải, các ô ngày, sổ quỹ và số tiền tạm khoá để không lưu nhầm.
:::

## Xem chi tiết phiếu

Bấm biểu tượng mắt **Xem chi tiết** ở cột Thao tác. Hộp **THÔNG TIN THU/CHI** hiện ngay, rồi tự cập nhật bản mới nhất; các nút chỉ bấm được khi bản mới đã về.

![Hộp Thông tin thu/chi của phiếu PC2609050 với bảng thông tin chung, hạng mục và dòng Lịch sử thao tác](./images/buoc-03-chi-tiet-phieu.webp)

Hộp có **Thông tin chung**, **Hạng mục**, **Đính kèm** và **Lịch sử thao tác**. Các nút ở góc tuỳ theo phiếu: **Chi** (hoặc **Thu**), **Hoàn tác**, **Huỷ**, **Bổ sung chứng từ / ghi chú**, **In phiếu**. Nút nào chưa bấm được thì dưới hàng nút có câu nói vì sao, ví dụ *Chưa chi được: Bạn không giữ sổ quỹ nào nên không ghi được.*

Phiếu thu của hoá đơn có thêm dòng **Hình thức thu** và nút **Đổi hình thức thu**. Bấm vào thông báo có mã phiếu, hoặc bấm mã phiếu trong danh sách, thì mở trang riêng của phiếu.

## Chi một phiếu

**Bước 1**: Mở thẻ **Chưa chi**, tìm phiếu cần trả.

**Bước 2**: Bấm nút **Chi** trên dòng phiếu. Hộp **Chi phiếu** mở ra.

**Bước 3**: Điền ba ô:

- **Chi từ sổ**: chỉ hiện các sổ bạn đang giữ. Giữ một sổ thì máy chọn sẵn.
- **Ngày chi**: ngày tiền thực sự ra khỏi sổ, không được là ngày mai trở đi.
- **Ảnh chứng từ**: bấm **Thêm chứng từ**, hoặc đưa chuột vào ô rồi bấm Ctrl+V để dán ảnh. Phiếu đã có ảnh sẵn thì không phải thêm nữa. Không có ảnh chuyển khoản thì bấm **Không có ảnh? Dùng ảnh xác nhận của tôi**.

**Bước 4**: Bấm **Chi**. Máy báo *Đã chi. Sổ quỹ đã trừ tiền.* và phiếu chuyển sang **Đã chi**.

Đóng hộp khi chưa bấm Chi thì ảnh vừa thêm bị xoá, phiếu vẫn ở Chưa chi. Phiếu thu đang chờ làm y như vậy: nút là **Thu**, hộp là **Thu tiền**, và bạn cần thêm quyền duyệt thu chi ở toà đó.

### Phiếu hoa hồng của nhân viên hưởng lương

Hộp Chi hỏi thêm trả bằng cách nào, phải chọn mới bấm được:

- **Trả qua lương**: không ra tiền từ sổ. Khoản này nằm trong bảng lương của người đó.
- **Chi từ sổ quỹ**: trả tiền ngay như phiếu thường.

Lương tháng đó đã chốt thì phải mở chốt lương trước. Hoa hồng có hỗ trợ tiền nhà chỉ trả qua lương. Hoa hồng chưa chọn cách trả sẽ chặn chốt lương tháng.

### Phiếu chia lợi nhuận

Phiếu **chi lợi nhuận cổ đông**, **tạm ứng lợi nhuận** và **lương điều hành** phải do **chủ công ty** bấm Chi, từ đúng sổ đã chọn lúc lập. Người khác thấy nút mờ kèm câu *Tiền chia lợi nhuận phải do chủ công ty bấm Chi.* Phiếu tạm ứng thì người lập và người nhận không tự chi được. Xem [Chia lợi nhuận](/03-quan-ly-van-hanh/chia-loi-nhuan/).

## Chi nhiều phiếu một lần

Dùng khi bạn trả nhiều khoản trong một lần chuyển, chung một ảnh.

1. Mở thẻ **Chưa chi**, tick ô đầu dòng của từng phiếu. Tick ô trên cùng để chọn mọi phiếu chưa chi của trang đang xem.
2. Thanh bên trên hiện *Đã chọn … phiếu, tổng …*. Bấm **Chi … phiếu**.
3. Chọn sổ, ngày và thêm ảnh như chi một phiếu, rồi bấm **Chi … phiếu**.

- Mỗi lần tối đa **60 phiếu**, chung một sổ, một ngày, một bộ ảnh.
- Tất cả cùng thành công hoặc không phiếu nào được chi. Không có chuyện chi dở một nửa.
- Phiếu hoa hồng của nhân viên hưởng lương bị gạch khỏi lượt này. Mở riêng phiếu đó để chọn cách trả.
- Trong **Phiếu tổng**, mở đợt rồi bấm **Chi … phiếu** để chi các phiếu còn lại của đợt. Đợt trên 60 phiếu thì chi từng lượt 60 phiếu.
- Có phiếu vừa bị sửa số tiền trong lúc bạn đang mở hộp thì máy không chi phiếu nào và báo tổng tiền mới. Tải lại rồi bấm lại.

## Khi khoản chi bị nhắc

Tiền vẫn ra khỏi sổ đủ số, phiếu vẫn là **Đã chi**. Máy chỉ gắn dấu tam giác vàng lên phiếu và báo cho chủ công ty cùng người có quyền duyệt ở toà đó. Hai trường hợp hay gặp:

- Khoản chi từ **mức cảnh báo** của công ty trở lên, hoặc vượt số đã cam kết của tháng. Chủ công ty đặt mức ở [Cài đặt chung](/05-cai-dat/cai-dat-chung/).
- **Hoa hồng** do người giữ sổ chi, không phải chủ công ty.

Bạn không phải làm gì thêm. Chủ công ty xem lại; sai thì **Hoàn tác** hoặc **Huỷ**.

## Sửa phiếu chưa chi

Bấm nút bút chì trên phiếu **Chưa chi** hoặc **Chờ thu**. Hộp **SỬA PHIẾU CHƯA CHI** (hoặc **SỬA PHIẾU CHỜ THU**) mở ra. Sửa xong bấm **Lưu**. Đổi số tiền, hạng mục, Thu/Chi, toà hoặc cách tính lãi lỗ thì phải ghi **Lý do sửa** (ít nhất 8 ký tự). Mỗi lần sửa được lưu lại: ai sửa, lúc nào, trước và sau. Người bấm Chi cũng thấy phiếu đã sửa những gì.

- Sổ quỹ của phiếu chi chọn lúc bấm Chi, không chọn ở hộp sửa.
- Phiếu hoa hồng và phiếu trả khách thanh lý chỉ sửa được số tiền các hạng mục đang có, ngày, người nhận, tên phiếu và ảnh.
- Phiếu thu hoá đơn và phiếu chia lợi nhuận sửa ở trang gốc, không sửa ở đây.
- **Phiếu Đã chi** không sửa thẳng. Bấm **Hoàn tác** để đưa về Chưa chi, sửa, rồi Chi lại.
- **Phiếu Đã thu** bị sai thì **Huỷ** rồi lập lại. Phiếu đã huỷ có nút **Tạo bản sao** để lập phiếu mới điền sẵn thông tin.
- Chỉ cần thêm ảnh hoặc ghi chú thì dùng **Bổ sung chứng từ / ghi chú**, dùng được ở mọi trạng thái.

## Đổi hình thức thu

Phiếu thu của hoá đơn (lần thu còn hiệu lực) hiện **Hình thức thu** (tiền mặt, chuyển khoản, thanh toán · sổ nhận). Người đã thu, chủ công ty hoặc super admin thấy nút **Đổi hình thức thu**: sổ nhận đi theo hình thức mới và phải ghi lý do. Sổ nhận của từng hình thức do chủ công ty cài ở tab **Sổ nhận tiền** của [Sổ quỹ](/03-quan-ly-van-hanh/so-quy/).

## Hoàn tác, huỷ và khôi phục

### Hoàn tác: chi nhầm sổ, nhầm ngày, nhầm ảnh

Bấm **Hoàn tác** trên phiếu **Đã chi**, ghi **Lý do** (ít nhất 8 ký tự), bấm **Hoàn tác**. Tiền trả lại đúng sổ đã chi, ghi ngày hôm nay. Phiếu về **Chưa chi**, sửa được và chi lại được.

- Người giữ sổ đó hoặc chủ công ty làm được. Người giữ sổ mà không phải người đã bấm Chi thì cần quyền hoàn tác.
- Các phiếu sau **không có Hoàn tác**, sai thì Huỷ rồi lập lại: phiếu thu, tiền hoàn khách theo hoá đơn, tiền hoàn cọc giữ chỗ, phiếu chia lợi nhuận, phiếu đã tính vào quỹ chung.
- Phiếu nằm trong phiên bàn giao tiền thì huỷ phiên đó trước.

### Huỷ: khoản này không có thật

Bấm **Huỷ**, đọc phần **Huỷ phiếu này thì:** để biết những gì sẽ đổi theo, ghi **Lý do** (ít nhất 8 ký tự), bấm **Huỷ phiếu**. Bạn không phải sang trang gốc sửa lại nữa:

| Phiếu | Khi huỷ thì |
|---|---|
| Lương | Số đã trả trên bảng lương giảm lại. Tiền phòng đã trừ vào lương được trả về, hoá đơn nợ lại. |
| Hoa hồng | Khoản hoa hồng trở về chưa lập, lập lại từ hợp đồng. |
| Trả khách khi trả phòng | Khoản hoàn bỏ khỏi hồ sơ trả phòng. |
| Bỏ cọc | Huỷ cả hai phiếu của lần bỏ cọc, hoá đơn bỏ cọc về chưa thu. |
| Phiếu thu của hoá đơn, của cọc | Hoá đơn nợ lại số tiền đó, hoặc số cọc đã đóng tính lại. |
| Chia lợi nhuận | Số đã chia cho người nhận giảm lại. |
| Bàn giao tiền | Chỉ gửi yêu cầu. Người kia xác nhận thì mới huỷ (nút ghi **Gửi yêu cầu huỷ**). |
| Phiếu lặp lại | Kỳ đó không tự lập lại. Huỷ phiếu gốc thì dừng luôn lịch lặp. |

- **Phiếu chi**: người lập phiếu, người có quyền huỷ ở toà đó và chủ công ty huỷ được. Phiếu đã chi thì còn phải đang giữ sổ đó, hoặc là chủ công ty.
- **Phiếu thu**: chỉ người đã thu khoản đó hoặc chủ công ty huỷ được.
- **Phiếu chia lợi nhuận** đã chi: người huỷ phải đang giữ đúng sổ đã chi, kể cả chủ công ty.
- Tiền **hoàn cọc giữ chỗ** chi nhầm: bấm **Huỷ**, rồi hoàn lại ở trang **Đặt cọc**.
- Công ty bật **Chuẩn kế toán** ở Cài đặt chung thì phiếu đã chi phải **Hoàn tác** trước rồi mới **Huỷ**.
- Trong **Phiếu tổng**, nút **Huỷ cả đợt** huỷ mọi phiếu của đợt, chung một lý do.

### Lịch sử, bản sao, khôi phục

- **Xem lịch sử phiếu**: ai lập, ai chi, ai huỷ, lúc nào, lý do gì.
- **Tạo bản sao**: có trên phiếu đã huỷ, lập phiếu mới điền sẵn thông tin cũ.
- **Khôi phục phiếu**: chỉ super admin, và chỉ với phiếu huỷ khi chưa chi. Phiếu chi trở về **Chưa chi**, sổ quỹ chưa đổi cho tới khi bấm Chi. Phiếu lương, bàn giao, chia lợi nhuận không khôi phục ở đây, phải lập lại từ trang của nó.

::: danger Kỳ đã khoá
- **Tháng đã chốt lợi nhuận** (từ tháng 12/2026): vẫn bấm **Chi**, **Hoàn tác** và thêm ảnh được, vì khoản đó đã tính vào lợi nhuận của tháng. Không sửa được số tiền, toà, hạng mục và không huỷ được. Muốn sửa thì nhờ chủ công ty mở khoá tháng, có lý do.
- **Tháng trước 12/2026 đã chốt lợi nhuận**: không lập và không chi được phiếu chi chưa chi của tháng đó. Nhờ chủ công ty mở khoá tháng.
- **Sổ quỹ đã chốt**: không chi, hoàn tác hay huỷ vào ngày đã chốt của sổ đó. Phiếu tháng trước mà trả trong tháng này thì vẫn chi được, chọn ngày chi trong kỳ chưa chốt.
- Lúc nào cũng thêm ảnh và ghi chú được bằng **Bổ sung chứng từ / ghi chú**.
:::

## Phiếu chưa chi và lợi nhuận tháng

Từ tháng 12/2026, phiếu **Chưa chi** trừ ngay vào **lợi nhuận** của tháng mà nó phát sinh. **Sổ quỹ** thì chỉ trừ ở **ngày bấm Chi**. Ví dụ tiền điện tháng 12 trả ngày 05/01: lợi nhuận tháng 12 đã trừ khoản này, còn sổ quỹ trừ vào ngày 05/01.

Vì vậy phiếu Chưa chi không cản việc chốt lợi nhuận tháng. Chỉ còn hai loại cản: phiếu thu đang **Chờ thu**, và phiếu chi máy ghi là **cần rà trước khi chi** (nghi trùng). Xem phiếu cần rà: đúng thì Chi, trùng thì Huỷ.

## Trên điện thoại

Màn Thu chi trên điện thoại có nút **+ Phiếu** (Phiếu thu, Phiếu chi, Tạo nhanh, Phiếu tổng), ô tìm, nút lọc, ba thẻ **Tổng thu / Tổng chi / Thu − chi**, hàng thẻ trạng thái và hai kiểu xem **Phiếu lẻ** / **Phiếu tổng**. Bấm biểu tượng tờ tiền trên thẻ phiếu để Chi ngay. Chạm vào phiếu để mở chi tiết với các nút lớn **Chi**, **Hoàn tác**, **Huỷ**. Nút nào chưa bấm được thì ngay dưới có câu nói vì sao. Phiếu có số tài khoản người nhận còn có nút **Chi tiền qua app ngân hàng**.

## Thử trực tiếp trên sandbox

<SandboxTry account="demo.chunha" app-path="/income-expense" app-label="Mở Thu chi" fixtures="Thẻ Đã chi có các phiếu E2E 1.000 đ ở DEMO Toà A; thẻ Chưa chi có sẵn nhiều phiếu; thẻ Nội bộ có vài phiếu." view-only>

**Bài tập chỉ xem**

1. Bấm lần lượt các thẻ **Tất cả / Chưa chi / Đã chi / Đã thu / Đã huỷ** và đọc nhãn từng phiếu.
2. Mở **Xem chi tiết** một phiếu, rồi mở **Thêm phiếu → Thêm phiếu lẻ** để xem các ô; đóng mà không lưu.
3. Ở thẻ Chưa chi, bấm **Chi** chỉ để đọc hộp rồi bấm **Đóng**.

**Kết quả mong đợi**

- Phân biệt được **Chưa chi** và **Đã chi**, biết hộp Chi cần sổ, ngày và ảnh.
- Không có phiếu DEMO nào bị tạo, sửa, chi hay huỷ.

</SandboxTry>

## Tình huống & lỗi thường gặp

| Tình huống | Nguyên nhân & cách xử lý |
|---|---|
| Không thấy nút Duyệt, không thấy màn **Chờ duyệt** | Phiếu chi không còn bước Duyệt. Mở **Thu chi → Chưa chi** rồi bấm **Chi**. Đường dẫn `/approvals` cũ tự chuyển về đây. |
| Nút **Chi** mờ, báo bạn không giữ sổ quỹ nào | Nhờ người đang giữ sổ bấm Chi, hoặc nhờ chủ công ty giao sổ cho bạn ở [Sổ quỹ](/03-quan-ly-van-hanh/so-quy/). |
| Lưu phiếu xong vẫn là **Chưa chi** | Đọc câu máy báo: thiếu ảnh, chưa chọn sổ, bạn không giữ sổ đó, hoặc ngày trên phiếu chưa tới. Bổ sung rồi bấm **Chi**. |
| Chi rồi mà có dấu tam giác vàng | Chỉ là lời nhắc vượt mức hoặc hoa hồng. Tiền đã chi đủ, không phải làm gì thêm. |
| Bấm **Chi** báo tiền chia lợi nhuận phải do chủ công ty bấm | Đúng luật. Nhờ chủ công ty Chi phiếu đó. |
| Lọc theo sổ quỹ thì không thấy phiếu chưa chi | Phiếu chưa chi chưa có sổ. Bỏ lọc sổ quỹ và bấm thẻ **Chưa chi**. |
| Phiếu chưa chi nhưng lợi nhuận tháng đã trừ | Đúng luật từ tháng 12/2026: lợi nhuận tính theo tháng phát sinh. |
| Không thấy nút bút chì | Phiếu đã vào sổ hoặc phải sửa ở trang gốc. Phiếu đã chi thì **Hoàn tác** trước. |
| Không thấy nút **Hoàn tác** ở phiếu thu | Phiếu thu sai thì **Huỷ** rồi lập lại. |
| Báo sổ đã chốt tới ngày … | Chọn ngày chi ở kỳ chưa chốt. Kỳ đã chốt không ghi thêm được. |
| Chi tiết phiếu báo chưa tải được | Bấm **Thử lại**; trong lúc đọc lại, các nút bị khoá để tránh thao tác trên bản cũ. |

## Quy trình liên quan

- [Chia lợi nhuận cổ đông](/03-quan-ly-van-hanh/chia-loi-nhuan/)
- [Bảng lương quản lý](/03-quan-ly-van-hanh/bang-luong/)
- [Ví cá nhân](/03-quan-ly-van-hanh/vi-ca-nhan/)
- [Sổ quỹ](/03-quan-ly-van-hanh/so-quy/)
- [Dòng tiền](/04-bao-cao/dong-tien/)
