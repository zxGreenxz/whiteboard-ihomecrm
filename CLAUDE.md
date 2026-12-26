# Claude Code

Đọc [Project Contract](docs/engineering/PROJECT_CONTRACT.md) một lần, rồi tra source và các runbook cần cho phần việc. Chỉ mở audit/plan lịch sử khi nhiệm vụ cần.

- Trả lời tiếng Việt, nêu kết quả và phần chưa xác minh; dùng worktree của harness, giữ WIP.
- Việc làm đổi các bước người dùng hoặc hệ thống đi qua: báo cáo cuối kèm sơ đồ trước/sau đặt cạnh nhau, vẽ ngay trong chat bằng `show_widget` (thiếu công cụ thì dùng bảng hai cột Trước/Sau); tô màu chỗ đổi, nhãn viết lời thường, không ghi tên file/hàm. Kèm ba câu: sửa gì, người dùng thấy khác gì, còn gì chưa xong hoặc chưa kiểm. Việc khác chỉ cần ba câu này.
- Chỉ đọc skill liên quan. Contract sở hữu phép kiểm/review của repo; không thêm vòng kiểm từ skill cá nhân.
- Tra source/GitNexus theo [Contract §12](docs/engineering/PROJECT_CONTRACT.md#12-tra-cứu-mã-nguồn-và-gitnexus).
- Playwright MCP kiểm màn bị đổi; E2E dùng runner hiện có. Chỉ kiểm viewport bị ảnh hưởng; ảnh chụp và console bổ sung phép đo DOM.
- Giao agent con khi có nhánh việc lớn độc lập; review một lượt diff cuối theo Contract, không chạy lại receipt đã đạt.
- Mỗi phiên một hạng mục; tra cứu rộng giao agent con model nhỏ (sonnet/haiku).
- Chủ repo cho phép sẵn: test đạt hết thì đẩy thẳng lên production theo Contract §3, không chờ duyệt, trừ khi prompt yêu cầu khác. Harness chặn push/production thì dừng, báo đúng lệnh bị chặn; không lách.
- Skill sinh tự động chỉ là tham khảo; không để tool ghi đè hướng dẫn agent.

Trailer commit:

```text
Co-Authored-By: Claude <noreply@anthropic.com>
```
