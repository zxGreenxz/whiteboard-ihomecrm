# Phê duyệt tài chính

> **Reviewed:** 2026-12-25  
> Màn người dùng: **Thu chi** (`/income-expense`, thẻ **Chưa chi**). Màn **Chờ duyệt** (`/approvals`) đã bỏ ngày 25/11/2026; đường dẫn cũ tự chuyển về thẻ Chưa chi.

> **Phạm vi file này:** khi nào một khoản chi bị CẢNH BÁO, mức cảnh báo, sổ cam kết, và phần DUYỆT còn
> lại (tiền chia lợi nhuận, phiếu thu chờ, phiếu không ra tiền). **KHÔNG nói về:** luật Chi, Hoàn tác, Huỷ và
> số dư — `08-thu-chi-so-quy.md` §4.2; SOP tay — `19-sop-tien-va-so-quy.md`. Audit mới nhất:
> `docs/audits/AUDIT-THANH-TOAN-2026-08-31.md`.
> Từ 01/09/2026: đặc quyền "Đóng thêm" (`p_force`) neo theo **VAI `TENANT_OWNER`** (migration live
> prod, vá P1-02 audit 31/08) — không còn lọt qua `is_org_owner_v1` vốn chặn nhầm chủ công ty thật.

## Phiếu chi không còn bước Duyệt (từ 25/12/2026)

Chủ chốt 25/12/2026: người giữ sổ quỹ chọn sổ, thêm ảnh, bấm **Chi** một lần là tiền ra khỏi sổ. Vượt mức thì vẫn chi
đủ, có lời nhắc trên phiếu và tin báo cho chủ. **Cảnh báo không bao giờ chặn.**

Luật này nằm sau công tắc `thu_chi.mot_duong.v1` (tạo ra ở `OFF`, bật sau khi web và bot đã chạy bản mới). Công tắc
`OFF` thì luật cũ còn chạy: xem mục "Khi công tắc còn tắt". Các mục còn lại mô tả chế độ `ON`.

Việc nào còn đòi quyền duyệt:

| Việc | Vì sao còn |
|---|---|
| Chi tiền chia lợi nhuận: lợi nhuận cổ đông, tạm ứng, lương điều hành (`profit.*`) | chủ giữ quyền này. Máy chủ xét `income_expenses.approve` ở toà của phiếu và `app_private.guard_profit_ledger_payout_v1`; thiếu quyền thì báo «Tiền chia lợi nhuận phải do chủ công ty bấm Chi.» |
| Thu một phiếu thu đang chờ | phiếu thu giữ như cũ |
| Huỷ một lần bỏ cọc | huỷ cả cặp phiếu và đưa hoá đơn bỏ cọc về chưa thu |
| Phiếu không ra tiền từ sổ: hoa hồng trả qua lương, cấn trừ | chốt lương và hồ sơ trả phòng cần dấu duyệt; việc duyệt do hai luồng đó tự làm |

Bốn cửa Duyệt cũ (`approve_voucher`, `approve_income_expense_v1`, `approve_income_expense_v2`,
`decide_owned_income_expense_v2`) từ chối phiếu chi bằng tiền với câu «Phiếu chi không còn bước Duyệt. Bấm Chi, chọn sổ và
thêm ảnh là tiền vào sổ.» (`app_private.thu_chi_chan_duyet_v1`, HINT `thu_chi_khong_con_buoc_duyet`).

## Khi nào cảnh báo

Cảnh báo do `app_private.thu_chi_ghi_canh_bao_v1` ghi **sau khi** tiền đã vào sổ, lưu ở `app_private.thu_chi_canh_bao`.

| Mã | Khi nào | Câu trên phiếu |
|---|---|---|
| `VUOT_MUC` | khoản chi từ mức cảnh báo của công ty trở lên | «Khoản chi từ mức 600.000đ trở lên.» |
| `VUOT_MUC` | vượt cam kết hoặc trần của tháng, hoặc tháng chưa có cam kết / trần | do bộ máy cam kết nêu |
| `HOA_HONG` | hoa hồng do người giữ sổ chi, không phải chủ công ty | «Hoa hồng do người giữ sổ chi, không phải chủ công ty.» |

- **Ai nhận tin:** chủ công ty và người có `income_expenses.approve` ở toà đó. Phiếu lương và phiếu có hạng mục hạn chế
  chỉ báo chủ. Chi nhiều phiếu một lần thì gộp một tin «Vừa có các khoản chi cần xem lại».
- **Chủ công ty tự bấm Chi:** không báo ai và không nhắc theo mức. Vượt cam kết hoặc trần vẫn ghi trên phiếu.
- **Không cảnh báo:** phiếu thu, bàn giao quỹ, tiền chia lợi nhuận.
- Trên màn: dấu tam giác vàng ở dòng phiếu, câu đầy đủ trong hộp chi tiết, và câu báo ngay sau khi bấm Chi.

### Sổ cam kết và trần

Hạng mục khai kiểu luật ở `income_expense_types.spend_mode`; một hàm tính: `app_private.ie_spend_decide_v1` (migration
`20260926150000`). Từ 25/12/2026 kết quả của nó chỉ dùng để cảnh báo, **không đưa phiếu về chờ duyệt**.

| Kiểu | Hạng mục (org THẬT) | Cảnh báo khi |
|---|---|---|
| **CAM_KET** — theo cam kết | Tiền nhà, internet, quản lý, vệ sinh, công an, rác, thang máy | Vượt phần **còn lại** của cam kết tháng (toà × hạng mục × tháng, kỳ lấy theo kỳ áp dụng của dòng); tháng chưa ký cam kết |
| **TRAN** — theo trần | Điện, nước | Vượt trần mỗi phiếu đã công bố; toà chưa khai trần |
| **TUNG_PHIEU** — từng phiếu (mặc định cho hạng mục mới) | Mọi hạng mục khác | Chỉ xét mức cảnh báo chung |

- Phiếu Chưa chi **giữ chỗ** trong cam kết (`HOLD`), Đã chi thì trừ hẳn (`DRAW`). Chi vượt thì sổ tiêu ghi "đã chi vượt",
  cam kết **không tự nới**.
- Chỉ xét toà × hạng mục × tháng đã bật ở `app_private.spend_policy_switches`: 7 hạng mục cam kết của mọi toà từ kỳ
  10/2026; điện 17 toà, nước 12 toà (những toà đã có trần) từ kỳ 09/2026.
- Màn của chủ: `/settings/finance/cam-ket-chi` (**Cam kết chi**).

**Hạng mục "công an" là TIỀN CÔNG AN, không gồm làm tạm trú** (chủ chốt 27/09/2026): bộ khớp tên
`fee_type_matches('cong_an', …)` loại dòng có chữ "tạm trú"; bản TS `feeTypeMatches` /
`FIXED_EXPENSE_CATEGORIES` giữ cùng luật.

## Mức cảnh báo khoản chi

Chủ công ty mở `/settings/general` → tab **Thu chi** → thẻ **Mức cảnh báo khoản chi**:

- Đặt số dương: khoản chi từ mức này trở lên vẫn vào sổ quỹ đủ số tiền, kèm cảnh báo trên phiếu và báo cho chủ công ty.
- Bấm **Bỏ mức cảnh báo**: không cảnh báo theo số tiền nữa (cảnh báo hoa hồng, cam kết, trần vẫn còn).
- Chỉ chủ sở hữu tổ chức đổi được, qua `set_ie_auto_approve_threshold_v1`. Đây chính là ngưỡng tự duyệt cũ, đổi nghĩa thành
  mức cảnh báo; tên hàm và cột giữ nguyên.
- Công tắc **Tự động duyệt thu chi** và các công tắc cũ khác của tab này đã gỡ khỏi màn hình.

## Luồng request phía máy chủ

```mermaid
flowchart LR
  M["Người lập tạo giao dịch thuộc engine"] --> E["Engine chụp rule + candidates"]
  E --> P["PENDING_APPROVAL"]
  P --> I["Nút Chi / Thu ở Thu chi (web) hoặc hộp chờ (Hermes)"]
  I -->|Chi| X["POSTED/APPROVED + tác động sổ atomic"]
  I -->|"Từ chối — chỉ qua RPC, web không có nút"| R["REJECTED"]
  M -->|Huỷ khi chưa chi| W["CANCELLED"]
```

- Bảng `approval_requests`, quy tắc duyệt, `list_my_pending_approvals_v1`, `decide_financial_request_v2`,
  `withdraw_financial_request_v1` vẫn chạy ngầm: chốt sổ tổng lợi nhuận đòi phiếu có yêu cầu đang chờ, Hermes đọc hộp chờ
  này. Web không có màn riêng.
- Quyết định dùng compare-and-swap; vào sổ diễn ra trong cùng transaction; retry dùng idempotency, không tạo bút toán đôi.
- **Phiếu chi theo sổ tổng lợi nhuận** chi ở Thu chi hoặc ngay trong hộp của trang Chia lợi nhuận, chỉ từ đúng sổ quỹ đã chọn
  lúc lập. Luật ai được chi xem `12-co-dong-loi-nhuan.md` §5.
- Các hàm chi, hoàn tác, huỷ phiếu khoá theo một thứ tự: phiếu → công ty (`app_private.lock_org_for_decision_v1`) → sổ quỹ,
  bút toán, chứng từ; các lượt này của cùng công ty vì vậy xếp hàng. Hàm mới ghi `income_expense_postings` cũng phải khoá công ty
  trước `authorize_tenant_action_v3` và trước sổ quỹ, nếu không hai lời gọi cùng lúc khoá chéo nhau (40P01). Những hàm đã biết chưa
  theo thứ tự này ghi ở đầu migration `20261222073146`.

## Khi công tắc còn tắt

Dùng khi `thu_chi.mot_duong.v1` = `OFF` (trước lúc bật, hoặc sau khi lùi). Bộ máy chi quyết trạng thái sinh của phiếu:

- Cờ `spend.engine.v1` và `spend.cashbook_chi.v1` = `ON` từ 27/09/2026 (migration `20260926172614`). Trong cam kết / dưới
  trần ⇒ `APPROVED`; vượt, chưa ký cam kết, chưa khai trần ⇒ `UNAPPROVED`, kể cả người có quyền duyệt. Hạng mục từng phiếu:
  người lập có quyền duyệt ⇒ `APPROVED`; `force_approval` hoặc tổng ≥ ngưỡng ⇒ `UNAPPROVED`. Một dòng chờ ⇒ cả phiếu chờ.
- **G6**: ở ba cửa Thanh toán (`pay_period_fee`, `pay_utility_bill`, `generate_special_fees_v1`), người lập không phải chủ sổ
  / CUSTODIAN / OPERATOR của sổ chi ⇒ phiếu về `UNAPPROVED`.
- Chi một phiếu `UNAPPROVED` (`thu_chi_chi_v1` hoặc cửa cũ) đòi `income_expenses.approve`.
- **Câu 25** (chủ chốt 21/10/2026, migration `20261021231237`): phiếu chi từ ngưỡng trở lên thì người lập không có quyền
  duyệt không tự duyệt được. Hàm luật `app_private.ie_self_approve_over_threshold_blocked_v1`; bị chặn ⇒ 42501 + HINT
  `ie_self_approve_over_threshold`. Web không hỏi trước cổng `ie_self_approve_gate_v1` nữa (25/12/2026).

## Xử lý sự cố

- **Phiếu nằm ở Chưa chi, bấm Chi không được:** rê chuột vào nút mờ hoặc mở phiếu để đọc lý do của máy chủ (chưa giữ sổ, thiếu
  ảnh, sổ đã chốt, tháng cũ đã chốt lợi nhuận…). Web hỏi `thu_chi_thao_tac_v1`, cùng hàm kiểm với cửa Chi.
- **Phiếu bị nhắc vượt mức dù số tiền nhỏ:** lý do nằm ở câu cảnh báo (vượt cam kết, tháng chưa ký, vượt trần). Xem thẻ
  **Máy chấm thử** ở màn Cam kết chi.
- **Chi nhầm:** dùng **Hoàn tác** (về Chưa chi) hoặc **Huỷ**. Không sửa trực tiếp `approval_status` hay sổ quỹ.
- Hộp chờ (Hermes) rỗng: request có thể không chỉ định người dùng hiện tại, đã được quyết định hoặc tài khoản/binding đã bị off-board.

Xem [hướng dẫn Thu chi](../huong-dan-su-dung/03-quan-ly-van-hanh/thu-chi/) và [authorization status](../authorization/README.md).
