# Thông báo của chủ trên iPhone và Android

**Trạng thái hiện tại chỉ cho phép thử phía máy chủ.** Giữ phiên iPhone hiện có. Chưa bấm **Set up notifications** tại Dashboard 0.22.2 đang dùng, chưa cấp quyền gửi, mở máy chủ mới hay kết nối tài khoản Nous. Mã trong thư mục này cung cấp hai thành phần riêng để tích hợp sau khi chủ cho phép. Các phép thử với thiết bị giả không xác nhận màn hình khóa.

## Cách dùng sau khi có đủ điều kiện

Một mã việc dùng được ở Zalo riêng và app Hermes Agent khi cùng đăng nhập hồ sơ chủ trên máy chủ hiện tại. Phiên tạo và phiên xác nhận một yêu cầu phải cùng cuộc trò chuyện. Sau khi lưu, anh có thể đọc hoặc sửa mã việc ở cuộc trò chuyện khác của mình. Lịch sử chat của máy chủ nhận thông báo tách riêng.

- Khi chưa ghép, việc mới mặc định chọn Zalo. Khi đã đăng ký ứng dụng, bản xem trước mặc định chọn Zalo và dự phòng qua app. Chỉ chọn cả hai nếu muốn hai kênh cùng báo. Có thể đổi kênh cho một việc chưa đến hạn bằng mã việc, rồi đọc và xác nhận bản xem trước. Ví dụ “Đổi kênh nhắc việc CN-0123ABCD sang Zalo dự phòng qua app”.
- Kênh dự phòng chỉ tiếp nhận khi giao Zalo chắc chắn chưa xảy ra và đường dự phòng đúng liên kết, còn hoạt động. Nếu có khả năng tin đã rời máy chủ, sổ hiển thị chưa rõ kết quả để đối soát. Việc cũ không tự đổi kênh khi ghép máy. Có thể đổi khi đang tạm dừng. Nếu kỳ đang chạy đã tới hạn, xem kết quả rồi đánh dấu xong hoặc bỏ kỳ đó trước khi đổi kênh cho kỳ sau.
- Khi tiến trình Zalo dừng trước hạn, ứng dụng có thể tiếp quản một lượt dự phòng còn chờ sau hơn 90 giây mất nhịp, trong thời hạn của lượt. Nhịp cuối phải xác nhận đã bật và hai phiếu phải còn đúng quyền. Không chuyển nếu chưa có nhịp hợp lệ, đã thu quyền, đang gửi hoặc thiếu biên nhận.
- Thông báo chỉ nhắc mở Hermes xem việc riêng. Mở cuộc trò chuyện cũ rồi hỏi “Xem việc hôm nay và việc quá hạn”. Chưa xác minh chạm vào thông báo sẽ mở đúng cuộc trò chuyện nào.

## Điều kiện để mở thử máy thật

1. Dùng [hướng dẫn Hermes Mobile](https://hermesagent.com/docs/user-guide/mobile) về máy chủ riêng, HTTPS và Nous Portal. Chọn **một kết nối bổ sung** tên “Chỉ thông báo”. Không đổi máy chủ cũ, không chuyển cookie, bearer hoặc mật khẩu giữa hai bản. Nếu app đòi thay phiên cũ, dừng và giữ phiên đang dùng.
2. Ưu tiên đường riêng qua Tailscale Serve sau khi chủ duyệt cài đặt VPN và tên máy. Kiểm tra xung đột cổng và tên xuất hiện trong nhật ký chứng chỉ công khai. Không dùng Funnel. Tên miền truy cập Internet cần một quyết định riêng. Chưa tạo đường công khai nào.
3. Đăng ký OAuth bằng chính tài khoản Nous của chủ. Hệ thống đăng nhập chính hãng phải phục vụ luồng đăng nhập, làm mới, thu hồi của app trong cùng tiến trình và hồ sơ với bộ ghép. Thư mục này không cung cấp đăng nhập thay cho Nous. Chỉ chấp nhận phiên native vừa xác thực và dấu định danh được ghim ngoài yêu cầu. Chỉ mở tuyến tối thiểu sau khi kiểm phiên bản app, cơ chế chọn instance và miền relay thực tế. Nếu app cần cài hai plugin cũ hoặc cần các API khác, dừng ở bước tương thích. Không cho tự cài thêm.
4. Chỉ sau khi được phép, trong từng máy dùng Settings → Notifications → Instances, chọn đúng máy chủ mới. Bật loại **Automations & Deliveries**. Để tắt trả lời chat, yêu cầu phê duyệt và trạng thái gateway. Cấp quyền thông báo màn hình khóa trong hệ điều hành. Kiểm tra Focus và tóm tắt theo lịch trên iPhone, kênh thông báo, hoạt động nền và tiết kiệm pin trên Android.
5. Thử có kiểm soát trên từng máy với nội dung chung, Wi-Fi và dữ liệu di động, mở app, chạy nền, đóng app rồi khóa máy. Ghi riêng mốc lên lịch, mốc nhà cung cấp chấp nhận và mốc nhìn thấy. Kiểm trên đồng hồ để tránh rung hai lần. Chủ chưa cho phép gửi, nên các kiểm tra này còn chờ.

## Ranh giới các tiến trình

Giữ [Hermes 1.1.1](https://github.com/NousResearch/hermes-agent/releases/tag/v1.1.1) tại mã nguồn `4f19896848cf7d09d934ec99c12f1c2e6c7de6ec` và [connector 2.0.4](https://github.com/NousResearch/hermes-official-plugins/tree/104633dfa7e0f3a8e9fe20462ddc7dd3f16c0060/hermes-mobile-app-connector) ở đĩa chỉ đọc, không bộ đệm bytecode. Python chạy ở chế độ cô lập, tắt ghi bytecode. Kiểm nâng phiên bản lại từ đầu trước khi đổi mã băm. Không hạ yêu cầu phiên bản để cài connector vào 0.22.2.

| Tiến trình | Quyền tối thiểu | Điều cấm |
|---|---|---|
| Zalo và Dashboard 0.22.2 | Giữ các quyền sẵn có, dùng chung sổ riêng. Chỉ tiến trình Zalo được cấp quyền nhận lượt Zalo. | Không nạp connector. Dashboard không được cấp khóa gửi. |
| Ghép máy 1.1.1 | Một HOME độc lập, đăng nhập native Nous của chủ, dữ liệu ghép và khóa xem trước. | Không có sổ, phiên cũ, mô hình, cron, terminal, công cụ thiết bị hay bộ gửi. |
| Chuyển thông báo | HOME riêng thứ hai, chỉ gắn thư mục sổ trên cùng ổ cục bộ với cùng UID. Gắn riêng hai thư mục ghép dưới đây ở chế độ chỉ đọc. | Không nạp chat, lịch sử, tài khoản CRM, khóa đăng nhập chủ, Zalo hoặc toàn bộ bộ mở rộng. |

### Ghép máy

Dùng `mobile.pairing_app.create_app` với gốc HTTPS đã duyệt, thư mục connector chỉ đọc, URL relay đã đối chiếu từ app và `owner_pin` tạo bởi `principal_pin(session)` sau lần xác minh chủ độc lập. Không tin header nhận diện đến từ client. `enabled` mặc định tắt. Không ghi header, nội dung ghép hoặc phản hồi vào log. Chỉ `GET`, `POST`, `DELETE` trên `/api/plugins/hermes-mobile-app-connector/pair`, hồ sơ owner. Không cho truy cập `/setup` của phần thiết bị, không cung cấp dịch vụ chat ở đây.

Dùng `HOME/.hermes/profiles/owner` với quyền 0700 và cấu hình 0600 chứa chính xác `{"security":{"allow_lazy_installs":false},"plugins":{"enabled":[]}}`. Bật `HERMES_DISABLE_LAZY_INSTALLS=1`. Không gắn thư mục plugins. Chỉ hai thư mục sau đi từ tiến trình ghép sang tiến trình gửi, bằng mount chỉ đọc trên Linux cục bộ, giữ nguyên khóa tệp khi ghi đồng thời.

- `$HOME/.hermes/plugin-data/hermes-mobile-push/` chứa khóa xem trước của lần cài đặt.
- `$HERMES_HOME/plugin-data/hermes-mobile-push/` chứa `pairing.json` và tệp khóa do connector tạo.

### Chuyển thông báo

Cung cấp mã dưới dạng gói Python độc lập với `mobile` và `plugin` ngang cấp. Khởi chạy `mobile.dispatcher.main()` trong tiến trình riêng có giám sát và thư mục connector đã kiểm gắn vào `/trial/connector`. Trong hồ sơ này, `plugins/ihome-owner-reminders/` chỉ chứa hai tệp dữ liệu 0600, không tự khám phá plugin.

1. Tạo `relay.json` bằng `version` số 1, `relay_url` HTTPS đã đối chiếu ngoài luồng và `install_id` của lần ghép đã duyệt. Không đặt khóa cài đặt vào tệp này. Không nhận địa chỉ từ cuộc trò chuyện.
2. Kiểm `Relay(home).binding()` với hai thư mục chỉ đọc. Ghi dấu trả về vào trường `push` của `owner.json` ở cả hai phía khi đã dừng mọi bộ gửi và đối chiếu chủ. Giữ định danh Zalo. Thiếu thông tin hoặc đổi liên kết phải khóa gửi và kiểm lại từng việc tương lai.
3. Mỗi bộ gửi chỉ giữ khóa kết nối của kênh mình. Hai phiếu cấp quyền trên máy chủ cùng mã lần cấp, định danh tệp sổ và một bộ đếm. Kiểm tra khóa SQLite và khóa tệp trên cùng đĩa cục bộ. Để ứng dụng tiếp quản khi Zalo mất nhịp, gắn thư mục riêng chứa hai phiếu ở chế độ chỉ đọc. Không gắn bí mật Zalo vào bộ gửi thông báo. Để thu quyền, gỡ phiếu khỏi thư mục và kiểm cả hai tiến trình nhận thay đổi. Xem quy trình an toàn trong [sổ việc](../README.md). Không cấp quyền trong phiên bản chỉ thử máy chủ.
4. Định kỳ kiểm nhịp và mục cần xử lý. Không đưa khóa vào tham số dòng lệnh, ảnh chụp, biên bản hoặc bản sao sổ. Thời gian chờ đọc HTTP là 15 giây, chặn chờ gửi trong tác vụ sau 25 giây, giữ lượt trước khi gửi 45 giây. Khi đã ghi ý định gửi thì chỉ được cập nhật kết quả, không mở lại từ trạng thái chưa rõ.

| Kết quả | Ý nghĩa |
|---|---|
| `relay_accepted` | Relay báo số lần chuyển lớn hơn 0. Chưa xác nhận máy nào hiển thị. |
| `suppressed` | Tắt tiếng, bị lọc, bị bỏ hoặc không chuyển tới máy nào. |
| `no_device` | Relay trả 404. Kiểm việc ghép lại. |
| `relay_refused` | Relay trả 401 hoặc 403 tại đúng địa chỉ nhận. Sổ ghi bị chặn, kiểm quyền và không thử lại. |
| `unknown` | Quá hạn chờ, đứt kết nối, 5xx, không đọc được phản hồi hoặc kết quả mâu thuẫn. Không tự thử lại. |
| `unavailable` | Chắc chắn chưa kết nối được. Có thể thử lại trong hạn bằng cùng định danh. |

**Mất điện thoại hoặc đổi chủ.** Rút quyền gửi trước, chấm dứt phiên đăng nhập và thu hồi thiết bị ở nguồn. `DELETE /pair` chỉ xóa tệp ghép cho cả lần cài đặt. Nó giữ khóa xem trước và không tự thu hồi từng máy ở relay. Xác minh bên relay, thay khóa khi cần, ghép lại các máy được giữ, kiểm riêng từng quyền trước khi mở kênh. Với Dashboard Basic 0.22.2, đăng xuất ở một máy không đủ để kết luận mọi phiên đã bị vô hiệu hóa. Khi mất máy cần kiểm thu hồi tại máy chủ và xoay bí mật phiên theo quy trình của chủ.
