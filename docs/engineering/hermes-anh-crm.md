# Ảnh từ Zalo vào CRM

Đối chiếu các điểm chọn tệp, tải ảnh, chụp bằng camera trên web và danh mục thao tác của Hermes ngày 29/11/2026. Quyền đọc ảnh trong hội thoại, quyền ghi hồ sơ đích và khả năng tải tệp của từng thao tác được kiểm riêng.

| Nơi dùng ảnh | Web CRM | Hermes qua tin nhắn riêng |
|---|---|---|
| Thu chi, bổ sung chứng từ cho phiếu có mã | `IncomeExpenseQuickEditDialog` gọi `append_income_expense_supplement_v1` | PR #541 thêm `expense.attach_photos`. Cùng một bộ ảnh cho các phiếu được chọn. RPC bổ sung của web kiểm người gọi trên từng phiếu. |
| Duyệt, chi, thu tiền, ghi sổ, thanh lý và quyết toán | Các màn ghi sổ và thu tiền có đường lưu bằng chứng giao dịch riêng | Gắn chứng từ bổ sung và xác nhận bằng chứng ghi sổ là hai thao tác riêng. Thao tác bổ sung trong PR chỉ ghi lịch sử bổ sung trên phiếu. |
| Công việc khi tạo, sửa, hoàn thành | `TaskCreateDialog`, `TaskEditDialog`, `TaskCompleteDialog` tải vào `job-attachments`. Luồng hoàn thành thu cả thông tin vị trí. | Danh mục thao tác công việc chưa nhận tệp từ cuộc chat. |
| Kiểm tra hiện trường, chỉ số điện nước | `InspectionRunner`, `MeterCamera`, `MeterReadingForm` dùng luồng chụp, tải, lưu bằng chứng theo phiên hoặc chỉ số | Ghi số qua Hermes chưa cung cấp đường tải ảnh đo từ Zalo. |
| Phòng Sale | `SaleImageManager` quản lý ảnh phòng | `crm_sale_room_patch` nhận URL HTTPS đã tải lên. Phát ảnh phòng có sẵn qua Zalo là chiều gửi ra. |
| Cọc, hợp đồng, hoa hồng, hỗ trợ tiền thuê, hóa đơn | Các màn lập/hoàn cọc, hợp đồng, chi hoa hồng và ghi nhận thanh toán có luồng chứng từ | `zalo_deposit` dùng thông tin đọc từ ảnh biên lai để lập cọc. Dữ liệu thao tác là thông tin giao dịch. Chưa thấy thao tác tải ảnh gốc từ chat cho các màn này. |
| Khách, CCCD, cư trú, giấy tờ nhà và phương tiện | `ImageUploadZone`, `DossierImageUploader` và màn đăng ký xe có chọn ảnh | Chưa thấy thao tác Hermes chuyển ảnh từ chat vào từng hồ sơ tương ứng. |
| Ảnh đại diện, logo, mẫu tài liệu và ảnh nhập nhanh | Các màn tài khoản, cài đặt, mẫu tài liệu và nhập nhanh quản lý tệp theo chức năng | Chưa thấy công cụ Hermes tải ảnh từ Zalo cho các đích này. |
| Chat Zalo CRM | Composer gửi tệp/ảnh tới hội thoại | Chuyển tiếp media, gửi album phòng và đọc ảnh trong tin riêng phục vụ hội thoại. Chúng không cấp quyền ghi ảnh lên hồ sơ khác. |

Các nhóm ngoài bổ sung phiếu ở bảng trên được đối chiếu mã nguồn. Khi thêm đường tải mới, dùng đúng quyền, hàm ghi, kho lưu trữ và điều kiện nghiệp vụ của màn đích. Kho ảnh tạm riêng của phiếu chi kiểm mã ảnh trong đúng kết nối rồi mới chuyển sang CRM.
