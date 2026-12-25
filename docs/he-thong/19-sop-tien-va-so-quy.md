# 19. SOP tiền & sổ quỹ — quy trình vận hành chuẩn

> **Phạm vi file này:** quy trình VẬN HÀNH cho người cầm tiền (ai thu, nộp về đâu, kiểm kê thế nào).
> **KHÔNG nói về:** cấu trúc dữ liệu phiếu/sổ — `08-thu-chi-so-quy.md`; vòng đời hoá đơn —
> `07-hoa-don-thanh-toan.md`; mức cảnh báo và phần duyệt còn lại — `20-phe-duyet-tai-chinh.md`. Audit mới nhất:
> `docs/audits/AUDIT-THANH-TOAN-2026-08-31.md`.

> Chốt bởi chủ nhà + hội đồng cố vấn 04/07/2026 (chương trình "Thống nhất tài
> chính toàn web"). Nguyên tắc gốc: **sổ quỹ chỉ là SỔ GIỮ TIỀN THẬT** — doanh
> thu, tiền cọc đang giữ, lợi nhuận đều đếm **theo hạng mục** (engine
> `kqkd_amount` item-level + module cọc), KHÔNG đọc từ số dư sổ.

## 0. Mô hình 2 loại sổ

| Loại | Cờ `accounts.is_virtual` | Ý nghĩa | Ví dụ |
|---|---|---|---|
| **Sổ tiền thật** | `false` | Két/tài khoản có tiền sờ được — số dư phải khớp kiểm kê | Hiển Thu, Hiệp Thu, TK939, TKHIEP, AG810 |
| **Sổ theo dõi (ảo)** | `true` | Chỉ chứa bút toán kỹ thuật, net 0 mỗi thương vụ, KHÔNG phải tiền | Cấn trừ thanh lý (nội bộ), CỌC (giữ hộ khách — đã đóng), Làm tròn, %Thối |

Phiếu trên trang Thu chi hiện một trong các trạng thái sau (máy tự suy, không chọn tay):
- **Đã chi / Đã thu**: tiền đã vào sổ thật → chỉ nhóm này cộng vào số lớn của thẻ Thu/Chi và vào số dư sổ.
- **Chưa chi**: phiếu chi đã lập, chưa có tiền ra, chưa gắn sổ quỹ nào. **Chờ thu**: phiếu thu chưa vào sổ.
- **Ghi nhận nội bộ** (thẻ Nội bộ): bút toán trên sổ ảo hoặc nguồn cấn cọc/backfill/điều chỉnh — không cộng tổng.
- **Đã huỷ**.

## 1. Sáu nghiệp vụ tiền chuẩn

### 1.1 Thu tiền khách (hoá đơn / cọc)
- Thu bằng sổ **"<Tên> Thu"** của chính người thu (auto-pick theo `is_default`). CK thì vào đúng sổ ngân hàng nhận.
- Tiền cọc: thu **tách phiếu** đánh dấu cọc (engine tự loại khỏi doanh thu). Tiền cọc nhận về là **vốn lưu động hợp pháp** — không cần két riêng; "đang giữ cọc bao nhiêu" xem module Tiền cọc (đếm theo hợp đồng), KHÔNG xem số dư sổ.

### 1.2 Chi vận hành
> Áp từ khi công tắc `thu_chi.mot_duong.v1` bật (25/12/2026, xem `08-thu-chi-so-quy.md` §4.2).

- **Người giữ sổ chi một lần bấm:** mở phiếu Chưa chi ở Thu chi, chọn sổ mình đang cầm tiền, thêm ảnh chứng từ, bấm **Chi**. Không ai phải duyệt trước. Người giữ sổ tự lập phiếu, chọn sổ và gắn ảnh sẵn thì lưu xong là Đã chi.
- Nhiều phiếu trả cùng một lần chuyển khoản: tick các phiếu Chưa chi rồi bấm **Chi N phiếu** (tối đa 60), dùng chung một ảnh.
- Chỉ bấm Chi khi tiền đã thực sự ra khỏi sổ. Chi nhầm thì **Hoàn tác** (về Chưa chi) hoặc **Huỷ**.
- Khoản vượt mức cảnh báo và hoa hồng vẫn chi đủ; chủ công ty nhận tin để xem lại. Riêng tiền chia lợi nhuận phải do chủ công ty bấm Chi.
- Phiếu chi ghi rõ hạng mục (điện/nước/sửa chữa/lương…) — hạng mục quyết định P&L, không phải sổ.

### 1.3 Bàn giao tiền (sale/quản lý → két chính)
- Nhịp **T2 & T5 hằng tuần** (hoặc khi két cá nhân vượt trần **20–30 triệu**).
- Dùng chức năng Bàn giao (1 phiếu CHI sổ giao + 1 phiếu THU sổ nhận, `system_source='handover.transfer'`). Đây là tiền thật di chuyển — vẫn thuộc lớp Tiền thật, không phải doanh thu/chi phí.

### 1.4 Thanh lý hợp đồng
- **Cấn cọc → doanh thu**: hệ tự sinh CẶP bút toán trên **một sổ ảo duy nhất** "Cấn trừ thanh lý (nội bộ)" (net 0) — không đụng két thật.
- **Khách trả thêm**: tiền thật — chọn **sổ nhận ngay trong form thanh lý** (mặc định sổ Thu của người bấm).
- **Hoàn khách**: 1 phiếu Chưa chi `[HOÀN KHÁCH THANH LÝ]` **chưa gắn sổ**; người giữ sổ chọn sổ thực đang giữ, thêm ảnh chuyển khoản rồi bấm Chi (nghiệp vụ: rút từ dòng vốn đang vận hành, không "đợi đúng két cọc").

### 1.5 Chia lợi nhuận cổ đông
- Theo nhịp tháng ở mục 2; phiếu chi từ **sổ thực của chủ**, hạng mục chia LN (ngoài KQKD), toà ảo Chung. Chủ công ty bấm Chi, từ đúng sổ đã chọn lúc lập.

### 1.6 Chốt sổ & bàn giao quỹ (nghi thức HAI BÊN)

> ⚠️ **Luồng cũ đã chết** (30/07/2026): "Báo cáo bàn giao → Chốt số → tick *Chốt số & KHOÁ SỔ*" khoá sổ TRƯỚC khi bên kia đồng ý, và `create_opening_adjustment` đằng sau nó **đã bị REVOKE** nên bấm chỉ ăn `42501` sau khi đã kịp ghi một dòng rác. Nút đó đã gỡ. Phiếu "Điều chỉnh số dư đầu kỳ" chỉ còn giá trị tra cứu lịch sử.

Luồng hiện hành — trang **Tài chính → Sổ quỹ** (cả desktop lẫn app điện thoại):

1. **Người đang giữ sổ** bấm *Chốt sổ & bàn giao quỹ*: hệ liệt kê rào chặn (phiếu chưa vào sổ còn gắn sổ này, phiên bàn giao đang treo…; phiếu Chưa chi không gắn sổ nào nên không chặn), rồi nhập **số đếm thật trong két** — sổ ngân hàng thì nhập **số dư trên sao kê** — chọn người ký, gõ `CHOT SO`. Bước này **chưa khoá gì cả**.
2. **Người nhận** (Chủ sở hữu tổ chức hoặc Kế toán) thấy đề nghị trong hộp thư đầu trang Sổ quỹ + thông báo `E6b`, đếm lại, **gõ lại con số** rồi ký. Lúc này kỳ mới khoá.
3. Lệch số → hệ tự lập phiếu **"Thừa quỹ / Thiếu quỹ khi chốt sổ"** (`system_source = cashbook.closing.diff`, ngoài KQKD nên không đụng số đã chia cho cổ đông) và ghi **biên bản in được** (`/finance/cashbooks/closure/<id>`).
4. **Xử lý sai sót sau chốt.** Vẫn bổ sung được ảnh chứng từ và ghi chú cho phiếu cũ. Nếu cần mở lại kỳ đã chốt, chỉ **chủ của tổ chức sở hữu sổ** được mở khóa. Xử lý đề nghị chốt đang chờ trước, kiểm tra ngày khóa và ghi lý do từ 10 đến 1.000 ký tự. Nếu trạng thái đã thay đổi, tải lại và đối chiếu trước khi tiếp tục.
5. **Sau khi mở khóa**, kiểm tra lịch sử mở khóa (người thực hiện, thời điểm, ngày khóa cũ, lý do) và biên bản chốt cũ. Quyền trên phiếu, khóa tháng lợi nhuận và khóa phiên bàn giao vẫn có hiệu lực. Đối chiếu lại các phiếu, số dư và tiền thực tế hoặc sao kê, rồi chốt lại theo quy trình trên.

- Người ký phải **khác** người đề nghị (CHECK ở tầng bảng). Sổ nào chỉ một người dính líu thì phải gán ai đó vào vai trò **Kế toán** (Cài đặt → Thành viên, phạm vi *toàn tổ chức*) mới chốt được.
- **KHÔNG bao giờ** sửa phiếu quá khứ hay `initial_amount` để "ép" số dư — `a00_accounts_closed_book_guard` chặn cứng sau khi sổ đã chốt.

## 2. Nhịp vận hành

| Nhịp | Việc |
|---|---|
| Hằng ngày | Thu tiền đúng sổ cá nhân; phiếu đã trả tiền thật thì bấm Chi ngay, không để quá 3 ngày (trang Thu chi, thẻ **Chưa chi**: phiếu còn lại chỉ là khoản chưa trả) |
| T2 & T5 | Bàn giao tiền mặt về két chính/ngân hàng |
| Sau mỗi lần bàn giao | Người giao nhận thông báo *"đã bàn giao xong — chốt sổ?"* → đếm số còn lại trong két và chốt sổ luôn (§1.6). Bỏ qua được, nhưng bỏ nhiều thì cuối tháng phải dò lại |
| Cuối tháng | **Chốt sổ từng sổ (§1.6) → chốt LN tháng → chi LN** — đúng thứ tự |

> ⚠️ **Chốt LN SAU KHI HẾT THÁNG.** Chốt giữa tháng là chốt trên số liệu còn thiếu ngày, và mọi phiếu ghi sau đó bị **trigger khoá**; muốn ghi tiếp phải "Mở khoá tháng", mà mở khoá thì **XOÁ phần đã phân bổ cho cổ đông/quản lý** và phải chốt lại. Tab *Chốt LN tháng* đã cảnh báo cả hai việc này (tháng chưa kết thúc · còn sổ quỹ chưa chốt) nhưng **không chặn** — quyết định cuối là của chủ.

## 3. Cut-over ngày D (chuẩn hoá két lần đầu)

1. Chọn ngày D (đề xuất **01/08/2026**), thông báo trước cho Hiển/Hiệp.
2. Cuốn chiếu từng sổ: đếm két thật / chụp sao kê → nhập "Chốt số & KHOÁ SỔ".
   Thứ tự: Hiển Thu, Hiệp Thu → TK939 / AG810 / TKHIEP → ATam / HKD* / Chung.
3. Sau D: mọi sổ thực có `lock_date = D`; số dư sổ = tiền đếm được; chênh lịch sử nằm gọn trong các phiếu "Điều chỉnh số dư đầu kỳ" (tra cứu được, ngoài P&L).
4. Sổ "CỌC (giữ hộ khách)" đã đóng (bút toán `adjustment.close_coc` net về 0) — chỉ còn tra cứu.

## 4. Thanh kiểm chứng (tin số trước khi chia tiền)

Trang **Phân bổ lợi nhuận** có thanh Kiểm chứng (desktop + mobile):
- `Tổng = Σ dòng hiển thị ✓` — tổng thẻ luôn cộng tay lại được.
- `Không nằm trong tổng:` khoản ngoài-KQKD (cọc, điều chỉnh…) — tính **theo ngày phiếu, chỉ phiếu đã vào sổ**; ở chế độ Dồn tích đây là cơ sở khác với tổng nên chỉ để tham khảo, và số âm được giữ nguyên (không che) — cùng phiếu chưa chọn sổ. Dòng `Đã huỷ trong kỳ` (theo ngày phiếu, phần tính KQKD) cho biết phiếu huỷ không còn trong tổng.
- `Khớp engine (phần đã tính lợi nhuận) ±0 ✓` — đối chiếu với `fa_monthly_pnl_accrual` (engine snapshot chia LN). Từ kỳ 12/2026 phiếu chi Chưa chi cũng được tính vào tháng phát sinh. Khớp chỉ chứng minh trang bằng engine **trên cùng tập phiếu đã tính lợi nhuận**, không chứng minh đã nhập đủ phiếu. Chưa đối chiếu được engine (không phải Dồn tích + chỉ KQKD) ⇒ vàng `Chưa đối chiếu engine`, không xanh. **LỆCH đỏ thì DỪNG chia LN, điều tra trước**; mục "Lệch theo toà" nêu đúng toà lệch (theo mã toà) kèm số chênh. Lọc "Chỉ khoản thu/chi" thì chỉ so chiều đang xem.
- Tiền đã thu hoá đơn kỳ (đối chiếu dòng tiền — lệch với doanh thu ghi nhận là bình thường do thu trước/sau kỳ).

## 5. Việc chưa quyết (theo dõi)

- Sale cầm tiền mặt: cấp sổ "X Thu" + vào lịch bàn giao, hay bắt CK thẳng — chủ quyết khi ký SOP.
- Trần két cá nhân chính xác (20 hay 30 triệu).
