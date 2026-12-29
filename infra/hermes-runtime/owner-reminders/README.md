# Việc riêng của chủ trong Hermes

Chủ tài khoản dùng cùng mã việc trên Zalo riêng và trong ứng dụng Hermes Agent trên iPhone hoặc Android. Lịch sử trò chuyện phụ thuộc hồ sơ đăng nhập. Sổ việc không thay thế bảng việc CRM, Kanban hay lịch bài học hiện có.

## Các phần triển khai

| Phần | Việc cần làm | Điều kiện qua phần |
|---|---|---|
| P0 | Bảo toàn bản đang chạy. Thử bản mới cách ly. | Khôi phục bản sao, so sánh cấu hình và lịch, kiểm giới hạn tài nguyên, nhận diện đúng chủ. |
| P1 | Một sổ việc, công cụ cho chủ, lịch theo giờ Việt Nam và giao Zalo riêng. | Hai phiên đọc cùng mã. Hoãn, xong và chỉnh giờ có kiểm phiên bản. Lỗi hoặc khởi động lại không tạo thêm tin. |
| P2 | Thông báo ứng dụng trên iPhone và Android. | Ghép máy qua kết nối chính hãng, kiểm hết hạn phiên, thu hồi, khóa máy và chống báo trùng trên từng máy thật. |
| P3 | [Báo cáo cá nhân từ công việc iHome](crm/README.md). | Kiểm quyền, kỳ báo cáo, mẫu số, trường hợp thiếu nguồn và so sánh với CRM. Thử không gửi trước. |
| P4–P5 | [Đối chiếu COROS và Mi Fitness ngoại tuyến](health/README.md). | Chỉ đọc phạm vi đã cấp, kiểm nguồn trùng, ngày thiếu dữ liệu, thu hồi. Dữ liệu sức khỏe nằm ngoài sổ việc và CRM. |
| P6 | [Phạm vi của lịch, thư và tệp](personal/README.md). Chưa nối Google. | Kiểm quyền từng kết nối. Không gửi thư, mời người, chia sẻ tệp hay tạo lịch thật khi chưa có yêu cầu cụ thể. |

## Bảo toàn trước phát hành

1. So phiên bản và mã băm các tệp kênh Zalo với bản phát hành. Kiểm trạng thái các trợ lý, Dashboard, lịch đang bật, dung lượng RAM và đĩa. Dùng [lệnh inspect](../../hermes-zalo-native/README.md) với hồ sơ chủ và giới hạn 0. Chỉ lưu kết quả tổng hợp. Kiểm tra trên đĩa chưa xác nhận trạng thái mạng hoặc điện thoại.
2. Sao lưu riêng dữ liệu ứng dụng bằng SQLite Backup API trong chế độ chỉ đọc và lưu lịch, phiên, bộ nhớ, mã plugin. Mã hóa trước khi chuyển ra khỏi máy, bảo vệ khóa theo tài khoản hệ điều hành. Tách thông tin đăng nhập khỏi bản kiểm thử. Kiểm tính toàn vẹn SQLite, nội dung theo mã băm, từ chối bản sao bị thay đổi. Không chạy dịch vụ trên bản khôi phục.
3. Ghi cấu hình gốc ở vùng riêng có quyền hạn chế trên máy chủ trước khi sửa. Thử phục hồi đúng từng byte ở vùng tạm cách mạng. Không ghi đè phiên hay quay lui tệp dữ liệu đang được dùng để sửa lỗi cấu hình.
4. Thử với hồ sơ trống trên hệ thống tệp chỉ đọc, mạng bị tắt, bộ nhớ và số tiến trình bị giới hạn. Dữ liệu giả, không gắn home của chủ, tệp xác thực hoặc socket điều khiển Docker. Kiểm riêng nhận diện đăng nhập, phiên nhiều thiết bị và khả năng chạy dưới tải.
5. Giữ nguyên gateway Zalo và Dashboard đang dùng ở phiên bản 0.22.2. Kiểm bản 1.1.1 bằng mã nguồn tại `4f19896848cf7d09d934ec99c12f1c2e6c7de6ec` và [connector được ghim](https://github.com/NousResearch/hermes-official-plugins/tree/104633dfa7e0f3a8e9fe20462ddc7dd3f16c0060/hermes-mobile-app-connector). Bản thử tự đóng gói cần biên nhận riêng. Không nâng tại chỗ, dùng chung home, sao chép lịch hay ghép plugin mới vào bản cũ.
6. Tắt giao tự động khi phục hồi. Đối chiếu các lượt đã bắt đầu gửi. Bản sao không thể cho biết các tin đã rời máy sau thời điểm sao lưu. Không phát lại lượt cũ để kiểm tra.

Mỗi phần được phản biện, sửa và kiểm lại trước khi tiếp tục. Đánh giá toàn bộ bản phát hành trước khi thay đổi hệ thống thật. Chỉ ghi nhận đã báo trên màn hình khóa khi có quan sát từ chính thiết bị.

## Sổ riêng và trạng thái gửi

Chế độ hiện tại **chỉ kiểm tra trên máy chủ, không gửi tin thật**. Thiếu giấy phép vận hành bên ngoài hồ sơ thì bộ nhắc vẫn báo tình trạng hoạt động, sổ vẫn dùng được và những lượt đến hạn được ghi là chưa gửi. Bật lại không phát bù. Không có lệnh chat để bật đường gửi.

- Sổ cố định ở `$HERMES_HOME/plugin-data/ihome-owner-reminders/owner.sqlite3`, thư mục riêng 0700 và tệp 0600. Không dùng thư mục tạm theo phiên nạp plugin. Sao lưu đang chạy qua SQLite Backup API. Nếu plugin đã bật mà thiếu sổ, dừng, không tự tạo sổ trống. Lần cài đầu dùng SQLite phiên bản lược đồ 2, từ chối tệp phiên bản khác. Giữ bộ đếm số bản xem trước độc lập với số lượt gửi. Khi phục hồi, kiểm mức số cao nhất đã cấp và vô hiệu hoá các bản xem trước cũ trước khi sử dụng lại.
- Cài plugin từ `plugin/` và móc khởi động từ `hook/` trong hồ sơ chủ. Khởi động bằng `gateway:startup` trên bản Hermes đã kiểm. Không đổi sáu tệp Zalo, worker, cron bài học hay hồ sơ quản lý. Khi nâng bản, phải thử lại vì bộ định giờ dùng API nội bộ của gateway.
- Một việc có mã ổn định. Cả hai phiên đọc cùng sổ. Sửa theo phiên bản để chặn cập nhật đè. Đổi tên không tạo lượt nhắc mới. Hoãn và dời một kỳ giữ lịch các kỳ sau. Lịch tháng có lựa chọn bỏ tháng thiếu ngày hoặc lấy ngày cuối tháng. Ngày làm việc theo thứ Hai đến thứ Sáu, khai báo ngày loại trừ tường minh. Giờ Việt Nam, riêng khoảng yên tĩnh có thể đi qua nửa đêm.
- Mỗi lượt có một hàng chờ cho từng kênh đã chọn. Giữ quyền nhận việc 15 giây. Kiểm kết nối trong 5 giây trước khi ghi ý định gửi, kiểm lại danh tính, phiên bản giờ hẹn và thời hạn 10 phút. Việc kiểm kết nối không xác nhận kênh hết cách ly. Giao dịch SQLite kết thúc trước khi chờ mạng.
- Sau khi bắt đầu gửi, chỉ thử lại nếu giao thức xác định chưa gọi nhà cung cấp. Mã yêu cầu và nội dung bất biến. Trạng thái chưa rõ kết quả sẽ không được gửi lại. Khi khởi động lại, lượt đang gửi không có biên nhận sau 120 giây chuyển sang chưa rõ. Nhịp kiểm 12 giây, tối đa ba lượt có biên nhận liên tiếp. Tình trạng quá 90 giây không có nhịp được coi là gián đoạn.
- Trên máy chủ, dùng `python3 -B -I ops/inspect_receipts.py <thư-mục-sổ>` bằng tài khoản sở hữu sổ để xem số lượng. Thêm `--code CN-XXXXXXXX` khi cần tra mã yêu cầu. Không đưa mã gốc vào báo cáo công khai. Theo [quy trình đối soát của kênh](../../hermes-zalo-native/README.md), kiểm đúng lịch sử và biên nhận rồi mới quyết định. Không dò bằng thao tác gửi. Mất biên nhận có thể chặn cả cuộc trò chuyện Zalo cho tới khi đối soát.
- Nếu kênh mất quyền ngay trước khi gọi gửi, lượt nhắc được ghi nhận là chưa gọi. Khi đã có biên nhận mà SQLite bận, chỉ thử lưu biên nhận trong 60 giây với đúng mã giữ chỗ. Một biên nhận đến muộn chỉ được phép xác nhận lần gửi ban đầu. Tạm mất ngữ cảnh của gateway thì vòng theo dõi chờ xác minh lại.
- Tệp cấp phép phiên bản 2 khi được phê duyệt riêng phải nằm trong `/etc/ihome-owner-reminders` chỉ đọc, chủ sở hữu root, nhóm của tiến trình, mode 0440. Gắn cả thư mục nếu tạo container mới. Tệp gắn với đúng kênh, liên kết, định danh tệp sổ, mốc bắt đầu và mã lần cấp. Không cấp phép trong lần triển khai chỉ kiểm máy chủ.
- Từng lần chuẩn bị gửi phải ghi và đồng bộ bộ đếm `dispatch-watermark.json` bên ngoài SQLite, quyền 0600. Bộ đếm phải khớp định danh tệp, mã lần cấp và số thứ tự trong sổ. Thiếu hoặc lệch thì giữ tắt. Không sao lưu, chép theo hay tự tạo lại bộ đếm từ bản sao. Hai kênh cùng sổ phải dùng chung mã lần cấp.

## Cách dùng trong hai cuộc trò chuyện

- **Trên Zalo riêng**, nói “Mai 8 giờ sáng nhắc anh gọi cho bên vận chuyển”. **Trong app**, viết “Sổ riêng, nhắc anh 8 giờ sáng mai gọi cho bên vận chuyển”. Có thể dùng “Ghi vào sổ việc” thay cho “Sổ riêng”. Nếu chỉ trả lời “Sổ riêng” hoặc bổ sung giờ còn thiếu trong app, anh cần nhắn lại cả câu có cụm này. Câu “Sổ riêng, nhắc anh đặt lịch hẹn nha sĩ 9h mai” ghi vào sổ. Câu “Lịch hẹn nhé” tiếp tục theo lịch của Hermes và cần xác định nơi nhận. Lệnh tạo mới kiểm ngay lời vừa nhận và không tự dùng lựa chọn của lượt trước.
- Lịch hẹn của Hermes trên app tách riêng với sổ việc. Với lời nhờ nhắc chung, hướng dẫn ứng dụng hỏi chọn một trong hai. Trước khi thực hiện công cụ, phần mở rộng chặn sửa lịch qua `cronjob_manage` ở lượt app đã nhận diện rõ yêu cầu ghi sổ, có mã việc hoặc cần hỏi chọn cách nhắc. Lệnh liệt kê lịch và lượt riêng yêu cầu dùng lịch Hermes vẫn đi theo công cụ cũ. Đây là biện pháp chống nhầm trong lượt đã nhận diện, không kiểm soát mọi cách chạy lệnh của Dashboard. Không tự chép sự kiện, tạo cả hai hoặc hủy lịch đã có. Danh sách của sổ chỉ gồm việc trong sổ. Khi anh hỏi chung trên app, Hermes có thể hỏi anh muốn xem sổ riêng, lịch hẹn hay công việc iHome CRM. Khi đọc hoặc sửa theo mã thì không cần thêm “Sổ riêng”. Có lịch hẹn trong app chưa chứng minh đích giao là điện thoại.
- Dùng giờ Việt Nam thật cụ thể. Hermes cần hiện ngày, giờ tuyệt đối, lịch lặp, kênh đã chọn và tình trạng gửi. Nếu thiếu giờ, hỏi lại. Hẹn theo số phút được tính từ lúc nhận yêu cầu, không dời thêm theo thời gian chờ xác nhận.
- Đợi Hermes trả lời xong. Đọc kỹ từng mục, giờ và kênh. Gõ `ok 1` để chốt số 1 hoặc `ok 1 2 3 4` để chốt bốn số đang hiển thị. Thay số trong ví dụ bằng số của bản xem trước do sổ trả về. Có thể gõ `OK 1, 2.` hoặc chốt số 1 trước rồi chốt số 2 khi Hermes hiện lại phần còn chờ. Số tăng theo cả sổ. Nếu có số sai, trùng, hết hạn, hai chỉnh sửa cùng một việc hoặc phiên bản cũ, cả nhóm được chọn đều không ghi.
- Chỉ gõ trong đúng cuộc trò chuyện đã tạo bản xem trước, trong 10 phút tính từ lúc yêu cầu. Khi đã nói chuyện khác, đóng phiên hay máy chủ vừa khởi động lại, gõ `xem lại bản đang chờ` để mở lại nhóm gần nhất còn hiệu lực. Số cũ và thời hạn gốc được giữ nguyên. Nếu trước đó có mã dự phòng thì có thể gõ `Xác nhận CNF-XXXXXXXX` hoặc `Bỏ CNF-XXXXXXXX` với đúng mã đã nhận. Bỏ qua bản không muốn ghi, bản sẽ tự hết hạn.
- Đọc cả câu hỏi kèm theo bản xem trước. Nếu còn thiếu giờ cho một việc, số chỉ được cấp cho những mục đã đủ thông tin. Tên việc, mốc và số có thể xác nhận nằm trong khối “Sổ riêng”. Dòng đánh số do mô hình viết được đổi sang dấu đầu dòng. Khi cần kiểm lại sau khi đã trả lời câu hỏi khác, dùng `xem lại bản đang chờ`.
- Trong hồ sơ chủ, một dòng mới chỉ gồm `ok` kèm số dành riêng cho sổ. Gõ đúng cú pháp bên trên. Tin kiểu “ok 1 và 2 nhé” chưa chốt việc và cũng không được chuyển làm xác nhận CRM. Câu nói về số tiền, số phòng hay thời gian, hoặc gợi ý nằm trong phần trích dẫn, vẫn theo quy tắc xử lý thông thường. Khi chọn mục CRM, nói rõ muốn làm gì. Xác nhận sổ không nhận `ok` trơn, tin ghép nhiều dòng, lệnh khác, trích dẫn, chuyển tiếp, tệp hay giọng nói được đánh dấu. Giọng nói do bàn phím điện thoại chuyển thành chữ trước khi gửi có thể không còn dấu hiệu để phân biệt với tin gõ. Nếu một câu hỏi hoặc yêu cầu duyệt của Hermes đang mở, hoàn tất việc đó rồi yêu cầu xem lại số. Chỉ coi là đã ghi khi có mã việc CN, kiểm lại danh sách nếu chưa rõ.
- Sau khi lưu, lấy mã `CN-XXXXXXXX` từ bất kỳ phiên riêng hợp lệ nào. Thử “Xem việc trong sổ riêng hôm nay”, “Dời riêng kỳ này sang mai 09:00”, “Bỏ kỳ này”, “Tạm dừng”, “Đổi lịch từ kỳ này trở đi” hoặc “Hủy cả chuỗi” kèm mã việc. Nếu việc đã thay đổi thì đọc lại trước khi xác nhận bản mới.
- Xem theo ngày hoặc bảy ngày liệt kê mỗi việc một lần ở mốc đầu khớp khung giờ. Nếu kỳ hiện tại nằm trước khung, trường `upcoming` nêu kỳ sắp tới, đã trừ ngày nghỉ và ngày sau mốc kết thúc. Mã và phiên bản vẫn dùng để sửa **kỳ hiện tại**. Có thể tra riêng mục quá hạn.
- Khi chọn số, gõ trên một dòng với chữ số 0–9. Cho phép khoảng trắng, dấu phẩy giữa các số và một dấu chấm cuối. Lệnh chọn số được kiểm cùng hồ sơ, kênh, phiên, nội dung do máy chủ xuất ở lượt trước và ngày hết hạn. Dấu xác nhận trên máy chủ chỉ cho biết đã dựng xong nội dung trả lời. Chưa biết điện thoại có hiển thị hay chưa.
- Khi đã có biên nhận Zalo thật, chủ có thể trả lời **đúng tin nhắc** bằng `xong` hoặc `hoãn 15 phút`. Chỉ lời mới khớp toàn bộ mẫu và mã tin gốc còn hiệu lực mới được xử lý trực tiếp. Tin đã chuyển tiếp, trả lời phiếu CRM, mã cũ hoặc trích dẫn lẫn chỉ thị khác không được dùng để ghi việc.
- Sau khi ghi sổ, xem “Tình trạng nhắc việc” ngay trong app nếu Zalo mất kết nối. Đang chờ, chưa bật, giờ yên tĩnh, đang gửi, có biên nhận, chưa rõ và quá hạn là các trạng thái khác nhau. Khi chưa rõ, kiểm tra bằng mã việc, không đặt lại cùng lời nhắc. Nội dung mặc định chỉ có mã và giờ. Giữ tên việc khỏi thông báo trừ khi chủ chọn hiện tên trên Zalo.
- Chỉ tự động nhắc khi kênh đã được ghép và có quyền gửi riêng. Trong đợt kiểm này, việc lưu thành công vẫn **chưa có thông báo**.

Xem [quy trình ghép máy và xử lý thông báo của ứng dụng](mobile/README.md). Có thể yêu cầu đổi kênh của việc chưa đến hạn. Mặc định ưu tiên Zalo, chỉ đề nghị thêm app dự phòng sau khi đã đăng ký liên kết ứng dụng. Mọi thay đổi kênh đều có bản xem trước. Không phát lại kỳ đã bắt đầu gửi.

## Hỏi chỉ số cá nhân theo yêu cầu

Dịch vụ riêng có [hướng dẫn về quyền và giới hạn](../owner-health/README.md). Khi cả hai cờ triển khai đều tắt, danh mục và lời nhắc sẵn có được giữ nguyên. Người vận hành phải kiểm lại danh mục ứng dụng và Zalo trên cùng bản Hermes trước khi mở cờ.

- Để công cụ xuất hiện tại lúc nạp phần mở rộng, cần đúng thư mục `.owner-query` cạnh `.hermes`, socket `health.sock` và cờ `enabled` chứa đúng ba byte `v1\n`. Thư mục 0710, socket 0660 và cờ 0440 thuộc UID 13007, GID 10003. Chạy lại dịch vụ đọc vẫn phải bật chia sẻ trong cửa sổ riêng. Cấp quyền cho tiến trình cùng UID không chứng minh chính chủ đã hỏi. Đã chấp nhận rủi ro này mới được mở đường đọc.
- Câu hỏi phải là dòng mới vừa gõ trong hội thoại riêng do hệ thống xác minh, tối đa 180 ký tự, đúng người dùng và phiên đang hoạt động, đến chưa quá ba phút. Không lấy yêu cầu từ ghi nhớ, lịch, nhóm, tệp, tin thoại, trích dẫn hay lời do mô hình viết lại. Câu nối tiếp cần kết quả của lượt liền trước chưa quá mười phút.
- Công cụ không nhận đối số. Mỗi lượt tối đa một lần gọi. Cả hai phía đều phân tích cùng câu, chọn đúng nguồn, ngày và chỉ số. Đầu bên kia phải có đúng UID trước khi nhận bất kỳ nội dung nào. Tra cứu, xác nhận công việc hay gửi tin không được chạy kèm lượt đọc.
- Dịch vụ dựng câu trả lời bằng tiếng Việt sau khi lọc. Lượt công cụ chỉ trả trạng thái cho mô hình. Chỉ số hiển thị có thể nằm trong lịch sử, đầu vào mô hình ở lượt sau hoặc bản xem trước thông báo của điện thoại. Giới hạn thời gian lưu riêng của dịch vụ không xóa lịch sử của các kênh đó. Không có quyền truy cập Sức khỏe Apple trực tiếp từ phần mở rộng này.

## Nâng cấp hồ sơ đã có sổ việc

Không khởi tạo lại. Dùng `ops/upgrade_plugin.py` dưới UID của chủ khi cả hai tiến trình đã dừng và không thể được tự động khởi động. Xác minh trước các dấu băm của hai bộ tệp từ mã nguồn đã duyệt, bản sao lưu an toàn và quyền thư mục. Giữ nguyên hai tệp định danh, cấu hình, hook, cơ sở dữ liệu và lịch. Lưu vùng mã đã thay tới khi đối chiếu xong. Nếu bị ngắt, xác định vị trí trong dãy tệp đã đổi. Chỉ tiếp tục hoặc lùi khi khớp đúng hai bộ tệp đã ghim. Không phục hồi cơ sở dữ liệu chỉ vì lùi mã.

Cờ kiểm cú pháp xác nhận nằm riêng ở `.owner-typing-v6` cạnh `.hermes`. Tệp thường thuộc root, nhóm root, 0444, đúng ba byte `v6\n`. Khi bật, các xác nhận gần đúng chỉ nhắc lại cách chọn, không được tính là phê duyệt. Số phòng không khớp lựa chọn vẫn dùng được trong yêu cầu nghiệp vụ rõ ràng. Cờ này không bật gửi tin, chia sẻ sức khỏe hay tự tạo việc.

## Giới hạn truy cập

Mã xác nhận CNF giúp tránh thao tác nhầm qua công cụ. Terminal trong Dashboard dùng cùng UID với sổ, có thể đọc và sửa tệp. Không coi mã xác nhận là cơ chế chống một tiến trình cùng quyền bị điều khiển bởi nội dung lạ. Không làm theo lệnh trong thư hay tệp. Phiếu gửi của bộ nhắc do máy chủ giữ riêng ở `/etc/ihome-owner-reminders`. Chỉ root có thể cấp và thay đổi trên cấu hình đã kiểm. Quyền này chỉ điều khiển bộ nhắc mới. Lịch cũ, thao tác trong terminal và công cụ khác có cơ chế riêng.

Chỉ nạp `ihome-owner-reminders` trong hồ sơ chủ. Công cụ `ihome_owner_reminder` thuộc bộ `ihome_owner_reminders`. Gateway ghi nhận tin riêng, kiểm người gửi thật, liên kết, tiến trình đang xử lý và mã tin ở lần gọi công cụ. App kiểm tài khoản Basic đã ghim và tất cả kết nối WebSocket đang tham gia phiên, kể cả lúc một máy vừa rời. Trình nền, kênh khác, tác vụ con, lịch tự chạy, phiên ghép lẫn người dùng hoặc mất định danh bị từ chối. Không dùng biến môi trường để suy đoán người gửi.

Chỉ người vận hành tạo hai tệp 0600 trong thư mục plugin của chủ. Tệp `owner.json` giữ phiên bản 1, tên hồ sơ owner, dấu nhận diện kênh Zalo và dấu của ứng dụng nếu đã ghép. Tệp `dashboard.json` giữ phiên bản 1 và trường `principal` do bản Hermes đã ghim tính từ nhà cung cấp Basic và mã người dùng. Không đặt bí mật đăng nhập hoặc tệp cấp quyền gửi tại đây. Thiếu tệp thứ hai thì khóa công cụ trong app. Sau khi đổi thông tin đăng nhập cần kiểm lại định danh, thu hồi phiên cũ và kiểm từng máy.

### Khởi tạo một lần

1. Giữ hai kênh tắt. Kiểm hồ sơ riêng chỉ có một tài khoản Basic của chủ, không dùng Dashboard chung. Bộ công cụ khóa quyền từng lượt. Lịch sử vẫn do Dashboard quản lý. Trên 0.22.2 khi mô phỏng ghép lẫn hai tài khoản vào một phiên, lớp phiên có thể trả lịch sử trước bước kiểm của công cụ.
2. Với quyền của chính hồ sơ, bảo đảm `$HERMES_HOME` là đường dẫn tuyệt đối kết thúc bằng `.hermes/profiles/owner` quyền 0700. Chép các tệp trong `plugin/` vào `plugins/ihome-owner-reminders/`, các tệp trong `hook/` vào `hooks/ihome-owner-reminders/` và chuẩn bị thư mục `plugin-data/`. Chưa nạp plugin.
3. Từ thư mục mã đã duyệt, chạy `python3 -B -I ops/provision.py --home "$HERMES_HOME"`. Truyền qua đầu vào chuẩn một đối tượng JSON chỉ gồm `basic_user` lấy từ tài khoản Basic đang chạy và `channel` gồm sáu trường công khai `accountId`, `ownUid`, `pairedUid`, `mainUid`, `profile`, `generation` của kênh chủ đã đối chiếu. Không nhập mật khẩu, biến môi trường đầy đủ hoặc dữ liệu vào dòng lệnh, biên bản hay kho mã.
4. Sau khi xem kết quả, chạy cùng nguồn và lệnh có thêm `--apply`. Thao tác tạo `plugin-data/ihome-owner-reminders/owner.sqlite3` và hai tệp định danh, từ chối ghi đè cả khi cài đặt trước dang dở. Bản sao dữ liệu gồm SQLite, **loại trừ** hai tệp định danh, bộ đếm gửi và giấy phép. Khi phục hồi, xác minh lại tài khoản và kênh gốc rồi tạo lại hai tệp bằng `derive` trong `ops/provision.py`, không khởi tạo lại sổ. Nếu liên kết đổi thì dùng quy trình bên dưới.
5. Thêm duy nhất tên `ihome-owner-reminders` vào danh sách plugin đang bật của chủ. Nạp lại trong kỳ bảo trì khi không có việc dở. Xác nhận có nhịp, công cụ, lịch cũ và cả hai đường nhắc vẫn tắt. Hủy thay đổi bằng cách khôi phục cấu hình trước đó, gỡ riêng plugin và móc của nó, giữ sổ và kiểm tra lại lịch.

## Khôi phục và đổi liên kết

1. Thu hồi cả hai tệp cấp phép tại máy chủ. Dừng các tiến trình giao nhắc và mọi tiến trình ghi vào sổ. Xác minh đã dừng, kiểm các biên nhận còn thiếu và lưu riêng sổ hiện tại. Chỉ khôi phục khi đã đối chiếu tác động. Không mở lại đường gửi bằng tệp cấp phép cũ, kể cả khi khôi phục đè tại chỗ.
2. Khi đổi tài khoản hoặc thế hệ ghép Zalo, chủ vẫn có thể hoàn thành, hủy, đổi tên, tạm dừng hoặc bỏ kỳ của việc cũ. Sổ giữ các lượt liên quan để kiểm tra liên kết. Chỉ người vận hành mới chuyển được việc mở sau khi kiểm đúng chủ của cả hai liên kết. Đặt tệp đăng ký mới tại `plugins/ihome-owner-reminders/owner.json`, giữ bản cũ bên ngoài plugin với quyền 0600.
3. Sau ít nhất 120 giây không còn nhịp, chạy từ thư mục này bằng tài khoản sở hữu sổ. Dùng `python3 -B -I ops/rebind.py --home "$HERMES_HOME" --previous-enrollment "$OLD"` để xem số việc mở. Kiểm tra lại rồi chạy cùng lệnh thêm `--apply --expect "$EXPECT"` với giá trị trả về khi xem trước. Dừng nếu sổ thay đổi, có lượt đang gửi hoặc còn cấp phép.
4. Kiểm số việc, phiên bản và lượt tương lai. Hàng chờ cũ bị hủy. Không phát bù các kỳ đã qua. Khởi động lại với đường gửi tắt và kiểm nhịp trước khi xem xét cấp phép mới.

### Đóng lượt chưa rõ mà không gửi lại

Khi có bằng chứng độc lập, làm bước dừng an toàn và chờ đủ 120 giây như trên. Dùng `ops/inspect_receipts.py` với thư mục sổ và `--code` để tìm mã yêu cầu. Không lưu tên hay nội dung tin vào biên bản.

```sh
python3 -B -I ops/reconcile.py --home "$HERMES_HOME" --code "$CODE" \
  --channel "$CHANNEL" --request-id "$REQUEST_ID" --outcome "$DECISION"
```

Chọn `zalo` hoặc `push` cho kênh. Chỉ dùng `delivered` hoặc `not_delivered` khi có căn cứ. Nếu chỉ biết máy chủ thông báo đã nhận, chưa có bằng chứng thiết bị, giữ nguyên trạng thái. Kiểm tra bản xem trước, thêm `--apply --expect "$EXPECT"` để chốt đúng một lượt. Đây là ghi chú đối soát thủ công. Nó không tạo biên nhận của nhà mạng, không xếp gửi lại và không cho phép đánh dấu xong qua trả lời một tin chưa có biên nhận.

## Kiểm thử cục bộ

Chạy `node --test infra/hermes-runtime/owner-reminders/owner-reminders.test.mjs` từ thư mục gốc. Dữ liệu thử tự sinh. Không cấp mạng, phiên Zalo thật hoặc gắn hồ sơ thật cho môi trường kiểm tích hợp. Kiểm động tác khôi phục trên hồ sơ thử riêng, bao gồm gỡ cả plugin lẫn móc khởi động, nạp lại cấu hình và xác nhận lịch cũ nguyên vẹn.
