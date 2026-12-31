---
title: "Kho vật tư"
description: "Nhập vật tư từ phiếu chi, theo dõi hàng chưa về, ghi món đã dùng cho từng công việc và kiểm tra tồn kho."
routes: ["/materials", "/materials/inbox", "/materials/purchases", "/materials/usages", "/materials/adjustments"]
permissions: [{module: materials, action: view}]
viewport: desktop
audience: [chu-nha, quan-ly-toa]
captured:
  date: "2026-12-31"
  commit: null
  account: null
status: published
---

# Kho vật tư

Khi mua đồ sửa chữa, bạn có thể nhập kho ngay từ phiếu chi và ghi luôn số đã dùng cho phòng. Các toà trong cùng công ty dùng chung một kho.

**Máy chỉ điền sẵn.** Bạn bấm nhập hoặc lưu vật tư thì kho mới thay đổi. Ghi kho không đổi số tiền trên phiếu chi và không chi tiền lần nữa.

## Lập phiếu chi mua đồ

1. Trong [Thu chi](/03-quan-ly-van-hanh/thu-chi/), lập phiếu chi. Ghi rõ tên món và số lượng, chẳng hạn “Mua 3 bóng đèn”. Chọn phòng nếu mua cho phòng đó. Bạn có thể đính kèm ảnh hoá đơn hoặc ảnh đơn Shopee.
2. Lưu phiếu rồi đóng biểu mẫu. Nếu loại chi đang được theo dõi và bạn có quyền tạo vật tư, bảng **Nhập kho** tự mở. Máy dựa vào tên phiếu để điền sẵn. Nếu có ảnh, AI có thể đọc thêm số lượng và tiền từng món.
3. Kiểm tra kỹ các số ghi **đoán** hoặc **ước tính**. Bấm **Chọn món** nếu máy chưa nhận ra món, **Thêm món** nếu còn thiếu.

Nếu đã đóng bảng, mở lại phiếu chi, tìm phần **Kho vật tư** rồi bấm **Nhập kho**.

## Kiểm tra tiền trước khi nhập

Trong bảng **Nhập kho**, kiểm tra tổng tiền từng dòng. Ví dụ, bạn trả 105.000 đ cho 3 bóng đèn, trong đó có 9.000 đ tiền giao hàng. Bạn có thể tách phí giao hàng khỏi giá vốn của bóng đèn.

- **Số lượng** là 3.
- **Thành tiền** là 96.000 đ cho cả 3 bóng.
- **Không vào kho (ship, tiền công)** là 9.000 đ.

Nếu báo thiếu hoặc dư, sửa các dòng hoặc bấm **Chia vào các món** để máy chia lại tiền hàng. Máy chủ chỉ cho lưu khi tiền các món cộng phần ngoài kho khớp tổng phiếu chi.

## Hàng chưa về

Trong bảng **Nhập kho**, bấm **Hàng chưa về**. Nếu máy nhận ra đơn chưa giao, nút chính ghi **Hàng chưa về, để chờ**. Phiếu chuyển sang **Chờ hàng về**, tồn kho chưa tăng.

Khi nhận hàng, mở **Kho vật tư → Cần ghi → Chờ hàng về**, bấm **Hàng đã về**. Bảng nhập mở lại để bạn kiểm tra số thực nhận và nơi dùng trước khi bấm nhập.

Nếu phiếu chỉ có tiền công, chọn **Không phải vật tư**. Phiếu sẽ ra khỏi danh sách cần ghi. Bấm **Hoàn tác** trên thông báo nếu chọn nhầm.

## Dùng ngay cho phòng đang sửa

Trong bảng **Nhập kho**, mở **Dùng cho** ở từng món. Chọn đúng việc của phòng, chọn dùng tại phòng hoặc toà nếu không kèm việc, hoặc chọn **Cất vào kho** để giữ lại toàn bộ.

Khi đã chọn nơi dùng và mua nhiều hơn một cái, ô **Dùng ngay** sẽ hiện ra. Ví dụ, mua 3 bóng đèn, lắp 1 bóng thì điền 1. Bấm **Nhập kho 1 món** vì cả 3 bóng cùng một dòng. Máy báo nơi đã dùng và kho tăng thêm 2 bóng.

Nếu trước đó bạn đã ghi tay 1 bóng cho việc này, máy báo đã ghi và không trừ bóng đó lần thứ hai.

## Ghi vật tư khi xong việc

Trên màn **Đã hoàn thành công việc**, xem **Vật tư đã dùng**. Nếu thấy **Đã ghi vật tư**, kiểm tra danh sách và bấm **Sửa** khi cần.

- Tích món đã dùng, chỉnh số lượng hoặc bấm **Thêm món**. Nếu chọn một món, bấm **Lưu 1 món và xong**. Kho trừ số đã dùng cho việc.
- Nếu không dùng gì, bỏ hết dấu tích rồi bấm **Không dùng vật tư**. Việc sẽ ra khỏi danh sách cần ghi. Lỡ ghi nhầm thì mở lại việc và bấm **Ghi lại**.
- Nếu chưa chắc, bấm **Để sau**. Việc vẫn hoàn thành và bạn có thể ghi bù ở **Cần ghi**.

::: warning Khi gợi ý có mã phiếu chi
Chỉ chọn món từ phiếu khi đã nhận hàng. Lưu món đó sẽ nhập **cả phiếu** và trừ phần dùng cho việc trong cùng lượt. Hàng chưa về mà lấy món có sẵn trong kho ra dùng thì bấm **Thêm món**. Nếu thấy lời nhắc phiếu cần kiểm trước, bấm **Kiểm tra** để xem lại phiếu.
:::

## Tìm phiếu và việc còn sót

Mở **Kho vật tư → Cần ghi**. Trên màn **Hôm nay**, bạn cũng có thể bấm dòng **Kho** khi thấy số phiếu hoặc số việc cần ghi.

- **Phiếu chi chưa nhập** hiện tóm tắt món và nơi dùng. Bấm **Kiểm tra** để xem chi tiết nếu máy chưa chắc. Nút **Nhập kho** ngay trên dòng sẽ ghi thẳng. Với đơn chưa giao, có thể chọn **Để chờ hàng về** khi nút này xuất hiện.
- **Chờ hàng về** giữ các đơn chưa nhập, kèm ngày dự kiến nếu có.
- **Việc đã xong chưa ghi vật tư** hiện món gợi ý. Nếu máy đã chọn đúng một món bạn dùng, bấm **Lưu 1 món**. Muốn chỉnh, bấm **Chọn món**. Việc đã ghi sẽ ra khỏi danh sách.

## Nhập nhiều phiếu cùng lúc

Ở đầu **Cần ghi**, số trên nút thay đổi theo danh sách. Ví dụ, khi có 3 phiếu cần đọc, bấm **Đọc 3 phiếu bằng AI** để xem gợi ý. Bước này chưa nhập kho.

Nếu có 2 phiếu chắc chắn, bấm **Nhập 2 phiếu chắc chắn**. So lại số món và tổng tiền trong hộp hỏi rồi bấm **Nhập 2 phiếu**. Máy ghi từng phiếu và báo kết quả. Phiếu lỗi vẫn ở lại để bạn kiểm tra.

## Phiếu chi đã huỷ hoặc đổi tiền

Mở **Kho vật tư → Cần ghi → Có vấn đề**. Bạn cũng có thể mở phần **Kho vật tư** trong phiếu chi gốc.

- Nếu **phiếu chi đã huỷ**, bấm **Gỡ khỏi kho** và xác nhận. Máy gỡ phiếu nhập và hoàn lại phần đã trừ khi ghi dùng ngay từ phiếu này.
- Nếu **phiếu chi đổi tiền**, đối chiếu số cũ và số mới. Bấm **Sửa lại**, chỉnh tiền từng món và phần ngoài kho cho khớp rồi bấm **Lưu thay đổi**. Máy cập nhật phiếu nhập cũ.

## Chọn loại chi, loại việc và ngày bắt đầu

Trong **Cần ghi**, bấm biểu tượng bánh răng **Cài đặt kho vật tư**. Chọn **Theo dõi từ ngày**, tích **Loại chi** và **Loại việc** cần theo dõi rồi bấm **Lưu**. Cài đặt áp dụng cho công ty đang chọn.

Mặc định, kho theo dõi từ **31/12/2026**. Chọn ngày sớm hơn để thấy thêm phiếu cũ và việc đã xong từ ngày đó. Nếu bỏ chọn hết một nhóm, máy nhắc bạn trước khi dừng theo dõi nhóm đó.

## Khi thiếu nút hoặc không thấy kho

Nhờ người quản lý kiểm tra mục **Vật tư** trong [Phân quyền](/05-cai-dat/phan-quyen/). Bạn chỉ thấy các phiếu chi và công việc mình được phép xem.

- **Xem vật tư** để mở kho, xem **Cần ghi** và thấy phần kho trên phiếu chi thuộc diện theo dõi.
- **Tạo vật tư** để thấy gợi ý khi lập phiếu hoặc xong việc, nhập kho và ghi vật tư đã dùng.
- **Sửa vật tư** để sửa phiếu nhập và đổi cài đặt. Bánh răng hiện khi cả hai danh sách loại chi và loại việc đã tải xong và mỗi danh sách có ít nhất một mục.
- **Xoá vật tư** để gỡ phiếu nhập hoặc bấm **Hoàn tác** ngay sau khi nhập riêng một phiếu.

## Xem tồn và thêm vật tư

Vào **Kho vật tư → Vật tư**, tìm theo tên hoặc mã để xem tồn và giá vốn trung bình. Bấm **Sắp hết** để xem những món có số tồn bằng hoặc thấp hơn ngưỡng cảnh báo.

Muốn thêm món, bấm **Thêm vật tư**, điền tên, đơn vị và ngưỡng cảnh báo rồi bấm **Tạo mới**. Món xuất hiện trong danh sách. Tồn và giá vốn được tính từ các phiếu.

## Xem hoặc lập phiếu nhập

Ở **Kho vật tư → Phiếu nhập**, bấm **Từ phiếu chi** để xem phiếu gốc. Muốn sửa lần nhập đó, mở dấu ba chấm cuối dòng, chọn **Sửa** rồi **Lưu thay đổi**. Tránh lập thêm phiếu nhập tay cho cùng lô hàng.

Khi nhập hàng riêng, bấm **Thêm phiếu nhập**, chọn ngày, vật tư, số lượng và đơn giá rồi bấm **Tạo phiếu nhập**. Kho cộng tồn và tính lại giá vốn trung bình. Phiếu nhập tay không tạo phiếu chi.

## Xem hoặc lập phiếu xuất

Mở **Kho vật tư → Phiếu xuất** để xem vật tư đã trừ khỏi kho. Phiếu dùng ngay không kèm việc ghi nơi dùng. Muốn sửa vật tư của một việc, mở việc đó trong [Công việc](/03-quan-ly-van-hanh/cong-viec/).

Nếu xuất riêng, bấm **Tạo phiếu xuất**, chọn ngày, món và số lượng rồi bấm **Tạo phiếu xuất** trong bảng. Tồn giảm theo số đã xuất. Nếu xuất vượt tồn, kho có thể âm.

## Kiểm kê khi tồn lệch

1. Mở **Kho vật tư → Kiểm kê**, bấm **Tạo phiếu kiểm kê**.
2. Chọn **SET — Đặt lại theo số kiểm đếm**, chọn vật tư và điền số thực đếm vào **Tồn mục tiêu**. Nếu chỉ cần cộng thêm hoặc trừ bớt, chọn **IN** hoặc **OUT** và nhập số thay đổi.
3. Ghi lý do rồi bấm **Tạo phiếu kiểm kê**. Với **SET**, máy chỉ ghi phần chênh lệch và bỏ qua món đã khớp. Kiểm kê thay đổi số tồn, giữ nguyên giá vốn.

## Thử xem kho mẫu

<SandboxTry account="demo.chunha" app-path="/materials" app-label="Mở màn Kho vật tư" fixtures="Chỉ xem danh sách, không cần tạo phiếu." view-only>

Mở **Vật tư** để xem các cột tồn và giá vốn. Chuyển sang **Cần ghi** để xem các nhóm còn việc phải làm hoặc thông báo khi danh sách trống.

</SandboxTry>
