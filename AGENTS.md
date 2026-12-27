# Codex

Đọc [Project Contract](docs/engineering/PROJECT_CONTRACT.md) một lần, rồi tra source và các runbook cần cho phần việc. Chỉ mở audit/plan lịch sử khi nhiệm vụ cần.

- Trả lời tiếng Việt, nêu kết quả và phần chưa xác minh.
- Việc làm đổi các bước người dùng hoặc hệ thống đi qua: báo cáo cuối kèm sơ đồ trước/sau đặt cạnh nhau, vẽ ngay trong chat bằng Mermaid (nơi không hiện được hình thì dùng bảng hai cột Trước/Sau); tô màu chỗ đổi, nhãn viết lời thường, không ghi tên file/hàm. Kèm ba câu: sửa gì, người dùng thấy khác gì, còn gì chưa xong hoặc chưa kiểm. Việc khác chỉ cần ba câu này.
- Worktree dưới `../codex-worktrees/<hang-muc>`; nháy kép đường dẫn có dấu cách, giữ WIP.
- Dùng công cụ sẵn có; thiếu browser thì ghi phần UI/E2E chưa kiểm.
- Tra source/GitNexus theo [Contract §12](docs/engineering/PROJECT_CONTRACT.md#12-tra-cứu-mã-nguồn-và-gitnexus).
- Chọn kiểm, review và phát hành theo Contract; kết quả đầu vào không đổi được dùng lại.
- Chỉ đọc skill liên quan; Contract sở hữu phép kiểm/review, không thêm vòng kiểm từ skill cá nhân.
- Sandbox chặn push/production thì dừng, báo đúng lệnh bị chặn; không lách.

Trailer commit:

```text
Co-Authored-By: Codex <noreply@openai.com>
```
