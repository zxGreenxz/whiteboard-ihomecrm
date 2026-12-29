# Biến động số dư

Chỉ **super admin** được mở hộp tin toàn hệ thống tại `/bien-dong-so-du`. Máy chủ kiểm tra `is_super_admin()`. Bộ chọn công ty chỉ xác định nơi gắn sổ và cài đặt đối soát. Chủ công ty và nhân viên có thể dùng các phần được cấp quyền trong Thu chi và Thu tiền.

## Từ tin ngân hàng đến phiếu thu

Trang tổng cho biết ngân hàng đã gửi gì. Để ghi nhận hóa đơn hoặc ghép phiếu, mở **Thu chi → Đối soát** trong đúng công ty. Không cộng các tin làm doanh thu. Cùng một lần chuyển tiền có thể được báo qua nhiều kênh.

### Thiết lập lần đầu

1. Super admin mở **Nguồn kết nối** (trên điện thoại chọn **Nguồn**). Nếu chưa có nguồn, bấm **Thêm nguồn** hoặc dấu **+**. Kết nối Android hoặc Gmail theo hướng dẫn bên dưới. Dùng **Tin đã ẩn** để tìm tin thử. Cần tin báo tiền vào thực tế để tìm được tài khoản.
2. Kiểm tra đúng công ty. Để dò riêng một nguồn, chọn **Kết nối tài khoản**, chọn nguồn điện thoại hoặc email rồi bấm **Dò nguồn này**. Bước 2 hiện các tài khoản nhận đang chờ chọn sổ của nguồn đó và giữ danh sách đã gắn. Chọn **Xem tất cả nguồn** để bỏ bộ lọc. Nút **Tìm tài khoản** hoặc **Tìm lại tài khoản** dò mọi nguồn đang bật phù hợp với công ty. Trang tự cập nhật sau mỗi 10 giây trong lúc tìm. Phạm vi từ ngày 09/10/2026 tới ngày hiện tại, chia từng đợt tối đa 90 ngày. Số tin đang dò có thể gồm cả thư không phải giao dịch.
   - Với mẫu email báo số dư song ngữ của ACB, hệ thống đối chiếu tài khoản, chiều tiền, số tiền, số dư và ngày giữa hai phần. Chỉ báo có trùng khớp mới dùng để gắn sổ. Dòng tổng đài miễn phí đúng mẫu được giữ riêng với quảng cáo. Ngày chốt số dư và giờ trong nội dung chuyển khoản không được dùng làm giờ ngân hàng. Nếu email chỉ có ngày chốt số dư, đối soát dùng giờ nhận tin của nguồn.
3. Đối chiếu ngân hàng, đuôi tài khoản và tên nguồn với thông tin đang dùng. Chọn đúng **Sổ quỹ** và bấm **Gắn sổ**. Xem lại nguồn, ngày bắt đầu và sổ trong hộp xác nhận. Số tin trùng với phiếu cùng ngày, cùng số tiền chỉ dùng để gợi ý. Nếu thiếu đuôi, chỉ xác nhận khi đã kiểm tra nguồn thực sự chỉ nhận một tài khoản. Nếu trùng đuôi hoặc nguồn ngừng hoạt động, kiểm tra lại trước khi gắn.
4. Chủ công ty bật **Dò tiền vào** để tìm khoản có thể khớp. Khi dò đang tắt, chủ có quyền xem đối soát vào **Thu chi → Cài đặt đối soát** để bật lần đầu hoặc bật lại. Khi dò đã bật, dùng **Thu chi → Đối soát → Cài đặt**. Bật thêm **Cho xác nhận ghép** để chủ và người có quyền được ghép. Tắt dò cũng tắt các tùy chọn còn lại. Super admin không đồng thời là chủ chỉ có thể tắt dò. Các nút không cấp thêm quyền xem sổ hoặc quyền thu.
5. **AI đối soát** là tùy chọn. Khi có nhiều khoản tương tự, hệ thống có thể nhờ 9router so tên người chuyển với tên khách. Khi bạn bấm **Gửi cả ảnh bill cho AI**, web giữ trọn khung, đổi sang JPEG, giới hạn cạnh dài 1.600 điểm ảnh và dung lượng 2 MiB. Dữ liệu ẩn của tệp được loại bỏ. Mọi nội dung nhìn thấy trên ảnh đều có thể được gửi. Chọn ảnh chỉ có biên lai, tránh ảnh chứa mã xác thực, mã QR riêng tư hay thông tin không liên quan. Không dựa riêng vào kết quả AI để ghi thu.

### Tự ghép theo giờ bill MB

Chủ công ty quản lý **Tự ghép theo giờ bill MB** trong **Thu chi → Đối soát → Cài đặt**. Chỉ công ty duy nhất đã cấu hình và yêu cầu nâng cấp được bật sẵn khi phát hành. Mọi cấu hình mới mặc định tắt. Cần bật **Dò tiền vào**, **Cho xác nhận ghép** và **AI đối soát** trước. Tắt một trong ba mục sẽ dừng tự ghép cho đến khi chủ bật lại.

CRM xét ảnh phiếu thu chuyển khoản đã ghi sổ trong 90 ngày gần nhất. Với sổ đã kết nối bộ đọc trên máy chủ iHome, hệ thống vẫn dò khi đóng CRM hoặc tắt máy cá nhân. Khi hết việc, máy chủ kiểm tra lại sau một phút. Tin ngân hàng phải đến và được chuẩn hóa trước khi có thể ghép. Trên CRM đang mở, thiết bị của chủ có quyền vẫn ưu tiên đọc phiếu đang xem và các khoản trùng số tiền. Cả hai cùng kiểm tra trạng thái trước khi ghi để tránh ghép hai lần. Ảnh không được gửi sang dịch vụ AI bên ngoài trong luồng này.

Nếu ảnh không đủ rõ, nhóm phiếu được giữ để kiểm tra. Máy chủ sẽ xét lại khi phiên bản nhóm thay đổi, chẳng hạn có ảnh hoặc báo có mới. Khi tắt tự ghép, kể cả kết quả đang đọc cũng không thể ghi. [Hướng dẫn vận hành máy chủ](../../infra/bank-bill-worker/README.md).

- CRM so số tiền, sổ MB, ngày thu, giờ ghi trên biên lai thành công, tài khoản nhận và tên khách trong hợp đồng. Nếu ngân hàng chỉ báo đến phút thì dùng đúng phút đó theo giờ Việt Nam. Nếu ngân hàng có giây thì cả giây cũng phải trùng. Khi tài khoản bị che, cần đuôi số khớp duy nhất trong các tài khoản MB đang dùng.
- Cùng số tiền, khác giờ vẫn ghép được khi mỗi bill chỉ đúng một khoản và mỗi khoản chỉ thuộc một phiếu. Hai khoản cùng phút, chỉ thấy giờ trên thanh điện thoại, ảnh mờ, ảnh dùng lại, nhiều ảnh hoặc thiếu bằng chứng thì cần kiểm tra. Các phiếu cùng sổ, ngày và số tiền được xét chung. Nếu chưa đủ dữ kiện cho cả nhóm, CRM giữ nguyên nhóm.
- Dừng để người dùng kiểm tra khi ảnh ghi chuyển hộ, mã phòng trên báo có khác phòng thu hoặc tài khoản trên ảnh mâu thuẫn với bất kỳ chữ số nào của báo có. Nếu đọc được ngày giờ nhưng chưa đủ bằng chứng, chi tiết phiếu hiện **Giờ đọc từ ảnh** để đối chiếu thủ công. Các mẫu có thứ trong tuần, mã giao dịch sau giờ hoặc ngày in sát giờ chỉ dùng để gợi ý. Nếu trên ảnh có thứ, CRM so lại thứ với ngày. Dòng này chưa xác nhận đã thu.
- Mở chi tiết phiếu đã tự ghép để xem nhãn **Tự ghép theo giờ trên bill**, giờ chuyển trên ảnh, giờ ngân hàng và thời điểm xác nhận. Ghép chỉ ghi liên kết đối soát, giữ nguyên khoản thu, số dư và công nợ. Nếu phát hiện sai, người có quyền chọn **Gỡ ghép** và ghi lý do. Hệ thống không tự ghép lại phiếu đã gỡ.

### Chọn đúng việc cần làm

| Tình trạng | Thao tác | Cách kiểm tra |
| --- | --- | --- |
| Có báo có, chưa có phiếu | **Xem tiền vào chưa có phiếu** → chọn ngày và **Sổ nhận** → **Áp dụng**. Đối chiếu tên, tòa nhà, phòng, kỳ, số còn nợ. Chỉ chọn **Mở Thu tiền** trên dòng đã kiểm tra. | Màn Thu tiền kiểm tra lại hóa đơn và sổ. Nếu được hỏi, chọn đúng hình thức. Kiểm tra ngày, số tiền và sổ. Bấm **Thu** một lần. Với khoản đủ tiền, kiểm tra **Đã thu đủ**. |
| Vừa ghi thu | Trong **Đã lưu phiếu thu**, đối chiếu khoản báo có. Nếu có yêu cầu kiểm tra riêng thì hoàn tất kiểm tra trước. Bấm **Ghép với khoản này** khi chắc chắn. | Kiểm tra **Đã ghép**. Nếu không có nút ghép nhanh, tìm lại phiếu trong Thu chi. |
| Đã có phiếu | **Đối soát phiếu đã thu** → **Phiếu thu chuyển khoản**. Chọn **Gợi ý khớp**, **Cần kiểm tra** hoặc **Tất cả**. Mở đúng mã phiếu, so báo có và ảnh. Chọn **Ghép với khoản này**, chọn lý do nếu cần, rồi **Xác nhận**. | Vào **Đã ghép** kiểm tra mã phiếu. Không thu lại hóa đơn. |
| Chưa có gợi ý phù hợp | Kiểm tra đúng nguồn, ngày, sổ, quyền và số còn nợ. Xem cả **Tin đã ẩn**. Khi đã xác minh tiền thực nhận và chưa có phiếu, có thể mở hóa đơn → **Ghi nhận thanh toán**, chọn đúng phương thức và sổ, ghi đúng số thực nhận rồi lưu. | Kiểm tra phiếu và số còn phải thu. Chỉ đối soát khi có dữ kiện phù hợp. |
| Ghép nhầm | **Thu chi → Đối soát → Đã ghép**, mở phiếu, chọn **Gỡ ghép**, chọn lý do và **Xác nhận**. | Phiếu thu vẫn còn. Gỡ ghép không hủy phiếu, không hoàn tiền và không sửa công nợ. Sai nghiệp vụ thu phải xử lý phiếu riêng theo quyền. |

- **TK** là chuyển khoản, **TT** là thanh toán. Chỉ các dòng phù hợp mới được dò. **TM** là tiền mặt. Dò có trên hộp thu một hóa đơn, thu nhiều hóa đơn và màn Thu tiền. Mỗi dòng của đợt thu phải được kiểm tra riêng.
- Nhiều phòng cùng nợ một số tiền có thể cho nhiều gợi ý. Nếu chưa xác định được phòng, không chọn đại. Mở Thu tiền từ gợi ý chỉ điền trước sau khi kiểm tra lại. Hết 5 phút, tải lại màn hình hoặc đổi công ty có thể phải mở lại từ danh sách.
- Nếu sổ phục vụ nhiều nhà mà bạn không có đủ quyền, kiểm theo từng phiếu trong phạm vi được xem. Dò rộng hơn chỉ thay đổi phạm vi tìm kiếm. Không dùng thao tác này để hợp thức hóa khoản lệch.
- **Gắn tiếp** bổ sung kênh còn thiếu. **Đổi sổ** cũng ảnh hưởng tin cũ. **Ngừng gắn** đóng liên kết từ hiện tại. Kiểm tra lại các khoản bị chuyển sang trạng thái cần kiểm tra. Mất kết nối giữa các bước thì xem lại kênh đã gắn trước khi chọn **Tiếp tục**.
- Nếu chưa xác định kết quả lưu, kiểm tra lịch sử hóa đơn và danh sách phiếu trước khi thử lại. Không bấm thu lần nữa chỉ vì chưa thấy trạng thái ghép.

## Các màn hình

- **Tin nhận được** mặc định hiển thị tin có chiều vào hoặc ra và số tiền dương. **Tin đã ẩn** giữ tin thử, tin chưa tách được hoặc thiếu dữ kiện. Chọn loại **Tin thử** cũng mở danh sách này. Các tin ẩn không tăng bộ đếm giao dịch và không báo tin mới. Bấm một dòng để xem chi tiết. Trên điện thoại, bấm thêm để tải bản gốc.
- Chọn nguồn, loại tin, tên nguồn hoặc mã sự kiện và ngày nhận theo giờ Việt Nam. Mỗi lần lấy tối đa 25 tin. Nếu không có tin phù hợp, web tự đọc tiếp tối đa 4 lô kể cả lô đầu. Chọn **Sau** hoặc **Trang sau** để tìm tiếp. Tổng hôm nay chỉ tính các báo có hoặc báo nợ trong tối đa 100 tin mới nhất, có cảnh báo khi chưa đủ.
- **Nguồn kết nối:** tạo nguồn loại **Điện thoại Android** hoặc **Gmail**, cấp lại khóa, tạm dừng hoặc thu hồi. Khóa chỉ hiện sau lần tạo/cấp lại; với điện thoại thì sao chép vào iHome Gateway, với Gmail thì nằm sẵn trong script phải dán trước khi đóng. Khóa cũ mất hiệu lực khi cấp lại; thu hồi là vĩnh viễn, không xóa tin đã nhận.
- **Vận hành:** trạng thái tiếp nhận, địa chỉ nhận đã cấu hình, hướng dẫn kết nối Gmail.

Khi trang đang được xem, danh sách ở trang đầu cùng thông tin nguồn và vận hành tự cập nhật mỗi 15 giây; các trang tin cũ và nội dung chi tiết không được tải lại định kỳ.

## Kết nối điện thoại

1. Bấm **Tải app Android** ở đầu trang để tải APK iHome Gateway (bản release đã ký) rồi cài trên điện thoại Android 8 trở lên.
2. Mở **Nguồn kết nối → Thêm nguồn**, chọn **Điện thoại Android**, nhập tên dễ nhận diện.
3. Sao chép địa chỉ webhook và khóa một lần vào iHome Gateway. Nếu chưa thấy địa chỉ webhook được xác nhận, hoàn tất cấu hình máy chủ trước.
4. Chọn SMS hoặc các ứng dụng được phép chuyển thông báo; cấp quyền trên Android và bật chuyển tiếp. Phần lớn ngân hàng báo biến động bằng thông báo của app ngân hàng, nên cần bật **chuyển thông báo** và chọn app ngân hàng, không chỉ SMS.
5. Gửi tin thử, làm mới trang tổng và mở chi tiết để xác nhận nguồn nhận đúng. Tin thử được ghi rõ là dữ liệu giả lập.

## Kết nối Gmail

Gmail được nối bằng **Google Apps Script chạy trong chính tài khoản Google nhận email ngân hàng**. CRM không giữ mật khẩu Gmail hay mật khẩu ứng dụng; script chỉ mang khóa nguồn như điện thoại.

1. **Nguồn kết nối → Thêm nguồn**, chọn **Gmail**, đặt tên.
2. Trong hộp thoại hiện ra, chọn lấy **email từ các ngân hàng** (tên miền ngân hàng phổ biến) và/hoặc **nhãn Gmail tự gắn** (tạo bộ lọc Gmail gắn nhãn cho thư muốn chuyển). Bấm **Sao chép script**.
3. Mở script.google.com bằng đúng tài khoản Gmail đó → **Dự án mới**, xoá mã mẫu, dán script, **Lưu**.
4. Chọn hàm `caiDat` → **Chạy** → cấp quyền (Nâng cao → Đi tới dự án → Cho phép; đây là script của chính chủ tài khoản). Google mô tả quyền là "đọc, soạn, gửi và xoá email" vì dịch vụ `GmailApp` chỉ có một mức quyền đầy đủ; script chỉ đọc thư và gửi email ngân hàng về CRM.
5. Trong vài phút nguồn hiện "Gmail · script đã kết nối" kèm nhịp quét và số phút đã dùng trong ngày.

Nhịp quét: ban ngày **1 phút/lần**, **00:30–06:30 là 10 phút/lần** (hẹn giờ quay lại 1 phút đúng 06:30). Tài khoản Google thường chỉ được chạy script tự động **90 phút/ngày cho mọi script của tài khoản** (gói Google One/Gemini không nâng hạn mức này; chỉ Google Workspace mới được 6 giờ). Khi script này đã dùng khoảng 60 phút trong ngày, nó tự giãn **5 phút/lần** tới hết ngày; script khác trong cùng tài khoản cũng ăn vào 90 phút đó. Khóa bị tạm dừng/thu hồi (CRM trả 401/403) thì script giãn **30 phút/lần**, ném lỗi để Google gửi mail báo chủ, và tự quay lại nhịp thường khi khóa dùng lại được.

Cách script không làm mất hoặc gửi trùng thư:

- Lần đầu chạy lấy thư của 24 giờ trước. Mỗi lượt lật hết các trang kết quả Gmail (50 luồng/trang), gửi thư cũ trước, dừng sau 4 phút (Google cắt cứng ở 6 phút) và lưu tiến độ giữa chừng; lượt sau gửi tiếp.
- Con trỏ chỉ tiến tới thư cuối đã gửi xong; CRM lỗi tạm thời (5xx) thì lượt sau gửi bù. Thư có giờ gửi sớm hơn giờ tới hộp thư tối đa 6 giờ vẫn được lấy.
- Danh sách thư đã gửi chỉ giữ thư còn trong cửa sổ quét, chia 5 ô nhớ (mỗi ô Google cho 9 KB).
- CRM trả 400 (lệch định dạng) thì script dừng và báo lỗi, không bỏ qua thư. 409 thì script gửi thử một tin báo sống: báo sống được nghĩa là thư đó đã lưu từ trước (bỏ qua); không được nghĩa là khóa đang gắn với bản script khác (dừng và hướng dẫn cấp lại khóa).

Gỡ: chạy hàm `goCaiDat` trong Apps Script (giữ mã thiết bị để cài lại trong cùng dự án) và **Thu hồi** nguồn trên CRM. **Cấp lại khóa** nguồn Gmail đồng thời gỡ gắn bản script cũ: dán script mới vào đúng dự án đang chạy rồi chạy lại `caiDat`; nếu dán vào dự án mới thì chạy `goCaiDat` ở dự án cũ để không tốn hạn mức. Thẻ nguồn Gmail báo khi hơn 30 phút không nhận tin từ script. Script chứa khóa: không chia sẻ.

## Tách số tiền

Máy chủ (`bank-event-admin`) giải mã từng tin của trang danh sách và tách chiều tiền, số tiền, số dư, 4 số cuối tài khoản, nội dung và thời điểm theo mẫu chung của tin ngân hàng Việt Nam (`supabase/functions/_shared/bank-events-parse.ts`). Bộ tách chạy lúc đọc nên sửa bộ tách là áp dụng cho cả tin cũ. Bộ tách chỉ đọc 3.000 ký tự đầu của tin; khi tin vừa có từ khoá tiền vào vừa tiền ra mà không có dấu +/− thì để trống chiều tiền thay vì đoán. Mẫu lạ có thể tách sai hoặc không tách được: đối chiếu với nội dung nguyên văn ở chi tiết. Đây chỉ là hiển thị để theo dõi, chưa dùng để xác nhận thanh toán hay ghi sổ.

## Giới hạn và dữ liệu nhạy cảm

SMS có thể bao gồm OTP và tin cá nhân. Danh sách chỉ nhận phần đã tách (số tiền, số dư, nội dung chuyển khoản, 4 số cuối tài khoản), không nhận nội dung nguyên văn; bản mã không rời Edge. Mỗi lần xem danh sách có tóm tắt được ghi dấu vết đọc kèm bộ lọc/trang và số tin; cùng người, cùng bộ lọc chỉ ghi một lần mỗi 10 phút (danh sách tự làm mới 15 giây/lần). Mở chi tiết ghi dấu vết từng lần. Chỉ mở chi tiết qua API đã xác thực. Khóa cấp nguồn và script Gmail nằm trong bộ nhớ màn hình trong thời gian hộp thoại mở, không lưu vào localStorage hoặc cache mutation. Đổi tài khoản hoặc rời trang phải bỏ dữ liệu cũ; các query có mã người dùng trong khóa cache.

Khóa của nguồn điện thoại không gửi được email và khóa của nguồn Gmail không gửi được SMS/thông báo; máy chủ từ chối (403) loại tin không đúng loại nguồn.

Nguồn giữ dấu vết thiết bị và công ty nếu đã được xác minh để có thể phân quyền tổ chức sau. Hộp tin không tự gắn nguồn vào công ty đang chọn. Việc gắn sổ, ghi thu và ghép phiếu là ba thao tác riêng. Tìm kiếm chỉ dựa trên tên nguồn/mã sự kiện, không tìm trong nội dung mã hóa. Android hoặc ngân hàng có thể ẩn nội dung thông báo; không phải ngân hàng nào cũng gửi email cho từng giao dịch.

## Nhịp xử lý tài khoản

Lịch `bank-rec-dispatch` giữ các mốc năm phút. Ở phút xen, lịch chỉ gọi lại bộ điều phối khi có lô thủ công sẵn sàng, thiết bị còn phù hợp và không còn vé hay lượt xử lý hiệu lực. Mỗi lần cấp tối đa 100 vé theo thứ tự chung. Lịch không bảo đảm 100 tin mỗi phút. Phân tích tài khoản chỉ phục vụ đối soát, tách biệt với bộ tóm tắt hộp tin.

## Nguồn triển khai và kiểm chứng

- Giao diện: `src/pages/bank-events/BankEventsPage.tsx`, hộp kết nối Gmail `src/pages/bank-events/GmailSetup.tsx`. Nút tải trỏ tới APK ở GitHub Release theo hằng `gatewayApk`; phát hành bản mới thì đăng release từ artifact ký của CI rồi đổi hằng này.
- Phần đối soát dùng `src/pages/bank-events/ReceivingAccounts.tsx`, `src/components/bank-reconcile/` và `src/lib/bank-reconcile/`. Hai đường dẫn nhanh là `/income-expense?doi-soat=tien-vao` và `/income-expense?doi-soat=phieu-thu`. Quyền được kiểm lại ở trang đích và máy chủ.
- Script Gmail: `src/lib/bank-events/gmailScript.ts`; test Deno `supabase/functions/bank-event-ingest/gmail-script.test.ts` chạy đúng script trên Google giả lập rồi đưa tin qua handler nhận thật.
- Service/validation: `src/lib/bank-events/service.ts`; truy vấn theo tài khoản: `src/hooks/bank-events/useBankEvents.ts`.
- Guard: `src/components/auth/RequireSuperAdmin.tsx`; navigation dùng `superAdminOnly` trong capability registry.
- API quản trị: `bank-event-admin`; API kiểm lại JWT và tier super admin ở mỗi yêu cầu.
- SQL: `20261009042140_bank_event_raw_inbox.sql` và `20261009103855_bank_event_gmail_nguon_va_tom_tat.sql` (loại nguồn, loại tin email, bản mã cho tóm tắt); test PGlite `scripts/__tests__/bank-event-*-sql.test.mjs`.
- Test trình duyệt fixture: `.e2e-fleet/specs/bank-events.spec.ts`. Fixture chỉ dùng dữ liệu giả; kiểm này không thay bằng chứng JWT/RLS thật, nhận SMS từ thiết bị hay chạy Apps Script thật.

Khi API báo chưa xác định kết quả ghi, tải lại danh sách trước khi thử lại. Nếu nguồn đã tạo nhưng khóa chưa được giữ, dùng **Cấp lại khóa**; không thử tạo thêm nguồn một cách tự động.

### Ghi chú về dữ liệu ảnh

Vì tương thích với máy chủ, yêu cầu đọc ảnh vẫn có `maskRev = user-1`. Cả ứng dụng cũ lẫn mới đều dùng giá trị này. `masked_by` chỉ xác định người gửi yêu cầu tạo kết quả đọc. Hai trường này không chứng minh nội dung đã được che hoặc cắt. Ảnh mới giữ trọn khung. Bộ nhớ đệm phân biệt theo công ty, nội dung JPEG thực gửi, mô hình và phiên bản xử lý.
