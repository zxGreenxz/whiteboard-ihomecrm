# Đối soát chuyển khoản iHomeCRM · Thiết kế 2 · 25/12/2026

## 1. Những chỗ kế hoạch cần sửa

Đối chiếu mã `351b20d84` đã gồm #736. Các số 14 chữ số trong dẫn chiếu là tiền tố tệp duy nhất dưới `supabase/migrations/`. Đây là thiết kế, chưa chạy SQL hay xác nhận môi trường.
- Không phải phiếu nào cũng có payment. V5 ghi dòng thu (tender) và phiếu cả khi không tạo payment. Lấy tiền theo tender, ảnh ở đợt thu (`20260925083655:645-655,708-719,800-852,909-942`).
- Sổ có thể dùng chung, đổi mặc định hoặc ngưng dùng. Danh sách sổ nhận hiện tại lọc theo người giữ/biết sổ chỉ khi có membership (`20260925082815:145-199`, `20261225064701:163-174`). Dò lịch sử theo sổ đã ghi.
- Tin có thể chưa thuộc công ty. Mã ngoài chỉ chống lặp trong một nguồn, nhịp chỉ lưu lần cuối (`20261009042140:3-28`, `20261009103855:53-73`). Tách phân loại khỏi ghép.
- Thu chi lọc theo ngày vào sổ, cả sổ thối, rồi phân trang (`src/hooks/income-expenses/queries.ts:241-274,389-442`). Đối soát dùng sổ thực nhận, đếm trước phân trang. Không lưu gợi ý.
- Hai chiều chỉ đọc cùng tập bằng chứng. Xác nhận 1–1 riêng, không quyết định cho thu. Giữ nguyên `record_invoice_collection_v5`, `thu_chi_*`, luồng khôi phục và bảng tiền. Không thêm trigger vào `payments` hay `income_expenses`.

## 2. Lược đồ

12 bảng `app_private.bank_<tên>`. Mặc định có `id uuid PK` sinh ngẫu nhiên và `O = organization_id uuid NOT NULL REFERENCES public.organizations`. Bảng ghi PK riêng bỏ id. Chỉ `transaction_events` toàn cục không có O vì chưa biết chủ tin.
- `id, *_id, *_by, lease, ticket, salt` là uuid, `*_at, *_until` timestamptz, `*_day` date, `rev, *_rev` bigint tăng, còn lại text. `?` cho phép NULL, còn lại NOT NULL. `M` trong bảng là numeric nguyên dương hữu hạn ≤18 chữ số, kiểm trước ép kiểu. `H` là bytea SHA-256 dài 32. `U` là UNIQUE, `I` là chỉ mục.
- Bật RLS, REVOKE ALL bảng/sequence từ PUBLIC, anon, authenticated, service_role. Bảng có O gắn `autofill_org_strict()`, policy `*_hide_sandbox_admin` có COALESCE và cách ly DEMO. Truyền O tường minh, cấm đổi O. FK nội bộ qua `U(O,id)`, đối chiếu O của mọi cha ngoài bằng FK ghép nếu có hoặc trong hàm ghi. Không xóa dây chuyền.

| Tên | Cột thêm | Ràng buộc và đường tra |
|---|---|---|
| `settings` | O PK, `enabled,confirm_enabled,ai_enabled` bool mặc định false, `days,max_delta,daily_limit,retention_days` int, `vision_model?,rank_model?,ai_actor_id?,ai_failures,ai_pause_until?,rev,updated_by,updated_at` | Thiếu dòng = tắt. Hai cờ con đòi enabled. Ngày 0/1/3 mặc định 1, lệch 0/1000/5000/10000 VND mặc định 0. Lưu >0 ngày. AI cần chủ, model cho phép, trần ngày >0. |
| `receivers` | `bank_code,tail4?,account_tag? H,account_id,salt,valid tstzrange,verified_by,verified_at,rev` | Một tài khoản nhận đã xác minh → một sổ thật trong kỳ. I(bank_code,account_tag), I(O,account_id). `tail4` giữ tên trường cũ, chấp nhận 3 hoặc 4 chữ số. |
| `source_mappings` | `source_id,receiver_id,channel,sender_rule,single_account bool,valid tstzrange,verified_by,verified_at,rev,revoked_at?,monitor_at,checked_at?,seen_at?,scanned_event_at?,monitored_device?` | FK nguồn và receiver, valid nằm trong kỳ receiver. I(source_id,channel), I(O,receiver_id). Chống chồng theo §4. |
| `source_gaps` | `mapping_id,start_at,end_at?,reason,recover_at?` | Kết thúc sau bắt đầu. U(O,mapping_id,start_at), U(O,mapping_id) khi còn mở. |
| `transaction_events` | `event_id PK,source_id,bank_code?,tail4?,account_tag? H,channel,sender_rule?,direction?,amount? M,effective_day?,effective_at?,mapping_id?,map_rev?,tx_id?,parser_rev,batch_id?,paused bool,inspection,scheduled,prepared?,state,reason?,Q` | FK inbox và nguồn, khớp cặp. Mỗi tin tối đa một tx, U(tx_id). Chỉ nối ID toàn cục khi đã kiểm O. I(source_id,effective_day,amount), I(batch_id,state). |
| `transactions` | `receiver_id,account_id,group_id,direction,amount M,bank_at?,occurred_at,received_at,effective_at,effective_day,time_basis,precision_code,payer_name?,ref_type?,ref_code?,room_code?,balance_tag? H,balance_label?,balance_scope? H,dup_state,state,rev` | Chỉ `in`, cặp ref cùng NULL hoặc cùng có. I(O,account_id,effective_day,amount), I(O,receiver_id,amount,effective_at), I(O,receiver_id,ref_type,ref_code), I(O,group_id). |
| `links` | `tx_id,group_id,voucher_id,tender_id?,payment_id?,account_id,snapshot jsonb,confirmed_by,confirmed_at,request_id,input_hash H,rev,closed_at?,closed_by?,close_reason?,unlink_request_id?,payer_name?,payer_source?,contract_id?,customer_id?,room_id?,forgotten_at?,forgotten_by?` | Ba U riêng trên (O,tx_id), (O,group_id), (O,voucher_id) WHERE closed_at IS NULL. U(O,request_id) và U(O,unlink_request_id). I(O,account_id,payer_name,contract_id). |
| `receipt_facts` | `content_hash H,model,prompt_rev,mask_rev,masked_by,state,facts? jsonb,expires_at` | U(O,content_hash,model,prompt_rev,mask_rev). state = reading/ready/failed/unknown. Không lưu byte, URL hay phản hồi thô. |
| `receipt_images` | `origin,parent_id,object_id,object_version,proof_id,fact_id` | U(O,parent_id,object_id,object_version). I(O,fact_id). Cha là phiếu. Xác minh lại bản ghi và liên kết kho ảnh mỗi lần. |
| `ai_jobs` | `kind,subject_id,actor_id,context jsonb,input_hash H,settings_rev,auth_rev,state,result? jsonb,usage_id?,expires_at,checked_at,lease?,lease_until?,fact_id?,content_hash? H,created_at` | `draft,receipt,rank`. U(O,kind,input_hash) trừ obsolete. I(O,subject_id). Lưu các trường dùng so tên trong giới hạn thời gian, không lưu ảnh, URL hay văn bản trả lời thô. |
| `probes` | PK `(O,actor_id,invoice_id,amount)`, `amount M,seen_at` | I(O,actor_id,seen_at). Chỉ hạn mức, dọn sau 1 giờ. |
| `audit` | `actor_id?,action,target_id,request_id?,input_hash? H,reason?,before_rev?,after_rev?,meta jsonb,created_at` | Chỉ thêm, U(O,action,request_id). meta chỉ ID, phiên bản, mã kết quả, phân hoạch nhóm. Không ghi tin, tên, tiền hoặc prompt. |

`Q` dùng chung cho hai hàng đợi gồm `attempts int ≥0,next_at,ticket?,ticket_until?,lease?,lease_until?`. Vé và lease ngẫu nhiên, U riêng, thời hạn đi cùng giá trị. I(next_at) khi queued, I(lease_until) khi running. CHECK các tập trạng thái theo §4, §7.
- Ràng buộc ghi link kiểm nhóm thuộc tx, ảnh chụp đủ khóa §6, đóng phải có lý do, quên phải có người và giờ, gỡ thủ công cần request và người. Giữ mã phiếu đã xóa để kiểm toán. FK từ event tới tx và mapping nullable, không lộ qua API.
- `effective_day` của tx phải khớp ngày VN của `effective_at`, amount và ngày bắt buộc cho tin vào đã tách. Tx active phải có đúng một event hợp lệ. Mọi thành viên nhóm phải cùng O/receiver/sổ/chiều/tiền. Tất cả đường ghi đi qua hàm kiểm các điều kiện liên bảng dưới khóa §6.

## 3. Quyền và hợp đồng gọi

- **M** đòi JWT, `auth.uid()`, O hoạt động trong `my_org_ids()`, membership ACTIVE đúng hạn. Đối chiếu tòa thực với O và `can_access_building`. Chỉ chiếu phòng, khách, hợp đồng, hóa đơn, đợt, tệp qua quan hệ và RLS của người gọi.
- **B** đòi M, sổ thật cùng O đọc được, chưa xóa, `ie_has_cashbook_possession_v1(O,sổ,membership)` (CUSTODIAN/KNOWER còn hạn) hoặc chủ O theo policy `20260924012853:59-87`. **P** thêm phiếu qua RLS và `ie_supplement_can_read_v1(id)` (`20260928091816:70-84`).
- **C** xem trước thu. B, hóa đơn còn nợ, chưa xóa, APPROVED/PARTIAL_PAID/OVERDUE, đúng expectedPaid, ngày ≤ `org_today_v1(O)`. Kiểm `can_v3('thu_tien.collect',tòa,NULL)` rồi với sổ. Bắt buộc possession kể cả chủ, membership khác NULL, `receiving_cashbook_allowed_v1(O,tòa,'TK',membership,sổ)`, `stopped_at IS NULL` (`20260925083655:253-272,336-344,385-427`).
- **V** là B + `bank_reconcile.view`. Nhãn/chi tiết Thu chi cần thêm P. Danh sách tiền vào yêu cầu V trên toàn tập tòa có thể dùng sổ (§5), thiếu phạm vi hoặc chưa xác định tập tòa thì chỉ xem theo phiếu. Sau thu, người chỉ có quyền thu được xem rút gọn đúng đợt mình ghi qua RLS, P và quyền thu hiện tại trên tòa/sổ, không đòi còn nợ.
- **G** là V + `bank_reconcile.confirm` + confirm_enabled. Kiểm P trên từng phiếu bị tác động, cả tòa/sổ ảnh chụp và hiện tại. Tách trùng cần phạm vi cả sổ như danh sách. **A** chỉ super admin đã xác thực (`20261009103855:79-87`), quản trị nguồn, không tự có M/V/G.
- Hai khóa thuộc resource `bank_reconcile`, action view/confirm, TENANT, scope ORGANIZATION, ANY_MATCH, MANAGE. required_dimensions và accepted_possession_kinds rỗng, requires_cashbook_possession=false do B kiểm riêng. Gieo ALLOW hai khóa chỉ cho vai chủ O theo `20261115063149:110-133`, giữ DENY và chặn khẩn cấp. Đối chiếu vai tự đặt tên trước bật (`20260827140000:87-122`). Chủ cấu hình qua `ie_actor_is_company_owner_v1(O,actor)`.
- Mọi đường đọc, kể cả preview ghi hạn mức, **không khóa công ty**. Kiểm `app_private.can_v3(key,tòa,sổ)` STABLE, truyền đích thật thuộc O (`20261018044046:417-518`). Ghi quyết định theo §6. Cờ tắt chỉ còn quản trị. Thiếu quyền từ chối trước khi đếm, kể cả khi gửi lại.

11 RPC `public.bank_rec_<tên>_v1` trả jsonb, POST profile public. Trong chữ ký, `o,q` là uuid công ty và mã yêu cầu chống lặp, `f,x,c` jsonb bộ lọc, dữ liệu và con trỏ, `n` int. Các đối số không có mặc định, gửi NULL cho đối số không dùng. `{…}` mô tả trường JSON, `?` là tùy chọn. Bác khóa thừa, tiền/ngày sai và ID trái phạm vi.

| Chữ ký | Điều kiện | Đầu vào → data |
|---|---|---|
| `preview(o,x)` | C | `{invoiceId,accountId,method:"TK",day,amount,expectedPaid,lineKey,imageRev?,draftHandle?}` → `{match,previewId?,version}` |
| `vouchers(o,f,c,n)` | V + P | `F` hoặc `{voucherIds}` ≤100 → `Page` dòng `{voucherId,day,state,hasImage}` |
| `detail(o,x)` | V + P hoặc sau thu như trên | `{voucherId,days?,delta?}` hoặc `{collectionId,invoiceId}` → `{lines:[{voucherId,tenderId?,match,proofIds,canConfirm,canUnlink,canForget}]}` |
| `incoming(o,f,c,n)` | V toàn sổ | `F` có accountId, thêm `txId?` → `Page` dòng `{groupId,txId,members?,match,roomHints,canOpen}` |
| `confirm(o,q,x)` | G | `{voucherId,txId,version,days,delta,reason?,payerProofId?,replaceLinkId?,replaceRev?}` → `{linkId,rev,state,replayed}` |
| `link_action(o,q,x)` | G | `{action:unlink/forget,linkId,rev,reason}` → `{linkId,rev,state,replayed}` |
| `duplicates(o,q,x)` | G | `{groupIds,txRevs,partitions,reason}` → `{groups,replayed}`. Phân hoạch toàn bộ ID để tách/gộp. |
| `sources(f,c,n)` | A, audit | `{sourceId?,from,to,onlyUnmapped?,eventIds?,catalogOrgId?,batchId?}` → `{rows,next,remaining,errors}`. Trạng thái nguồn, observationId = event_id, đuôi che, tiến độ, mappingId, rev và N/K (§4). |
| `map(q,x)` | A | `{action:bind/close/revoke,sourceId,observationId,orgId,accountId,receiverId?,mappingId?,channel,senderRule,singleAccount,from,to?,rev,reason}` hoặc `{action:inspect/requeue/pause/resume,sourceId,from,to,batchId?}` → `{mappingId?,rev?,batchId?,queued,replayed}` |
| `settings(o,q,x)` | M đọc cờ, chủ M quản trị, A chỉ được tắt | `q=x=NULL` đọc hoặc `{rev,enabled?,confirmEnabled?,aiEnabled?,days?,maxDelta?,dailyLimit?,visionModel?,rankModel?,retentionDays?}` → cờ, ngưỡng, rev. Chỉ chủ thấy cấu hình AI đầy đủ. |
| `ai(o,x)` | C nháp, V + P phiếu, V toàn sổ khoản vào | `{kind,target,proofId?,requestId?}`. target đúng một bộ tham số preview, detail theo phiếu hoặc bộ lọc incoming có txId. read lấy proofId và dữ kiện đã đọc. draft, receipt cấp việc cho từng requestId. rank dùng lại tập bất biến. Trả jobId, actorId, version, state, expiresAt và kết quả hợp lệ nếu có. Không nhận URL, prompt hay tập đối thủ. |

- `F={from,to,accountId?,buildingIds?,roomIds?,state?,amount?,days?,delta?,minDiff?,maxDiff?,hasImage?,verified?,creatorId?,sources?,itemTypeIds?,period?,query?}`. Ngày VN gồm hai đầu, ≤90 ngày/lượt, days/delta không vượt cấu hình. Từ chối bộ lọc không áp dụng. `Page={rows,total,byState,amountTotal,next,asOf,coverage}`.
- `Match={state,version,coverage,reasons,missing,conflicts,candidates:[{id?,txId?,voucherId?,amount,at,book?,delta?,payerName?,version?}],link?,ai}`. Lý do gồm mã và nguồn bank/receipt/crm/ai. Tiền chuỗi VND, giờ ISO có offset. Link gồm ID, rev, người và giờ. Chỉ V thấy txId và tên đã lọc, chỉ P thấy phiếu đích. G toàn sổ thấy members gồm txId,rev,dupState để tách. Trong preview, người có cả C và V trên cặp tòa/sổ thấy Match đầy đủ như detail, kể cả sổ chung. Chỉ có C thì preview và detail của đợt tự thu chỉ hiện trạng thái, giờ và tiền khớp chính xác khi suggested hoặc linked. Không có ID phiếu, dòng, sổ, khoản, tên, đếm hay lý do. Gộp used, review_held, tranh chấp và đối thủ ẩn thành review.
- `{ok:true,data}` hoặc mã lỗi 22023 sai đầu vào, 42501 ngoài quyền/kể cả ID giả, PT409 cũ/đã dùng, PT429 hạn mức. Không trả lỗi SQL thô. Chống dò bằng khóa advisory theo (O,actor), đếm cặp (invoiceId,amount) riêng trong 60 phút trượt, tối đa 6 mỗi hóa đơn và 300 tổng. Upsert probes khi hợp lệ, lặp cùng tiền không tăng, áp cả nháp AI. C chỉ dò đúng tiền trong cửa sổ ngày mặc định.
- Thu hồi EXECUTE từng chữ ký từ PUBLIC/anon/authenticated/service_role, chỉ cấp 11 RPC trên cho authenticated. preview, vouchers, detail, incoming và ai dùng vỏ INVOKER §5. Ghi quyết định, quản trị và RPC máy chủ dùng DEFINER, owner postgres, search_path `pg_catalog,pg_temp`, định danh đầy đủ. Ghi, audit, quota và khóa dùng VOLATILE.
- Trong vỏ INVOKER, chỉ truyền tập ID nhìn thấy qua RLS cho helper DEFINER đã gắn OID. Chỉ cấp authenticated EXECUTE những hàm được vỏ gọi trực tiếp. Helper tự dựng lại ngữ cảnh, kiểm §3, lọc lý do và nhãn trước khi trả. Không cấp client quyền gọi lõi dò hay đọc bảng. Ẩn cả lý do AI nếu thiếu quyền với bằng chứng nguồn.

## 4. Từ tin đến khoản tiền vào

1. Sau biên nhận ingest hợp lệ, `waitUntil` báo việc, lỗi nền không đổi 201/200 hay giờ UTC (`supabase/functions/bank-event-ingest/index.ts:13-30`). Giữ UNIQUE(source_id,external_id) và kiểm payload. Nguồn chưa cấu hình chỉ xử lý khi A chọn kỳ khảo sát. Tin thử, nhịp không tạo khoản.
2. Edge giải mã theo `supabase/functions/_shared/bank-events.ts:108-135`, kiểm thiết bị, hash, schema, kênh và người gửi/package/domain đã duyệt. Bọc parser hiện có, giữ kết quả cũ. Loại OTP, quảng cáo, giao dịch lỗi/chờ, tiền ra, ngoại tệ, thiếu chiều hay tiền. Không lấy mã tin/app làm tham chiếu.
3. Giờ hiệu lực ưu tiên `bank_at`, kế đến `occurred_at` thiết bị/thư. Giữ `received_at` CRM riêng. Ngày theo Asia/Ho_Chi_Minh. Chỉ có giờ CRM, giờ không tin được hoặc hai mốc chỉ sang hai sổ khác nhau thì cách ly. Giờ nhập phiếu không phá hòa.
4. A xem gợi ý sổ **trước ánh xạ**. Theo nguồn, định danh quan sát, kỳ và O đích A được quản trị, N đếm DISTINCT event_id vào hợp lệ, kể cả chưa gắn, loại tin thuộc O khác. K mỗi sổ đếm DISTINCT event_id có EXISTS phiếu §5 cùng tiền và ngày thực thu, bỏ riêng điều kiện mapping. Xếp K giảm, ID tăng, chỉ trả N, K, ID và nhãn sổ. Không nhân khi nhiều phiếu, không tự gắn hoặc lộ khách. Ghi vết A.
5. Tra (source,channel,sender_rule,bank,định danh,tại effective_at). Dấu tài khoản khi có số đầy đủ là SHA-256 của cặp (ngân hàng, số chuẩn hóa) chỉ ở vùng riêng, không lưu số. Nếu chỉ thấy đuôi, A xác minh duy nhất trong nguồn. So theo phần chung ngắn hơn của tin và receiver. Xét cả các đuôi bốn số và dấu đầy đủ trong kỳ của cùng nguồn/ngân hàng, gồm ánh xạ, tin chưa gắn và tin đang xét. Mơ hồ → `ambiguous_account`. Bằng chứng mới làm mất tính duy nhất thì giữ khoản cũ ở held và chuyển link sang review_held. Chặn khai chồng lên khoản yếu của receiver khác. Thiếu đuôi chỉ chấp nhận single_account độc quyền toàn nguồn. Nếu không có dấu, khóa theo ngân hàng + đuôi và yêu cầu A chỉ rõ receiver sau xác minh độc lập, không đồng nhất hai nguồn theo đuôi. Sai O của nguồn, đụng đuôi hoặc ≠1 kết quả → unmapped.
6. Khoảng `[từ,đến)` không rỗng, cận dưới hữu hạn. Khóa §6, kiểm giao khoảng trên mọi O, cấm luật cùng khớp kể cả wildcard, cấm cùng tài khoản thật về hai receiver đồng thời. Nhiều nguồn cùng tài khoản phải trỏ cùng receiver. Bind kiểm lại quan sát ở máy chủ và sổ cùng O không ảo, chưa ngưng trong kỳ. Đóng ở cận mới giữ quá khứ hợp lệ. Sửa sai bằng thu hồi, thêm phiên bản, cô lập ngay vùng ảnh hưởng, bỏ việc cũ. Không dời link, lịch sử hay ảnh giữa O.
7. `inspect/requeue` tạo batch bằng upsert theo nguồn và kỳ, lấy ngày hiệu lực đã biết, bù cả occurred_at/received_at cho tin chưa tách, gồm tin muộn. Gắn xong tự xếp lại tin chưa phân loại liên quan. Một event chỉ có một batch đang chạy. Pause ngừng nhận, resume tiếp tục. Đếm queued + running còn lại và lỗi riêng. Không quét phiếu, không giữ con trỏ quét. Khi xếp lại, giữ tx và link cũ đến khi có kết quả trừ khi mapping mất hiệu lực. Không đổi rev nếu chứng cứ không đổi.
8. Giao dịch đã gắn chỉ có hiệu lực khi `state=active`, event hợp lệ, mapping đúng kỳ, đúng O/sổ. Thay parser/ánh xạ làm đổi chứng cứ của link mở → tx `held`, link review_held, không tự sửa. Tin phân loại lại sang O khác tạo tx mới sau khi gỡ, giữ tx cũ `retired` cách ly.

**Độ phủ chỉ quyết định kết luận âm.** Trước theo dõi, tính từ ngày VN đầu có tin nhận diện đúng tài khoản trong kỳ ánh xạ. Hiện ngày bắt đầu và nhãn “ước theo tin lưu”, không suy trước đó hoặc qua kỳ chưa đọc. Sau `monitor_at` (bắt đầu giám sát mapping), lịch 5 phút đối chiếu seen_at với last_seen_at, trạng thái nguồn và quyền kênh (§7).
- Android mất nhịp sau 45 phút, Gmail sau 30 phút. Mở khoảng chưa phủ từ nhịp tin cậy cuối. Thiếu checked_at hoặc lịch chậm quá 10 phút cũng chưa đủ căn cứ. Tắt kênh/quyền, thu hồi, đổi thiết bị hoặc mất lịch giữ lỗ đã ghi nhận kể cả khi kênh khỏe lại. App mất nhịp quá ba chu kỳ giữ lỗ vì `BankNotificationListenerService.java:15–29,71–73` chỉ đọc thông báo đến.
- Với riêng `heartbeat_lost` của SMS/email, chờ 30 phút từ lúc lịch thấy nhịp khỏe trở lại rồi mới cho phủ bù. Android ưu tiên nhịp, lịch 15 phút, lô 20 tin, chờ kết nối/đọc 10/15 giây mỗi tin (`QueueStore.java:66–75`, `GatewayWork.java:45,79,116–136,165–166`). Khoảng chờ đủ cho một chu kỳ và khoảng 8 phút 20 giây chờ mạng của một lô thường. Gmail quét từ con trỏ lùi 10 phút, `day-1m` là chu kỳ ban ngày (`src/lib/bank-events/gmailScript.ts:47–53,85–97,112–152`). Đây là ước lượng vì nhịp không xác nhận hết hàng, Gmail vẫn báo sống nếu quét lỗi.
- SMS ngoài danh sách ngân hàng → `ignored/sender`, không lưu số gửi. Tin ngân hàng không có tiền → `ignored/no_amount`. Tin có tiền nhưng không chắc → `unknown/unparsed` hoặc `unknown/ambiguous`, chỉ trừ ngày VN của tin trên cùng nguồn, kênh và sender_rule đã nhận diện. Tin chưa rõ người gửi, còn chờ, đang chạy, lỗi giải mã hay hết hạn chặn ngày của tin trên kênh đó. Không lấy ngày tải bù thay ngày tin.
- `bank_rec_windows_v1` gom các ngày theo sổ. Đọc ánh xạ, ngày đầu và khoảng thiếu một lần cho mỗi sổ, trừ ngày lỗi theo kênh, hợp nhất các kênh của cùng receiver rồi cắt ra từng cửa sổ. `bank_rec_coverage_v1` dùng chung hàm cho một khoảng.
- Cắt cửa sổ ở hiện tại. Đủ phủ khi có ánh xạ suốt khoảng và mỗi tài khoản của sổ có ít nhất một kênh hợp lệ tại từng thời điểm, không còn đoạn trống, tin tồn, lỗi giải mã/tách hoặc tin mơ hồ có thể thuộc phạm vi. Trả đoạn thiếu. Không hạ kết quả dương vì thiếu phủ.

### Trùng kênh

Giữ từng tin và tx để tách được. Cùng O, receiver, chiều, tiền mới xét chung. `group_id` UUID do máy chủ cấp, một nhóm một ứng viên. So với **mọi** thành viên kể cả cùng kênh, sát nửa đêm và tin đến muộn.
- Mã mạnh cùng loại trong miền duy nhất do ngân hàng quy định → gộp. Hai mã mạnh khác nhau cùng miền → tách. Cùng mã mạnh trong miền mà trái tiền/đích hoặc bằng chứng mạnh xung đột → cách ly. Không tách bản sao có cùng mã mạnh khi chưa xử lý sai nguồn.
- Mọi lần gộp, kể cả thủ công, chỉ so dấu khi cùng nhãn và cùng nguồn/kênh/sender_rule, hoặc khi cả hai cùng ghi rõ “sau giao dịch” (`after`). Khi có nhiều nhãn ưu tiên duy nhất `after`, rồi nhãn thường duy nhất, bỏ qua nếu vẫn mơ hồ. Edge băm số dư nguyên có dấu với salt riêng receiver thành `balance_tag`, SQL giữ loại nhãn và dấu phạm vi `balance_scope`. Khác dấu trên cặp so được → hai khoản. Trùng dấu và cách ≤5 phút → gộp. Không chuyển số dư thô ra khỏi Edge.
- Thiếu chứng cứ mà sát giờ ≤5 phút → nghi trùng. Nếu chỉ có giờ nhận, xét thêm khoảng trễ tới một ngày hai phía. Không nối bắc cầu qua hai khoản đã phân biệt, giữ tin bắc cầu ở conflict. `dup_state=single/merged/suspect/conflict`. Nhóm merged/suspect vẫn được suggested. Không ghép các trường rời từ hai tin nghi trùng để tạo bằng chứng mạnh.
- Đã chọn một thành viên thì các thành viên khác báo “Nghi trùng với khoản đã ghép”. G có thể chọn “Đây là khoản khác”, tách cả nhóm gộp theo số dư. Giữ group_id phía có link, cấp ID mới cho phần tách, lưu phân hoạch trong audit, tôn trọng khi chạy lại. Tin nối hai nhóm đang ghép → conflict, giữ hai link để rà, gỡ sai trước khi gộp.

## 5. Một bộ dò theo tập cho hai chiều

Hàm STABLE riêng `app_private.bank_rec_receipts_v1(o uuid,books uuid[],lo date,hi date,only_ids uuid[] DEFAULT NULL,amounts numeric[] DEFAULT NULL)` trả một dòng mỗi phiếu `{id,book,building,day,amount,kind,eligibility,snapshot}`. Kiểm cùng O suốt chuỗi. Lấy `income_expenses v` INCOME chưa xóa, sổ thật. Chỉ xét ghép khi approval_status APPROVED, posting_status POSTED. Chờ duyệt/ghi sổ hoặc nối lỗi là hồ sơ cần kiểm tra, không mời thu lại.
- `income_expense_postings.id=v.active_posting_id_v2`, đúng voucher_id, account_id, INCOME, POSTING, gross_amount = v.total_amount, không có reversal_of_id trỏ tới. Loại hủy/đảo, ảo, chuyển sổ, bàn giao, chênh chốt và hạng mục nội bộ cả sau gộp theo `phieu_chuyen_so_v1` (`20261225070946:46-67`). Worker dùng cùng tập điều kiện theo O thay `my_org_ids()`, kiểm tương đương.
- V5 có dấu đợt, tender hoặc `invoice.collection.v5` phải đi nhánh này. Nối `invoice_payment_tenders t` qua `t.voucher_id=v.id`, `invoice_payment_collections c` qua `c.id=t.collection_id=v.payment_collection_id`. Cùng invoice_id, c.status ACTIVE, c.reversed_at NULL, `t.account_id=v.account_id`, `t.payment_method='TK'`. Ngày c.collection_date, tiền t.gross_amount = t.retained_amount = v.total_amount, change_amount = 0.
- `t.payment_id IS NOT DISTINCT FROM v.payment_id`. Nếu có, payment đúng tender, đợt, hóa đơn, TK, ngày, chưa đảo, received_amount bằng tiền trên, amount = t.applied_amount >0. Nếu NULL cần applied_amount=0, credit_amount=retained_amount, có hợp đồng, không payment trỏ ngược, tổng `invoice_payment_allocations` đúng O/đợt/tender/phiếu đủ tiền và chỉ CUSTOMER_CREDIT. Sai → review, không rơi xuống nhánh khác.
- Cũ ngoài đợt nối duy nhất `v.payment_id=payments.id`, không tender/collection, đúng hóa đơn, TK chưa đảo. Lấy payment_date, received_amount dương khớp phiếu. Thiếu → review. Không thay bằng amount, không cộng lại tiền mặt, thẻ, dư, thối hay làm tròn.
- Cọc `contract.create.v2` hoặc phiếu tay `system_source IS NULL` độc lập, không hóa đơn/payment/đợt, dùng v.voucher_date và v.total_amount. Sổ có ánh xạ đúng lúc báo có thì xét bình thường, thêm “Phiếu không ghi hình thức thu” (`20261125133852:179-193`, `20261112093443:2938-2976`). Không suy TK từ loại BANK vì có cả TT (`20261225070946:75-85`).

`app_private.bank_rec_match_v1(o uuid,kind text,ids uuid[],draft jsonb,days int,delta numeric)` trả tập `{subject_id,state,match jsonb}`, kind voucher/tx/draft. Lõi chỉ owner gọi. Dựng lại đích từ DB, nháp C như một phiếu tạm. Với từng sổ, dùng ngày thu thật của tập đích, kể cả lệch ngày ghi sổ. Luật tương đương truy vấn sau.

```text
V = phiếu trong biên ngày đích ± 2*days, cộng nháp nếu có, bỏ TM/TT, đảo và nội bộ
T = khoản vào active của cùng sổ và O, nhóm theo §4, lấy cả thành viên sát biên
    khi đích là phiếu: tìm T trong ±days rồi V có thể tranh các T ấy, đảo chiều khi đích là T
E = V JOIN T ON sổ trùng, ánh xạ đúng lúc chuyển, |ngày thu − ngày VN| ≤ days, |T.tiền − V.tiền| ≤ delta
    giữ một cạnh mỗi (voucher_id,group_id), giữ tx làm chứng và chênh có dấu T.tiền − V.tiền
    lấy đủ đối thủ ở cả hai đầu, cả ngoài trang, kỳ, tòa và quyền xem, tra link mở dù ngoài biên
D = cạnh E đúng tiền với hai đầu đủ điều kiện chưa dùng, tính bậc theo voucher_id và group_id trước lọc hiển thị
    xếp bằng chứng theo thứ tự mã ngân hàng cùng loại, rồi phút ngân hàng trùng bill thành công đúng ngày/đích/tiền
    duy nhất = bậc 1 cả hai phía hoặc cạnh có bằng chứng mạnh thắng riêng mọi đối thủ của cả hai đầu
mỗi đích, xét theo thứ tự
    có link → linked hoặc review_held theo §6, bỏ link hết hiệu lực
    tranh chấp ẩn, conflict, giữ chỗ, hồ sơ chờ, cần phân bổ hoặc mâu thuẫn chưa giải được → review
    có cạnh D duy nhất, không mâu thuẫn → suggested
    còn cạnh chưa dùng (kể cả chỉ gần tiền) → review
    chỉ có đối ứng đã ghép → used
    từ phiếu / nháp → đủ phủ ? not_seen : unavailable
    từ báo có → no_voucher kèm gợi ý phòng, thêm room_unknown nếu thiếu căn cứ
```

- Xét mâu thuẫn trên từng cạnh. Bill phân biệt đúng một khoản theo phút thì ưu tiên cạnh đó, giữ cảnh báo lệch giờ trên cạnh khác. Không chọn theo thứ tự hay giờ nhập. Mâu thuẫn gồm mã cùng loại trái nhau, sai đích/tiền, bill cũ, lệch giờ ngân hàng ở độ chính xác chung, chờ/thất bại, ảnh dùng lại. Thiếu tên/ảnh/mã chỉ ghi thiếu. Nhiều phiếu chia một bill hoặc nhiều khoản cùng chứng cứ trả một phiếu → rà thủ công. Không thử ghép tổ hợp chỉ vì tổng bằng nhau.
- Tên khách CRM qua `nrm_vn`, chuyển Đ/đ thành D và viết hoa, gộp khoảng trắng, bỏ cụm mặc định ở hai đầu. Giữ TIEN PHONG trừ khi đi sau động từ nộp tiền hoặc trước số/THANG. Tên gồm 2–7 từ chữ, cho phép một chữ cái từ vị trí thứ hai, tối đa 100 ký tự. Loại lệnh, chuỗi số và cụm chung còn lại. Mã tham chiếu có nhãn, loại biết trước, tối đa 64 ký tự an toàn. Lịch sử chỉ so tên chuẩn đủ rõ. Thiếu họ/đệm chỉ là dấu hiệu phụ.
- Nội dung báo có dùng `payer` ở Edge và `bank_rec_payer_v1` ở SQL, chung bảng câu thử. Bỏ tiền tố MBVCB, FT, IBFT hoặc mã số. Chỉ nhận phần tên trước CK, chuyển, trả, nộp, đóng, gửi, TT, thanh toán, hoặc toàn bộ phần còn lại nếu chỉ có tên. Yêu cầu họ Việt trong danh mục hoặc cặp tên gọi thông dụng. Không nhận tên sau động từ, lệnh, công ty, cửa hàng. Tên hiếm có thể bị bỏ sót.
- `room_code` là mã duy nhất trong nội dung (phòng 101, P305, A-12, L04, B999). Chỉ phân định trong tập hợp đồng và hóa đơn đã qua quyền. Đúng mã và đúng nợ duy nhất → `crm:room_and_due`, ngang với tên trùng và đúng nợ. Nếu nhiều lựa chọn trùng tên, mã có thể phân định giữa chúng. Nếu tên hoặc lịch sử chỉ sang phòng khác thì giữ các lựa chọn để rà. Không tự ghép, không sinh lựa chọn vì mã phòng.
- Tập tòa theo sổ gồm `buildings.default_account_id_tk`, `building_receiving_cashbooks` TK và phiếu thực vào sổ. Cấu hình hiện tại không chứng minh quá khứ. Xét khách/phòng của hợp đồng có hiệu lực ngày chuyển, từ start_date đến actual_end_date hoặc end_date. Giao ngày đổi khách thì không mời thu. Đọc mọi khách qua `contract_customers` và `customers` cùng O, vỏ INVOKER lọc RLS cả hai bảng độc lập với hợp đồng, phòng và hóa đơn. customerId lấy từ khách duy nhất khớp tên hoặc đại diện nhìn thấy nếu không có tên khớp. Tên trùng trong cùng hợp đồng để NULL.
- Ưu tiên lịch sử §6, rồi tên trùng kèm số còn thu `greatest(total_amount-coalesce(paid_amount,0),0)` của hóa đơn được thu. Ghi rõ thời điểm tính, không gán nợ hiện tại cho quá khứ. Chỉ cùng tiền không chọn phòng. Khi không có lịch sử, mã phòng hoặc tên khớp, liệt kê tối đa 5 hóa đơn đúng số nợ với `reason=crm:due_only`, từng lựa chọn có canOpen theo quyền. Quá 5 trả roomHints rỗng, missing=[room_unknown], reasons=[crm:many_same_due]. canOpen cấp dòng chỉ bật khi có đúng một gợi ý nhờ lịch sử, tên hoặc mã phòng kèm nợ và đủ quyền mở hóa đơn. Giữ nhiều lựa chọn, thay đối thủ ẩn bằng cảnh báo chung, không trả ID, tên, tòa hoặc số đếm, không mời thu mới khi còn phiếu liên quan.

### Danh sách, lọc và đếm toàn kỳ

Dùng `LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public BEGIN ATOMIC` với một WITH/SELECT gắn OID lúc tạo (`20261024041712:412-443`, `scripts/apply-reviewed-migration.mjs:262-280`). Vỏ VOLATILE theo khuôn migration, truy vấn chỉ đọc. Không tạo vai hay cấp USAGE schema riêng.
- Lõi `bank_rec_vouchers_core_v1` STABLE DEFINER kiểm lại M/B/V/P và RLS phiếu, gom kiểm quyền theo cặp tòa/sổ rồi gọi `bank_rec_match_v1` một lần để lấy nhãn, tình trạng ảnh và chênh lệch. Không nhận ID đối thủ từ client. Tập trung gian cùng snapshot, giả SQL cho `vouchers` như sau.

```text
base MATERIALIZED = SELECT id,ngay_tien,total_amount FROM public.phieu_thu_chi_v1
  WHERE organization_id=o AND type='INCOME' AND deleted_at IS NULL AND NOT phieu_noi_bo
    AND ngay_tien thuộc kỳ AND bộ lọc thường theo RLS, sổ chỉ account_id, item/kỳ bằng EXISTS riêng
s MATERIALIZED = bank_rec_match_v1(o, 'label', ARRAY(SELECT id FROM base), NULL, days, delta, access_map)
r MATERIALIZED = SELECT b.*,s.state,s.has_image FROM base b JOIN s ON b.id=s.voucher_id
  WHERE lọc ảnh, trạng thái và EXISTS chênh có dấu thỏa cả hai cận nếu có
Page = (COUNT(*), SUM(total_amount), COUNT(*) GROUP BY state) trên r trước cursor
     + (SELECT id,ngay_tien,state,has_image FROM r WHERE (ngay_tien,id)<mốc nếu có ORDER BY ngay_tien DESC,id DESC LIMIT n)
```

`incoming` tương tự, mỗi nhóm một lần, ưu tiên tx đã ghép, rồi giờ ngân hàng, rồi ID ổn định để hiển thị. Thứ tự (effective_at,id) giảm. Phiếu và tiền vào dùng n 1–100, cursor kèm dấu bộ lọc, đổi phạm vi thì tải lại. Màn thường chỉ lấy nhãn cho ID trang, giữ thống kê cũ. Lọc đối soát thay cả danh sách và tổng, kể cả khi trang rỗng.
- Ước lượng ban đầu từ mẫu tổng hợp. 90 ngày khoảng 584 phiếu đích. Với 8 tin/ngày, ±1 cần khoảng 92×8=736 tin trực tiếp, khoảng 94×584/90 ≈ 610 phiếu gồm biên đối thủ. Trước lọc sổ/tiền khoảng 584×3×8=14.016 cặp trực tiếp theo ngày nếu đều, ±3 khoảng 32.704. Dùng I theo sổ/ngày và chỉ mục tender (`supabase/baseline/schema.sql:134109-134174`). Còn chi phí kiểm P theo ID. View và tập loại nội bộ có thể đọc cả lịch sử O.
- Đo riêng bằng `EXPLAIN (ANALYZE, BUFFERS)` trên PostgreSQL 17 cục bộ với `bank-reconcile-page.test.mjs`, tính độ phủ thật theo từng sổ. Dữ liệu giả gồm 19 tòa, 13 sổ, 3 nguồn, 1.300 phiếu, 750 khoản vào, 200 liên kết và 600 tin thêm (360 rác, 240 chưa gắn đuôi). Một lần đo cho preview 90,34 ms, detail 56,44 ms, 25 ID 43,33 ms, danh sách 90 ngày 219,30 ms, incoming 139,43 ms. Duyệt đủ 13 trang không lặp phiếu. Đây là thời gian thực thi SQL cục bộ, chưa đo qua PostgREST hay mạng.

## 6. Hiệu lực, khóa và chống lặp

`app_private.bank_rec_link_state_v1(o uuid,ids uuid[])` STABLE trả `{link_id,state,reason}` theo dữ liệu đầy đủ của O. Ảnh chụp nghiệp vụ lưu ID hai đầu, O, sổ, đợt, tender, payment, posting và posting_generation, cách thu, ngày, tiền, hợp đồng/phòng, revision đổi phương thức/tiền/sổ, receiver, ánh xạ và chứng cứ tx khi xác nhận.
- `linked` khi còn đúng. Hủy, xóa, đảo đợt/payment hoặc đảo dứt điểm không thay thế → expired, nhả logic ngay. Đổi tiền, ngày, sổ, phương thức, thay posting, sai quan hệ, mất mapping hoặc conflict → review_held, giữ chỗ hai đầu. Không suy đã xóa từ việc RLS ẩn hàng. Dùng revision nghiệp vụ kể cả đổi đi rồi đổi lại (`20260925082815:764-787`).
- Đổi ghi chú, ảnh hoặc thêm kênh xác nhận cùng khoản chỉ tính lại cảnh báo. Không tự gỡ. `version` mỗi cạnh là băm JSON chuẩn của ảnh chụp phiếu (gồm phiên bản ảnh/fact), ảnh chụp giao dịch (gồm nhóm, thành viên, map) và tập ID đối thủ hai chiều sắp thứ tự. Không trộn quyền hay công tắc. Kiểm chúng trực tiếp.
- Lịch sử gồm link đang linked, chưa quên, tên người chuyển rõ từ báo có hoặc từ ảnh đã được người xác nhận kiểm qua payerProofId. Nhóm theo O, sổ, tên, hợp đồng và phòng đúng ngày chuyển. `customer_id` ghi người đại diện khi xác nhận, có thể NULL. Đổi đại diện không thay hiệu lực liên kết. Thiếu tên, sai phòng hoặc hợp đồng không hiệu lực ngày chuyển thì không học. Trả số link riêng, lần cuối và nguồn ngay từ lần đầu. Không gộp người chỉ vì trùng tên, không học từ AI/nháp. Quên xóa tên học và đánh dấu trên link, không gỡ cặp, không tái học khi xử lý lại.

Mỗi lệnh ghi quyết định chạy trong một transaction READ COMMITTED, một O, không gọi mạng. Xác thực JWT, dạng đầu vào và thành viên M trước khi khóa O (settings cho phép A). Sau khóa, kiểm lại thành viên và quyền quyết định.
1. Quản trị ánh xạ và hoàn tất chuẩn hóa lấy khóa advisory chung cho ánh xạ trong transaction, rồi khóa hàng nguồn theo ID trước O. Nhờ vậy kiểm được cả khoảng chưa có hàng và selector giao nhau xuyên O. Ghép không khóa inbox hay nguồn. `lock_org_for_decision_v1(O)` trong câu riêng, sau chờ mới kiểm chủ/A hoặc `authorize_tenant_action_v3(actor,O,key,tòa,sổ)` cho từng quyền cần, kiểm cờ. Xem `supabase/baseline/schema.sql:3292-3309,15506-15525`.
2. Tra request theo O và thao tác, đối chiếu actor, hash đầu vào chuẩn. Khác trả PT409. Trùng thì kiểm quyền hiện tại, trả biên nhận và trạng thái hiện tại, không mở lại link. Xác nhận và gỡ lưu request_id và unlink_request_id trên link. Audit giữ hash và ID kết quả cho mọi q kể cả q mới trỏ đúng cặp. Việc A trước O dùng batch và `bank_event_audit.detail` dưới khóa nguồn.
3. Xác định cả link cũ giữ một trong hai đầu hoặc cùng group_id. Khóa FOR SHARE hàng tiền cần bảo vệ theo đợt → payment cũ ngoài đợt → hóa đơn → tender → payment V5 → phiếu → posting → sổ. Không khóa thêm phòng cọc sau O (`20261225063443:265-277,332-350,372-403`). Không ghi vào các hàng này.
4. Khóa FOR UPDATE receiver → mapping → mọi tx liên quan theo (group_id,id) → links → event/job cần đổi. Trong từng lớp theo UUID tăng, cùng thứ tự cho gỡ/quên/tách/ghi nền. Nếu thiếu hàng cần khóa ngược thứ tự thì hủy và đọc lại. Nhận việc SKIP LOCKED kết thúc transaction trước khi xử lý.
5. Đọc lại ở câu mới, kiểm quyền, cờ, phiên bản, hiệu lực, đối thủ và chạy lại §5. Riêng xác nhận thường đúng cặp đang linked trả link cũ và ghi biên nhận cho q mới. Nếu khác version hoặc rev → PT409. Chỉ xác nhận phiếu đã lưu, đúng tiền, sổ và kỳ, suggested hoặc người G chọn giữa các ứng viên đủ quyền với lý do đối chứng độc lập. Khi ghi luôn xét đối thủ trong toàn cửa sổ cấu hình, không cho thu hẹp để né tranh chấp. Cấm vượt mâu thuẫn, đối thủ ẩn, đã dùng, cần phân bổ hay nhóm conflict.
6. Đóng vật lý link expired dưới khóa **trước** khi dùng lại. Thay cặp cần G trên cả hai, ID + rev cũ và lý do, xét lại sau khi tạm loại link cũ. Đóng cũ, ghi mới, audit và biên nhận cùng commit hoặc rollback. Gỡ/quên cần lý do danh mục. Đua unique trả PT409, lỗi khóa tra lại rồi thử cùng request.

## 7. Tác vụ nền và AI

Lịch riêng `app_private.bank_rec_dispatch_v1() → int` mỗi 5 phút cập nhật gap, bù tin sót bằng anti-join và thu hồi vé/lease hết hạn. Đích mặc định cùng ref với `work_ai_tick_v1`. Khi có `test_env.danh_dau`, chỉ dùng đúng một ref hợp lệ khác production trong đó. Dấu thiếu dòng, sai dạng hoặc nhiều dòng thì không gửi. `queued → running → done/ignored/unmapped/failed/obsolete/unknown`, lỗi tạm tối đa 3 lượt cách 1 rồi 5 phút.
- Lịch và wake dùng chung khóa ngắn khi cấp vé. Mỗi nhịp chỉ một POST tối đa 100 vé, hạn 6 phút. Worker xử lý hai vé song song, mỗi vé gọi RPC tuần tự, dừng lấy vé sau 4 phút. Lịch không cấp lô mới nếu còn vé/lease hiệu lực. Wake cấp tối đa hai vé nhanh 90 giây trên toàn hệ thống, khi hết suất hoặc có lô lịch thì chỉ xếp hàng.
- Chỉ service_role được gọi các RPC máy chủ VOLATILE bên dưới. Hai chữ ký prepare và finish cho AI phân biệt với nhận tin bằng tên và số tham số.

| Chữ ký | Hợp đồng |
|---|---|
| `wake(event_id uuid,source_id uuid)` | Sau ingest kiểm quan hệ, thêm việc nếu thiếu, trả `{queued,ticket?}`. Heartbeat chỉ cập nhật giám sát. |
| `claim(ticket uuid)` | Tiêu vé một lần dưới SKIP LOCKED, gán lease 90 giây, trả `{kind,id,lease,until,version,input}` hoặc rỗng. Normalize lấy bản mã, keyId, nonce, hash và metadata tin. Chỉ dùng cho việc nhận tin. |
| `prepare(id uuid,lease uuid,version text,x jsonb)` | Normalize đưa quan sát §4 trừ số dư, trả selector hợp lệ, salt, mapRev hoặc unmapped. |
| `finish(id uuid,lease uuid,version text,x jsonb)` | `{state,reason?,senderRule?,observation?,balanceTag?}` → `{accepted,state}`. Kiểm lại O, cờ, mapping, phiên bản và lease, cập nhật event/tx/nhóm nguyên tử. Kiểm riêng dấu quan sát và dấu đích. Đích thay đổi chỉ cho hạ về ambiguous_account với đúng quan sát. Khóa các công ty bị ảnh hưởng theo UUID trước khi giữ nhóm. |
| `draft(preview_id uuid,actor_id uuid,content_hash text,version text)` | Edge gọi ai bằng JWT của người xem. Kiểm quyền, phiên, hash ảnh khi đọc bill và cấp lease 90 giây cho việc AI. Trả `{draftHandle,id,lease,state,expiresAt}`. |
| `prepare(id,lease,version,actor_id,purpose)` | purpose=ai. Kiểm trùng, trần lượt và tạm nghỉ. Ghi lượt pending theo O và ngày Việt Nam trước gửi. Phát lại không được gửi lần hai. |
| `finish(id,lease,version,actor_id,x)` | Kiểm usageId, lease, quyền và cấu hình. Lưu dữ kiện đã kiểm, cập nhật thống kê, không ghi nội dung vào log. |

- Worker riêng `bank-reconcile-worker` chạy trong phạm vi O đã xếp, không giả JWT nhân viên. Chuẩn hóa gắn tx cần enabled, không cần AI. Chỉ gửi ảnh hoặc tên tới 9router khi ai_enabled và ai_actor_id còn là chủ O. Kiểm lại lúc nhận, trước gửi và công bố. Mọi lần xem tra lại quyền người xem. Ghi `ai_usage_logs` pending theo O và user_id chủ bật, 9router, feature, model, sau đó trạng thái/token/độ trễ, không log nội dung (`supabase/baseline/schema.sql:103607-103625`).
- Danh sách không xếp việc. Khi mở form hoặc chi tiết, chỉ xếp hạng review có 2–5 ứng viên nhìn thấy, chưa dùng. Tắt cờ hủy việc chờ và đổi settings.rev. Từng việc ràng buộc phiên bản quyền, người gửi, đích, mọi cạnh và cài đặt, loại thời điểm động của độ phủ.
- Chỉ khi người dùng duyệt ảnh mới gọi ai để lấy jobId (previewId của nháp). Edge nhận JWT, o, x, jobId, version, maskRev=user-1 và bản JPEG đã che dạng data URL. Kiểm lại bằng JWT lúc nhận, trước gửi, sau phản hồi và trước khi trả dữ kiện. Hết hạn việc đọc sau 10 phút. Đổi quyền, dòng hoặc ảnh thì bỏ kết quả cũ.
- Khung cắt chỉ mở tệp cục bộ hoặc ảnh đã ký ở chi tiết. proofId là SHA-256 chuỗi tham chiếu lưu trong phiếu. SQL đối chiếu đợt/payment/phiếu/bổ sung, loại PDF và ảnh xác nhận nội bộ, kiểm storage_object_links, storage.objects và ie_supplement_objects. Không dùng thứ tự ảnh hoặc hash để cấp quyền.
- Trùng bản cắt được nhận diện bằng hash byte do Edge tính, cùng O, model, prompt và cách che. Chỉ báo trùng khi người dùng còn xem được phiếu và đúng phiên bản ảnh kia, không hiện ID phiếu khác. Hai bản cắt khác nhau không chứng minh cùng ảnh.
- Chỉ dùng NINEROUTER_BASE_URL và NINEROUTER_API_KEY trên Edge, máy chủ HTTPS do vận hành cấu hình, POST /v1/chat/completions, chỉ cx/gpt-6-luna. Không redirect, tool, applicationRoutes hay tuyến dự phòng.
- Canvas xoay theo hiển thị trình duyệt, xuất JPEG cạnh dài ≤1600 và ≤2 MiB, bỏ metadata. Người gửi kiểm bản đã cắt, che số dư, tài khoản, QR, OTP. Edge kiểm cấu trúc và kích thước, không thể xác định bí mật còn nằm trong pixel.
- Đọc ảnh trả `{status,amount,currency,at,precision,bank,beneficiaryLast4,payer,refType,refCode}`. Thiếu trả null, status success/pending/failed/unreadable/not_receipt. Kiểm VND nguyên, ngày giờ/offset, đuôi, tên và loại mã. Chỉ xét bill thành công có tin độc lập.
- Xếp hạng dùng mã c1…c5, tiền, giờ, chênh và tên đã lọc của bên chuyển và khách đại diện liên quan khi đủ quyền. Trả candidate hoặc null, reason POSSIBLE_NAME_MATCH hoặc INSUFFICIENT, matches/conflicts/missing chỉ nhận NAME, TIME, AMOUNT. Kiểm mã, dữ kiện tên và phiên bản. Chỉ thêm câu AI nhận thấy tên có thể cùng một người. SQL giữ nguyên trạng thái, không ghi lịch sử.
- `prepare` khóa theo O/ngày VN và dấu đầu vào. Tạo fact reading bằng khóa duy nhất sau kiểm hash byte ảnh và mask_rev. Một usage_id mỗi lượt, phát lại prepare không cấp lượt gửi thứ hai. Rank băm tập ứng viên có thứ tự và dữ kiện, hết hạn 24 giờ. Không tra kết quả nháp chỉ bằng hash.
- Chờ ảnh 30 giây, xếp hạng 20 giây. Mặc định 30 lượt mỗi công ty mỗi ngày Việt Nam khi bật, chủ có thể điều chỉnh qua settings.dailyLimit. Sau 5 lỗi liên tiếp nghỉ 10 phút. Mất phản hồi sau gửi ghi unknown, không tự gửi lại. Tính cả lượt mất lease sau gửi vào chuỗi lỗi. Lỗi xác định khi đọc ảnh giữ dấu trùng 10 phút, cho phép người dùng chủ động gửi lại sau dọn. Dọn mỗi 5 phút, nháp 10 phút, rank 24 giờ, fact theo retention_days. Lịch sử liên kết giữ nguyên.

### Chủ cần biết trước khi bật AI

Ảnh gốc có thể chứa số dư hoặc tài khoản đầy đủ ngay trong pixel. Các dữ liệu này vẫn tới dịch vụ nếu chỉ bỏ EXIF và hạn chế đầu ra. Cần duyệt vùng ảnh, tên tối thiểu, thời hạn lưu, tuyến và model thật, trần lượt. Bật `ai_enabled` không miễn bước che. Nếu chưa có mẫu an toàn thì vẫn dò SQL, AI chỉ nhận phần dữ liệu được phép.

## 8. Màn hình và kiểm chứng ở các bước sau

- `CollectPayForm`, `RecordPaymentDialog`, `BulkRecordPaymentDialog` chỉ dò TK/TT đủ trường sau 350 ms, hiện “Đang dò” rồi kết quả SQL trước. Chỉ form mở, tab hiện và not_seen mới dò lại mỗi 20 giây tối đa 5 phút (60 giây khi gộp nhiều dòng). Đổi dòng, ngày, tiền, sổ, ảnh, người, O hay quyền thì hủy kết quả cũ. Không lưu cache nhạy cảm ra đĩa.
- Giữ `runDurableCollection` và khóa thu. Khi chưa rõ, tra cùng actor/O/hóa đơn/key, không thu lại từ chức năng ghép. Lưu từng `{invoiceId,collectionId,recovered}` cả bulk/prior. Từ biên nhận mở detail ngoài form theo đợt, không lấy voucher đầu (`src/lib/pendingCollection.ts:90-99`, `src/hooks/useBulkRecordPayment.ts:274-306`). Lỗi sau ghi hiện “Đã lưu phiếu, chưa ghép”, chỉ thử ghép lại.
- Thu chi desktop/mobile thêm lọc, so phiếu/bill/báo có, gỡ/quên và danh sách tiền vào. Mở Thu tiền qua ID trong bộ nhớ, đọc lại C trước điền phòng, hóa đơn, sổ, tiền và ngày. Biến động số dư giữ riêng cho A, thêm nguồn, N/K, tiến độ và nhãn theo quyền. Danh sách làm mới khi quay lại hoặc sau thao tác, không hẹn giờ. Chỉ hiển thị câu từ mã lý do.

**15 ca dự kiến**, hai chiều, dữ liệu giả hai O, hai tòa chung sổ. Đối soát không đổi tổng thu, posting hay nợ. Chưa chạy các ca này.

| Ca | Dựng và kết quả mong đợi |
|---|---|
| 01 | Ghép lần đầu, kỳ sau đổi tiền → gợi ý phòng nhờ đúng một tiền lệ. |
| 02 | Phiếu cũ, đổi mặc định rồi báo có → tìm theo sổ cũ, hai chiều cùng link. Thử cả trước giám sát. |
| 03 | Tin trước, TK trên ba form → một lần thu, một link. TM/TT không gọi, bulk không dùng kép. |
| 04 | Hai khoản cùng tiền khác phút → review, bill đúng phút phân biệt, gỡ ảnh thì mất căn cứ. Bỏ AI đến muộn. |
| 05 | Hai phiếu tranh khoản, hai phiên đua xác nhận → không tự chọn, chỉ một link mở. Thử đối thủ ngoài kỳ và bị ẩn. |
| 06 | Sai O/sổ, trùng đuôi, nguồn chưa gắn, ánh xạ chồng → cách ly. Hai phiếu cùng ngày/tiền một sổ chỉ tăng K một lần mỗi tin. |
| 07 | Lệch hai dấu trong/ngoài ngưỡng → không suggested. Kiểm mức 6/7 và 300/301, lặp cùng tiền và mở hàng loạt. |
| 08 | App/SMS/Gmail, hai khoản thật cùng phút, hai loại số dư, vào–ra–vào → nhóm không dùng kép, tách đúng, chạy lại không gộp lại. |
| 09 | Nguồn khỏe, mất nhịp, giải mã lỗi, báo có muộn → phân biệt not_seen/unavailable, tin đúng vẫn suggested. AI 429, timeout, mã lạ không phá SQL. |
| 10 | Nhiều người/phòng, hết hợp đồng, đổi khách, quên → đúng quan hệ theo ngày, không tự học lại. |
| 11 | Hóa đơn có hợp đồng còn D>0, TM trả D rồi TK X>0, CREDIT, không thối/làm tròn, một ảnh đợt. TK applied=0, gross=retained=credit=X, hai payment_id NULL, CUSTOMER_CREDIT đủ X → so X một lần. Thiếu allocation hoặc applied>0 thiếu payment → review. Thử thêm thu phần, cọc/tay, loại nội bộ và phân bổ nhiều đầu. |
| 12 | Hủy/đảo/xóa nhả chỗ, đổi sổ/tiền/phương thức rồi đổi lại vẫn giữ, gỡ/lặp/mất mạng sau thu không nhân lịch sử hay thu. |
| 13 | JWT đúng/sai O, tòa, sổ, DENY, tráo ID/tệp/vé, thu hồi quyền → không lọt qua nhãn, tổng, cache, AI hoặc log. |
| 14 | Hơn 1.000 phiếu, hơn 25 tin, gần nửa đêm VN, lệch ngày ghi sổ, tạm dừng/tiếp tục → đủ trang, đúng tổng, không mất cặp cũ. |
| 15 | Bill cũ, chờ, thất bại, trùng, lệnh giả, ảnh chưa che, OTP, quảng cáo, tiền ra → không làm bằng chứng, không gửi dữ liệu cấm. |

Bước SQL tạo migration mới và `scripts/__tests__/bank-reconcile-*.test.mjs`. PGlite kiểm logic, PostgreSQL hai kết nối kiểm đua, đột biến quyền/tiền/unique. Sau đó Edge ở `supabase/functions/` cùng test Deno, hooks và components ở `src/` cùng Vitest. Khi điều phối trả TEST mới kiểm PostgREST/JWT/RLS, E2E hai viewport, ingest và 9router bằng fixture giả. Gate theo Contract, có cả hai reconcile-money khi đổi tiền. Lùi bằng tắt cờ.

## Trả lời phản biện

- **A** Giữ các điểm đã thống nhất ở §1 và §5–8, gồm khóa công ty trước quyết định ghi và không khóa chồng phòng cọc.
- **B1** Đồng ý. §4–5 chỉ dùng độ phủ để phân biệt hai kết quả âm, ghi rõ mốc lịch sử ước tính.
- **B2** Đồng ý tính một ứng viên và cho tách. Giới hạn phép so số dư cùng loại. `supabase/functions/_shared/bank-events-parse.ts:86,412-422` gom cả “khả dụng” lẫn “sau giao dịch” vào một trường. Tách theo hai số khác nghĩa có thể cho dùng cùng khoản hai lần.
- **B3** Đồng ý lưu tên lọc và mã có loại trong schema riêng, bỏ HMAC và bảng khóa tên. Chỉ giữ dấu số dư có muối.
- **B4** Đồng ý. Đọc dùng can_v3, preview chỉ khóa hạn mức riêng (§3).
- **B5** Đồng ý cho cọc và thu tay độc lập đạt suggested, cảnh báo thiếu hình thức, bỏ manualProof.
- **B6** Đồng ý bỏ EXIF, thu nhỏ và kiểm đầu ra. Bác gửi ảnh chưa che. `DAC-TA.md:102` cấm gửi số dư và số tài khoản đầy đủ. `supabase/functions/quick-entry/index.ts:480-486,620` chỉ kiểm dạng data URL rồi chọn tuyến, không chứng minh nội dung an toàn. Cách đọc ở §7.
- **B7** Đồng ý dùng tên tối thiểu để so viết tắt, thiếu họ hoặc tên gọi khác, chỉ bổ sung lý do.
- **B8** Đồng ý theo danh sách cụ thể 12 bảng (§2), gộp thành 11 RPC người dùng (§3).
- **B9** Đồng ý hai khóa view và confirm, mặc định cho chủ O, vẫn kiểm quyền dữ liệu.
- **B10** Đồng ý bỏ quét phiếu. Chỉ xếp lại tin, đếm việc còn lại và tự xếp sau gắn.
- **B11** Đồng ý giữ ngày, chiều, tiền trước gắn, xếp sổ theo K trên N tin (§4).
- **B12** Đồng ý worker theo O và việc đã cấp, phí ghi chủ bật, kiểm người xem khi đọc.
- **B13** Đồng ý mã phiên bản ba phần (§6), xét quyền và cờ trực tiếp dưới khóa.
- **B14** Đồng ý hạn mức 6 và 300, chỉ tính tiền khác trên cùng hóa đơn (§3).
- **B15** Đồng ý dừng hẹn giờ danh sách, chỉ dò lại form chưa thấy theo §8.
- **C1** Có, dùng INVOKER và helper riêng (§5). Theo `scripts/__tests__/network-center-admin-rpc-schema-profile.test.mjs:10-17` PostgREST chỉ mở api, public, graphql_public, không mở app_private. `20261225074512:30-73` giữ RLS và không cấp USAGE app_private. Chưa kiểm cấu hình đang chạy.
- **C2** Đã thêm truy vấn tập hợp, ước lượng và giới hạn của ước lượng tại §5.
- **C3** Giữ nhánh payment NULL, thêm fixture 11. Không có payment vẫn phải có phân bổ CUSTOMER_CREDIT (`20260925083655:812-828,909-926,1003-1016`).

## Chốt của điều phối sau bản 2

Mục này thắng khi khác các mục trên. Số đo là phép đếm chỉ đọc trên production, 90 ngày tới 25/12/2026.

- **B2: theo Codex.** `BALANCE_LABEL` gom «khả dụng» và «sau GD» vào một nhãn, nên chỉ so dấu số dư cùng nghĩa.
- **B6: giữ luật che trước khi gửi, đổi cách làm.** Không có cách nào nhận ra mẫu bill lạ ở máy chủ mà không đọc ảnh trước, nên bỏ «mẫu đã kiểm», bỏ xử lý ảnh trong Edge và bỏ việc nền tự đọc ảnh đã lưu.
  - Trình duyệt mở ảnh (tệp đang chọn, hoặc ảnh của phiếu mà người dùng xem được), người dùng kéo khung giữ lại và các ô che, xem đúng bản sẽ gửi rồi mới bấm gửi. Canvas xuất ảnh mới, không còn EXIF, cạnh dài ≤1600, ≤2 MiB.
  - Edge chỉ nhận bản đã cắt kèm đích (`previewId`, hoặc phiếu + `proofId`), kiểm magic bytes, kích thước và quyền trên đích. Không tải ảnh gốc. `mask_rev='user-1'`, `receipt_facts` thêm `masked_by`.
  - Dữ kiện đọc từ bản cắt chỉ là bằng chứng loại bill. Tranh chấp vẫn cần người có quyền xác nhận.
  - Tự gửi nguyên ảnh chỉ làm khi chủ đồng ý bằng lời. Chưa có thì không viết đường đó.
- **Cách thu `TT` phải vào đối soát.** 182 phiếu `TT` nằm ở 5 sổ hộ kinh doanh, 181 phiếu có ảnh, không sổ nào trùng 8 sổ nhận `TK`. Bỏ `TT` thì tiền vào các sổ này bị báo «chưa có phiếu» và mời thu lần hai.
  - Tập cách thu là `{TK,TT}` ở mọi chỗ §3, §5, §6, §8 đang ghi riêng `TK`. Payment phải cùng cách thu với tender. `receiving_cashbook_allowed_v1` nhận đúng cách thu của dòng. Tập tòa theo sổ thêm `buildings.default_account_id_tt` và `building_receiving_cashbooks` loại `TT`. `TM`, `CT` vẫn ngoài đối soát.
  - Dòng `TT` ở sổ chưa có ánh xạ trả `not_applicable`, màn hình không hiện gì. Dòng `TK` ở sổ chưa có ánh xạ vẫn là `unavailable`.
  - Kết luận âm của `TT` kèm lý do `may_settle_in_batch`, vì tiền quẹt máy có thể về gộp.
- **Ngưỡng tìm.** `settings.days` và `max_delta` là mức mặc định, không phải trần. Người có V được mở rộng từng lần tới 3 ngày và 10.000 đồng. Người chỉ có C dùng ngày mặc định và đúng tiền. Xác nhận xét đối thủ trong cửa sổ lớn hơn giữa mặc định và mức người dùng đang mở.
- **Đã đo, giữ nguyên.** Điều kiện §5 nhận đủ 508/508 phiếu `TK` và 182/182 phiếu `TT` còn hiệu lực. Cọc 23 phiếu (22 vào sổ nhận `TK`), phiếu tay 45 (32 vào sổ nhận `TK`).

### Phân bước viết mã

| Bước | Phạm vi |
|---|---|
| SQL 1 (xong) | Bảng, bộ dò, đọc, xác nhận. Phần `ai` trong kết quả trả `{state:"off"}`. |
| Nhận tin | Migration thứ hai và `bank-reconcile-worker`: `map`, `sources`, chuẩn hóa, gộp trùng, độ phủ, hàng đợi, lịch, báo việc sau ingest. Không có AI. |
| Màn hình | §8, chưa có AI. |
| AI | Migration thứ ba: `receipt_facts`, `receipt_images`, `ai_jobs`, RPC `ai`, `draft`, mở `aiEnabled` trong `settings`. `bank-reconcile-preview`, khung cắt và che ảnh. |
| Tự soát | Đọc lại toàn bộ thay đổi, chạy gate, sửa lỗi. |
