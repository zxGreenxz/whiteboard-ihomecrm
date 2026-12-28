# Trang Phòng trống

Thư mục này có hai màn dùng chung dữ liệu phòng nhưng khác người dùng và khác giao diện.

| Màn | Người dùng | Nguồn dữ liệu |
|---|---|---|
| Trang link cho sale `/r/:token`, bí danh `/phongtrong`: [SaleLinkPage](./sale-link/SaleLinkPage.tsx) | Sale và khách có link, không đăng nhập | [usePhongTrong](./usePhongTrong.ts) gọi RPC `get_public_available_rooms` với token chia sẻ. Token sai hoặc đã thu hồi có trạng thái lỗi riêng. |
| Phòng trống trong Sale Phòng trên điện thoại: [PhongTrongPage](./PhongTrongPage.tsx) | Nhân viên đăng nhập | [SalePhongMobilePage](../sale-phong/SalePhongMobilePage.tsx) đọc theo phiên đăng nhập qua [useMyAvailableRooms](../../hooks/useMyAvailableRooms.ts) rồi truyền danh sách tòa vào. |

## Khi sửa

- Đường dẫn công khai khai báo trong [publicRoutes](../../app/routes/publicRoutes.tsx). [supabaseData](./supabaseData.ts) ánh xạ dữ liệu phòng và tòa cho cả hai màn.
- Trang link cho sale nằm trọn trong [sale-link](./sale-link/SaleLinkPage.tsx), kiểu dáng ở `saleLink.css`, mọi luật nằm dưới `.sl`. Màn của nhân viên dùng [PhongTrongParts](./PhongTrongParts.tsx), [PhongTrongSheet](./PhongTrongSheet.tsx) và `phongTrong.css`. Sửa màn này không được kéo theo màn kia.
- Mọi thứ mở chồng trên danh sách của trang link (phòng, ảnh, DS TỔNG, bảng lưu ảnh) là một nấc trong [useBackLock](./sale-link/useBackLock.ts): nút quay lại đóng nấc trên cùng, ở danh sách thì hỏi trước khi thoát. Thêm lớp mới thì mở qua `open`, đừng tự giữ trạng thái riêng.
- Ảnh trên trang link hiện qua [Photo](./sale-link/Photo.tsx): bản nhẹ trước, ảnh gốc chỉ lấy khi xem phòng. Ảnh lưu về máy phải là ảnh gốc: tệp lấy qua [photoFiles](./sale-link/photoFiles.ts), còn bảng «nhấn giữ từng ảnh» trong [SavePhotos](./sale-link/SavePhotos.tsx) hiện thẳng ảnh gốc, đừng đổi sang Photo.
- Ô Khuyến mãi (`sale_note`) đang gõ chung ưu đãi của khách với thưởng của sale. [saleNote](./sale-link/saleNote.ts) tách hai phần, tin chép gửi khách không được có phần của sale.
- DS TỔNG vẽ bằng [exportRoomListImage](./exportRoomListImage.ts), cùng mẫu với ảnh gửi Zalo.
- Khu vực của cả hai màn chỉ lấy quận (`buildings.district`, trống là «Khác»), không lấy cụm quản lý (`areas`) hay phường. Số phòng hiện ra là mã phòng ([roomLabel](./roomLabel.ts)), `no` chỉ để sắp xếp: toà 950NK tên «PARIS 5», mã «503» hiện «503».
- Tải ảnh, Chia sẻ ở thẻ phòng của nhân viên dùng chung [photoFiles](./sale-link/photoFiles.ts) với trang link: mỗi lần chia sẻ tối đa 10 ảnh, mỗi cú bấm một lô; máy từ chối khi ảnh đã sẵn thì mở ảnh lớn để nhấn giữ từng ảnh, không mời bấm lại. Tin «Chia sẻ» ([shareText](./shareText.ts)) tách ô Khuyến mãi bằng [saleNote](./sale-link/saleNote.ts): có nhắc thưởng, hoa hồng thì chỉ gửi giá ưu đãi đọc được.
- Đối chiếu thay đổi với [test trang link](./sale-link/__tests__/SaleLinkPage.test.tsx), [test quyền của nhân viên trên link](./sale-link/__tests__/StaffTools.test.tsx), [test phân quyền màn nhân viên](./__tests__/PhongTrongPage.permissions.test.tsx) và bài chạy trình duyệt `.e2e-fleet/specs/sale-link.spec.ts`.
- Khi cần đổi RPC hoặc schema, dùng [quy trình migration của dự án](../../../docs/engineering/MIGRATION_STRATEGY.md). Kiểm tra trước push theo [Project Contract](../../../docs/engineering/PROJECT_CONTRACT.md#10-hoàn-tất-thay-đổi).
