-- Quyền Hermes bổ sung, đóng khi chưa kích hoạt. Không đổi quyền CRM hoặc lựa chọn trên kết nối cũ.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';

WITH wanted(capability,mode) AS (VALUES
    ('warehouses.create','action'),
    ('warehouses.edit','action'),
    ('warehouses.delete','action'),
    ('hotline.create','action'),
    ('hotline.edit','action'),
    ('hotline.delete','action'),
    ('materials.create','action'),
    ('materials.edit','action'),
    ('materials.delete','action'),
    ('task_types.create','action'),
    ('task_types.edit','action'),
    ('task_types.delete','action'),
    ('vehicles.create','action'),
    ('vehicles.edit','action'),
    ('vehicles.delete','action'),
    ('assets.create','action'),
    ('assets.edit','action'),
    ('assets.delete','action'),
    ('services.create','action'),
    ('services.edit','action'),
    ('services.delete','action'),
    ('service_quotas.create','action'),
    ('service_quotas.edit','action'),
    ('service_quotas.delete','action'),
    ('tasks.complete','action'),
    ('customers.edit','action'),
    ('customers.delete','action'),
    ('leads.edit','action'),
    ('leads.delete','action'),
    ('meters.edit','action'),
    ('meters.delete','action'),
    ('deposits.reschedule','action'),
    ('deposits.delete','action'),
    ('rooms.create','action'),
    ('meters.create','action'),
    ('leads.convert','action'),
    ('areas.create','action'),
    ('areas.edit','action'),
    ('areas.delete','action'),
    ('notifications.edit','action'),
    ('notifications.delete','action'),
    ('buildings.create','action'),
    ('buildings.edit','action'),
    ('buildings.delete','action'),
    ('categories.create','action'),
    ('categories.edit','action'),
    ('categories.delete','action'),
    ('rooms.delete','action'),
    ('meter_readings.edit','action'),
    ('meter_readings.delete','action'),
    ('assets.move','action'),
    ('assets.maintain','action'),
    ('personal_finance.create','action'),
    ('personal_finance.edit','action'),
    ('personal_finance.delete','action'),
    ('templates.edit','action'),
    ('templates.delete','action'),
    ('settings.create','action'),
    ('settings.edit','action'),
    ('sale_phong.manage_settings','action'),
    ('contracts.handover','action'),
    ('tasks.approve','action'),
    ('chat_zalo.manage_templates','action'),
    ('auto_debt.edit','action'),
    ('auto_debt.delete','action'),
    ('cashbooks.edit','action'),
    ('cashbooks.delete','action'),
    ('areas.view','read'),
    ('templates.view','read'),
    ('settings.view','read'),
    ('sale_phong.view','read'),
    ('dashboard.view','read'),
    ('dashboard.view_finance','read'),
    ('thu_tien.report','read'),
    ('auto_debt.view','read'),
    ('users.view','read'),
    ('sale_phong.view_analytics','read'))
INSERT INTO app_private.hermes_capabilities(capability,mode,enabled)
  SELECT capability,mode,false FROM wanted ON CONFLICT (capability) DO NOTHING;

-- Đồng bộ với web-action-spec.mjs. Mỗi nhánh có tên cố định và bộ tham số đóng.
CREATE OR REPLACE FUNCTION app_private.hermes_web_catalog_v1()
RETURNS jsonb LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
  SELECT $spec$ {
    "web_warehouses.create": {"id":"warehouses.create","handler":"directory","scope":"organization_scope","title":"Tạo kho tài sản dùng chung","link":"/settings/categories/warehouses","fields":{"name":["text",true,"Tên",150],"location":["text",false,"Vị trí",500]},"key":"warehouses.create"},
    "web_warehouses.edit": {"id":"warehouses.edit","handler":"directory","scope":"organization_scope","title":"Sửa kho tài sản dùng chung","link":"/settings/categories/warehouses","fields":{"id":["uuid",true,"Mã bản ghi"],"name":["text",false,"Tên",150],"location":["text",false,"Vị trí",500]},"key":"warehouses.edit"},
    "web_warehouses.delete": {"id":"warehouses.delete","handler":"directory","scope":"organization_scope","title":"Xóa kho tài sản dùng chung","link":"/settings/categories/warehouses","fields":{"id":["uuid",true,"Mã bản ghi"]},"key":"warehouses.delete"},
    "web_hotline.create": {"id":"hotline.create","handler":"directory","scope":"organization_scope","title":"Tạo hotline","link":"/settings/categories/hotlines","fields":{"name":["text",true,"Tên",150],"phoneNumber":["text",true,"Số điện thoại",32],"description":["text",false,"Mô tả",1000],"isActive":["boolean",false,"Đang hoạt động"]},"key":"hotline.create"},
    "web_hotline.edit": {"id":"hotline.edit","handler":"directory","scope":"organization_scope","title":"Sửa hotline","link":"/settings/categories/hotlines","fields":{"id":["uuid",true,"Mã bản ghi"],"name":["text",false,"Tên",150],"phoneNumber":["text",false,"Số điện thoại",32],"description":["text",false,"Mô tả",1000],"isActive":["boolean",false,"Đang hoạt động"]},"key":"hotline.edit"},
    "web_hotline.delete": {"id":"hotline.delete","handler":"directory","scope":"organization_scope","title":"Xóa hotline","link":"/settings/categories/hotlines","fields":{"id":["uuid",true,"Mã bản ghi"]},"key":"hotline.delete"},
    "web_materials.create": {"id":"materials.create","handler":"directory","scope":"organization_scope","title":"Tạo vật tư","link":"/materials","fields":{"name":["text",true,"Tên",150],"code":["text",false,"Mã",60],"unit":["text",true,"Đơn vị tính",50],"categoryId":["uuid",false,"Mã danh mục vật tư"],"description":["text",false,"Mô tả",1000],"reorderLevel":["integer",false,"Ngưỡng cảnh báo hết hàng, số nguyên không âm"]},"key":"materials.create"},
    "web_materials.edit": {"id":"materials.edit","handler":"directory","scope":"organization_scope","title":"Sửa vật tư","link":"/materials","fields":{"id":["uuid",true,"Mã bản ghi"],"name":["text",false,"Tên",150],"code":["text",false,"Mã",60],"unit":["text",false,"Đơn vị tính",50],"categoryId":["uuid",false,"Mã danh mục vật tư"],"description":["text",false,"Mô tả",1000],"reorderLevel":["integer",false,"Ngưỡng cảnh báo hết hàng, số nguyên không âm"]},"key":"materials.edit"},
    "web_materials.delete": {"id":"materials.delete","handler":"directory","scope":"organization_scope","title":"Xóa vật tư","link":"/materials","fields":{"id":["uuid",true,"Mã bản ghi"]},"key":"materials.delete"},
    "web_task_types.create": {"id":"task_types.create","handler":"directory","scope":"organization_scope","title":"Tạo loại công việc","link":"/settings/categories/task-types","fields":{"name":["text",true,"Tên",150],"jobGroupId":["uuid",true,"Mã nhóm công việc"],"defaultDepartmentId":["uuid",true,"Mã bộ phận thực hiện"],"defaultPriority":["oneOf",false,"Độ ưu tiên",["LOW","MEDIUM","HIGH","URGENT"]],"customerContactDeadline":["integer",false,"Hạn liên hệ khách"],"acceptanceDeadline":["integer",false,"Hạn tiếp nhận"],"completionDeadline":["integer",false,"Hạn hoàn thành"],"businessHoursOnly":["boolean",false,"Chỉ trong giờ hành chính"],"bonusAmount":["integer",false,"Mức thưởng"],"isRepair":["boolean",false,"Là việc sửa chữa"],"isContract":["boolean",false,"Là việc hợp đồng"],"countsForSalary":["boolean",false,"Tính vào lương"]},"key":"task_types.create"},
    "web_task_types.edit": {"id":"task_types.edit","handler":"directory","scope":"organization_scope","title":"Sửa loại công việc","link":"/settings/categories/task-types","fields":{"id":["uuid",true,"Mã bản ghi"],"name":["text",false,"Tên",150],"jobGroupId":["uuid",false,"Mã nhóm công việc"],"defaultDepartmentId":["uuid",false,"Mã bộ phận thực hiện"],"defaultPriority":["oneOf",false,"Độ ưu tiên",["LOW","MEDIUM","HIGH","URGENT"]],"customerContactDeadline":["integer",false,"Hạn liên hệ khách"],"acceptanceDeadline":["integer",false,"Hạn tiếp nhận"],"completionDeadline":["integer",false,"Hạn hoàn thành"],"businessHoursOnly":["boolean",false,"Chỉ trong giờ hành chính"],"bonusAmount":["integer",false,"Mức thưởng"],"isRepair":["boolean",false,"Là việc sửa chữa"],"isContract":["boolean",false,"Là việc hợp đồng"],"countsForSalary":["boolean",false,"Tính vào lương"]},"key":"task_types.edit"},
    "web_task_types.delete": {"id":"task_types.delete","handler":"directory","scope":"organization_scope","title":"Xóa loại công việc","link":"/settings/categories/task-types","fields":{"id":["uuid",true,"Mã bản ghi"]},"key":"task_types.delete"},
    "web_vehicles.create": {"id":"vehicles.create","handler":"directory","scope":"building","title":"Tạo phương tiện","link":"/vehicles","fields":{"buildingId":["uuid",true,"Mã tòa nhà"],"vehicleType":["oneOf",true,"Loại phương tiện",["MOTORBIKE","CAR","BICYCLE","ELECTRIC_BIKE","OTHER"]],"vehicleName":["text",true,"Tên dòng xe",150],"color":["text",true,"Màu xe",60],"licensePlate":["text",true,"Biển số",50],"ownerName":["text",true,"Tên chủ xe",150],"ticketNumber":["text",false,"Số vé",60],"roomId":["uuid",false,"Mã phòng trong tòa nhà"]},"key":"vehicles.create"},
    "web_vehicles.edit": {"id":"vehicles.edit","handler":"directory","scope":"building","title":"Sửa phương tiện","link":"/vehicles","fields":{"id":["uuid",true,"Mã bản ghi"],"buildingId":["uuid",true,"Mã tòa nhà"],"vehicleType":["oneOf",false,"Loại phương tiện",["MOTORBIKE","CAR","BICYCLE","ELECTRIC_BIKE","OTHER"]],"vehicleName":["text",false,"Tên dòng xe",150],"color":["text",false,"Màu xe",60],"licensePlate":["text",false,"Biển số",50],"ownerName":["text",false,"Tên chủ xe",150],"ticketNumber":["text",false,"Số vé",60],"roomId":["uuid",false,"Mã phòng trong tòa nhà"]},"key":"vehicles.edit"},
    "web_vehicles.delete": {"id":"vehicles.delete","handler":"directory","scope":"building","title":"Xóa phương tiện","link":"/vehicles","fields":{"id":["uuid",true,"Mã bản ghi"],"buildingId":["uuid",true,"Mã tòa nhà"]},"key":"vehicles.delete"},
    "web_assets.create": {"id":"assets.create","handler":"directory","scope":"building","title":"Tạo tài sản","link":"/assets","fields":{"buildingId":["uuid",true,"Mã tòa nhà"],"name":["text",true,"Tên",150],"code":["text",false,"Mã",60],"categoryId":["uuid",true,"Mã loại tài sản"],"supplierId":["uuid",false,"Mã nhà cung cấp"],"quantity":["integer",true,"Số lượng từ 1"],"condition":["oneOf",true,"Tình trạng",["NEW","GOOD","FAIR","POOR","BROKEN"]],"purchaseDate":["date",false,"Ngày mua (YYYY-MM-DD)"],"purchasePrice":["integer",true,"Giá mua"],"roomId":["uuid",false,"Mã phòng trong tòa nhà"],"description":["text",false,"Mô tả",1000]},"key":"assets.create"},
    "web_assets.edit": {"id":"assets.edit","handler":"directory","scope":"building","title":"Sửa tài sản","link":"/assets","fields":{"id":["uuid",true,"Mã bản ghi"],"buildingId":["uuid",true,"Mã tòa nhà"],"name":["text",false,"Tên",150],"code":["text",false,"Mã",60],"categoryId":["uuid",false,"Mã loại tài sản"],"supplierId":["uuid",false,"Mã nhà cung cấp"],"quantity":["integer",false,"Số lượng từ 1"],"condition":["oneOf",false,"Tình trạng",["NEW","GOOD","FAIR","POOR","BROKEN"]],"purchaseDate":["date",false,"Ngày mua (YYYY-MM-DD)"],"purchasePrice":["integer",false,"Giá mua"],"roomId":["uuid",false,"Mã phòng trong tòa nhà"],"description":["text",false,"Mô tả",1000]},"key":"assets.edit"},
    "web_assets.delete": {"id":"assets.delete","handler":"directory","scope":"building","title":"Xóa tài sản","link":"/assets","fields":{"id":["uuid",true,"Mã bản ghi"],"buildingId":["uuid",true,"Mã tòa nhà"]},"key":"assets.delete"},
    "web_services.create": {"id":"services.create","handler":"directory","scope":"building","title":"Tạo dịch vụ một tòa","link":"/services","fields":{"buildingId":["uuid",true,"Mã tòa nhà"],"name":["text",true,"Tên",150],"feeType":["oneOf",true,"Loại phí",["TIEN_PHI_DICH_VU","TIEN_DIEN","TIEN_NUOC","TIEN_PHI_KHAC","TIEN_VE_SINH"]],"pricingType":["oneOf",true,"Cách tính đơn giá",["DON_GIA_CO_DINH_THANG","DON_GIA_CO_DINH_DONG_HO","DON_GIA_BIEN_DONG","DON_GIA_THEO_NGUOI","DON_GIA_THEO_PHONG"]],"unitPrice":["integer",true,"Đơn giá"],"unit":["text",false,"Đơn vị",50],"quotaId":["uuid",false,"Mã định mức dịch vụ"],"description":["text",false,"Mô tả",1000]},"key":"services.create"},
    "web_services.edit": {"id":"services.edit","handler":"directory","scope":"building","title":"Sửa dịch vụ một tòa","link":"/services","fields":{"id":["uuid",true,"Mã bản ghi"],"buildingId":["uuid",true,"Mã tòa nhà"],"name":["text",false,"Tên",150],"feeType":["oneOf",false,"Loại phí",["TIEN_PHI_DICH_VU","TIEN_DIEN","TIEN_NUOC","TIEN_PHI_KHAC","TIEN_VE_SINH"]],"pricingType":["oneOf",false,"Cách tính đơn giá",["DON_GIA_CO_DINH_THANG","DON_GIA_CO_DINH_DONG_HO","DON_GIA_BIEN_DONG","DON_GIA_THEO_NGUOI","DON_GIA_THEO_PHONG"]],"unitPrice":["integer",false,"Đơn giá"],"unit":["text",false,"Đơn vị",50],"quotaId":["uuid",false,"Mã định mức dịch vụ"],"description":["text",false,"Mô tả",1000]},"key":"services.edit"},
    "web_services.delete": {"id":"services.delete","handler":"directory","scope":"building","title":"Xóa dịch vụ một tòa","link":"/services","fields":{"id":["uuid",true,"Mã bản ghi"],"buildingId":["uuid",true,"Mã tòa nhà"]},"key":"services.delete"},
    "web_service_quotas.create": {"id":"service_quotas.create","handler":"directory","scope":"organization_scope","title":"Tạo định mức dịch vụ","link":"/settings/categories/service-quotas","fields":{"name":["text",true,"Tên",150],"description":["text",false,"Mô tả",1000],"tiers":["text",true,"Các bậc từ:đến:đơn giá, ví dụ 0:50:2000,50:*:3000. Dấu * cho bậc cuối không giới hạn.",1000]},"key":"service_quotas.create"},
    "web_service_quotas.edit": {"id":"service_quotas.edit","handler":"directory","scope":"organization_scope","title":"Sửa định mức dịch vụ","link":"/settings/categories/service-quotas","fields":{"id":["uuid",true,"Mã bản ghi"],"name":["text",false,"Tên",150],"description":["text",false,"Mô tả",1000],"tiers":["text",false,"Các bậc từ:đến:đơn giá, ví dụ 0:50:2000,50:*:3000. Dấu * cho bậc cuối không giới hạn.",1000]},"key":"service_quotas.edit"},
    "web_service_quotas.delete": {"id":"service_quotas.delete","handler":"directory","scope":"organization_scope","title":"Xóa định mức dịch vụ","link":"/settings/categories/service-quotas","fields":{"id":["uuid",true,"Mã bản ghi"]},"key":"service_quotas.delete"},
    "web_tasks.complete": {"id":"tasks.complete","handler":"operations","scope":"building","title":"Hoàn thành việc tôi nhận, không yêu cầu ảnh, không phải kiểm tra nhà","link":"/tasks","fields":{"id":["uuid",true,"UUID công việc"],"note":["text",false,"Ghi chú hoàn thành",1000]},"key":"tasks.complete"},
    "web_customers.edit": {"id":"customers.edit","handler":"operations","scope":"organization_scope","title":"Thay ghi chú cư dân","link":"/customers","fields":{"id":["uuid",true,"UUID cư dân"],"notes":["text",true,"Nội dung thay cho ghi chú cũ",1000]},"key":"customers.edit"},
    "web_customers.delete": {"id":"customers.delete","handler":"operations","scope":"organization_scope","title":"Xóa mềm cư dân không có hợp đồng hiệu lực","link":"/customers","fields":{"id":["uuid",true,"UUID cư dân"]},"key":"customers.delete"},
    "web_leads.edit": {"id":"leads.edit","handler":"operations","scope":"building","title":"Thay ghi chú khách hẹn đã gắn tòa","link":"/leads","fields":{"id":["uuid",true,"UUID khách hẹn"],"notes":["text",true,"Nội dung thay cho ghi chú cũ",1000]},"key":"leads.edit"},
    "web_leads.delete": {"id":"leads.delete","handler":"operations","scope":"building","title":"Xóa mềm khách hẹn đã gắn tòa, chưa chuyển đổi","link":"/leads","fields":{"id":["uuid",true,"UUID khách hẹn"]},"key":"leads.delete"},
    "web_meters.edit": {"id":"meters.edit","handler":"operations","scope":"building","title":"Cập nhật ghi chú vị trí công tơ","link":"/settings/meters","fields":{"id":["uuid",true,"UUID công tơ"],"locationNote":["text",true,"Vị trí mới thay cho ghi chú cũ",200]},"key":"meters.edit"},
    "web_meters.delete": {"id":"meters.delete","handler":"operations","scope":"building","title":"Xóa mềm công tơ chưa có chỉ số","link":"/settings/meters","fields":{"id":["uuid",true,"UUID công tơ"]},"key":"meters.delete"},
    "web_deposits.edit": {"id":"deposits.edit","handler":"operations","scope":"building","title":"Đổi lịch giữ chỗ, giữ nguyên các ngày không nêu","link":"/deposits","fields":{"id":["uuid",true,"UUID giữ chỗ, không phải phiếu thu"],"holdUntil":["date",true,"Hạn giữ chỗ mới"],"intendedMoveInOn":["date",false,"Ngày dự kiến vào"],"topupDueOn":["date",false,"Ngày hẹn bổ sung cọc"]},"key":"deposits.reschedule"},
    "web_deposits.delete": {"id":"deposits.delete","handler":"operations","scope":"building","title":"Hủy giữ chỗ không còn phiếu thu hiệu lực","link":"/deposits","fields":{"id":["uuid",true,"UUID giữ chỗ, không phải phiếu thu"]},"key":"deposits.delete"},
    "web_rooms.create": {"id":"rooms.create","handler":"property","scope":"building","title":"Tạo phòng trống trên tầng đã có","link":"/apartments","fields":{"buildingId":["uuid",true,"UUID tòa nhà"],"floor":["integer",true,"Số tầng đang có"],"name":["text",true,"Tên phòng",80],"rentPrice":["integer",true,"Tiền thuê VND"],"depositAmount":["integer",true,"Tiền cọc VND"]},"key":"rooms.create"},
    "web_meters.create": {"id":"meters.create","handler":"property","scope":"building","title":"Tạo công tơ của phòng đã có","link":"/settings/meters","fields":{"buildingId":["uuid",true,"UUID tòa nhà"],"roomId":["uuid",true,"UUID phòng"],"code":["text",true,"Mã công tơ",80],"meterType":["oneOf",true,"Loại công tơ",["ELECTRICITY","WATER","GAS"]],"initialReading":["integer",true,"Chỉ số ban đầu là số nguyên không âm"]},"key":"meters.create"},
    "web_leads.convert": {"id":"leads.convert","handler":"property","scope":"building","title":"Hoàn tất chuyển đổi khách hẹn có phiếu thu cọc khớp sẵn","link":"/leads","fields":{"id":["uuid",true,"UUID khách hẹn"],"voucherId":["uuid",true,"UUID phiếu thu cọc từ đúng lần chuyển đổi"]},"key":"leads.convert"},
    "web_areas.create": {"id":"areas.create","handler":"property","scope":"organization_scope","title":"Tạo khu vực chưa gắn tòa","link":"/buildings","fields":{"name":["text",true,"Tên khu vực",100]},"key":"areas.create"},
    "web_areas.edit": {"id":"areas.edit","handler":"property","scope":"organization_scope","title":"Đổi tên khu vực","link":"/buildings","fields":{"id":["uuid",true,"UUID khu vực"],"name":["text",true,"Tên khu vực mới",100]},"key":"areas.edit"},
    "web_areas.delete": {"id":"areas.delete","handler":"property","scope":"organization_scope","title":"Xóa mềm khu vực và gỡ liên kết các tòa","link":"/buildings","fields":{"id":["uuid",true,"UUID khu vực"]},"key":"areas.delete"},
    "web_notifications.edit": {"id":"notifications.edit","handler":"property","scope":"self","title":"Đánh dấu đã đọc một thông báo trong ứng dụng của chính tôi","link":"/notifications","fields":{"id":["uuid",true,"UUID thông báo"]},"key":"notifications.edit"},
    "web_notifications.delete": {"id":"notifications.delete","handler":"property","scope":"self","title":"Xóa một thông báo trong ứng dụng của chính tôi đã đọc","link":"/notifications","fields":{"id":["uuid",true,"UUID thông báo"]},"key":"notifications.delete"},
    "web_buildings.create": {"id":"buildings.create","handler":"building","scope":"organization_scope","title":"Tạo nhanh tòa nhà đang hoạt động","link":"/buildings","fields":{"name":["text",true,"Tên tòa nhà",100],"code":["text",false,"Mã tòa nhà",32]},"key":"buildings.create"},
    "web_buildings.edit": {"id":"buildings.edit","handler":"building","scope":"building","title":"Đổi tên tòa nhà","link":"/buildings","fields":{"id":["uuid",true,"UUID tòa nhà"],"name":["text",true,"Tên mới",100]},"key":"buildings.edit"},
    "web_buildings.delete": {"id":"buildings.delete","handler":"building","scope":"building","title":"Xóa mềm tòa nhà trống","link":"/buildings","fields":{"id":["uuid",true,"UUID tòa nhà"]},"key":"buildings.delete"},
    "web_categories.create": {"id":"categories.create","handler":"building","scope":"building","title":"Thêm tầng vào tòa nhà","link":"/settings/categories/floors","fields":{"buildingId":["uuid",true,"UUID tòa nhà"],"floor":["integer",true,"Số tầng từ 1 đến 999"],"name":["text",true,"Tên tầng",100]},"key":"categories.create"},
    "web_categories.edit": {"id":"categories.edit","handler":"building","scope":"building","title":"Đổi tên tầng","link":"/settings/categories/floors","fields":{"id":["uuid",true,"UUID tầng của tòa"],"name":["text",true,"Tên mới",100]},"key":"categories.edit"},
    "web_categories.delete": {"id":"categories.delete","handler":"building","scope":"building","title":"Xóa tầng trống","link":"/settings/categories/floors","fields":{"id":["uuid",true,"UUID tầng của tòa"]},"key":"categories.delete"},
    "web_rooms.delete": {"id":"rooms.delete","handler":"building","scope":"building","title":"Xóa mềm phòng trống chưa có giao dịch","link":"/apartments","fields":{"id":["uuid",true,"UUID phòng"]},"key":"rooms.delete"},
    "web_meter_readings.edit": {"id":"meter_readings.edit","handler":"extra","scope":"building","title":"Sửa một chỉ số công tơ","link":"/meter-readings","fields":{"id":["uuid",true,"Mã bản ghi chỉ số"],"currentReading":["text",false,"Chỉ số mới, tối đa 8 số nguyên và 2 chữ số thập phân, ví dụ 125.75",11],"readingDate":["date",false,"Ngày chốt"],"notes":["text",false,"Ghi chú",1000]},"key":"meter_readings.edit"},
    "web_meter_readings.delete": {"id":"meter_readings.delete","handler":"extra","scope":"building","title":"Xóa một chỉ số công tơ","link":"/meter-readings","fields":{"id":["uuid",true,"Mã bản ghi chỉ số"]},"key":"meter_readings.delete"},
    "web_assets.move": {"id":"assets.move","handler":"extra","scope":"building","title":"Ghi lịch sử di chuyển tài sản trong tòa, giữ nguyên phòng trên hồ sơ tài sản","link":"/settings/categories/asset-movements","fields":{"assetId":["uuid",true,"Mã tài sản"],"roomId":["uuid",true,"Mã phòng đích trong cùng tòa"],"quantity":["integer",true,"Số lượng di chuyển"],"movementDate":["date",true,"Ngày di chuyển"],"reason":["text",false,"Lý do",500]},"key":"assets.move"},
    "web_assets.maintain": {"id":"assets.maintain","handler":"extra","scope":"building","title":"Tạo phiếu bảo trì tài sản","link":"/settings/categories/asset-maintenance","fields":{"assetId":["uuid",true,"Mã tài sản"],"issueDescription":["text",true,"Mô tả công việc bảo trì",1000],"maintenanceDate":["date",true,"Ngày bảo trì"],"cost":["integer",false,"Chi phí bảo trì bằng đồng"],"assignToMe":["boolean",false,"Giao cho chính tôi"],"status":["oneOf",true,"Trạng thái",["PENDING","IN_PROGRESS","COMPLETED"]],"notes":["text",false,"Ghi chú",1000]},"key":"assets.maintain"},
    "web_personal_finance.create": {"id":"personal_finance.create","handler":"more","scope":"self","title":"Ghi một khoản thu hoặc chi vào ví cá nhân của tôi","link":"/finance/personal-wallet","fields":{"walletId":["uuid",true,"UUID ví cá nhân đang hiện từ personal_wallets"],"type":["oneOf",true,"Thu hoặc chi cá nhân",["INCOME","EXPENSE"]],"categoryName":["text",true,"Tên chính xác danh mục có sẵn, đúng loại thu hoặc chi",80],"amount":["integer",true,"Số đồng nguyên từ 1 đến 1.000.000.000.000"],"date":["date",true,"Ngày giao dịch theo YYYY-MM-DD"],"description":["text",false,"Mô tả giao dịch",500]},"key":"personal_finance.create"},
    "web_personal_finance.edit": {"id":"personal_finance.edit","handler":"more","scope":"self","title":"Sửa số tiền, ngày hoặc mô tả giao dịch cá nhân của tôi","link":"/finance/personal-wallet","fields":{"id":["uuid",true,"UUID giao dịch cá nhân từ personal_transactions"],"amount":["integer",false,"Số đồng nguyên từ 1 đến 1.000.000.000.000"],"date":["date",false,"Ngày giao dịch theo YYYY-MM-DD"],"description":["text",false,"Mô tả giao dịch",500]},"key":"personal_finance.edit"},
    "web_personal_finance.delete": {"id":"personal_finance.delete","handler":"more","scope":"self","title":"Xóa mềm một giao dịch cá nhân của tôi","link":"/finance/personal-wallet","fields":{"id":["uuid",true,"UUID giao dịch cá nhân từ personal_transactions"]},"key":"personal_finance.delete"},
    "web_templates.edit": {"id":"templates.edit","handler":"forms","scope":"organization_scope","title":"Đổi tên biểu mẫu chưa đặt làm mặc định","link":"/settings/templates","fields":{"id":["uuid",true,"UUID biểu mẫu từ danh sách, không dùng URL tệp"],"name":["text",true,"Tên biểu mẫu mới",120]},"key":"templates.edit"},
    "web_templates.delete": {"id":"templates.delete","handler":"forms","scope":"organization_scope","title":"Xóa mềm biểu mẫu chưa được liên kết và không mặc định","link":"/settings/templates","fields":{"id":["uuid",true,"UUID biểu mẫu từ danh sách, không dùng URL tệp"]},"key":"templates.delete"},
    "web_settings.create": {"id":"settings.create","handler":"forms","scope":"organization_scope","title":"Lưu lần đầu tùy chọn hiển thị hợp đồng sắp hết hạn của tôi","link":"/settings/general","fields":{"enabled":["boolean",true,"Hiển thị trạng thái hợp đồng sắp hết hạn cho tài khoản này"]},"key":"settings.create"},
    "web_settings.edit": {"id":"settings.edit","handler":"forms","scope":"organization_scope","title":"Đổi tùy chọn hiển thị hợp đồng sắp hết hạn của tôi","link":"/settings/general","fields":{"enabled":["boolean",true,"Hiển thị trạng thái hợp đồng sắp hết hạn cho tài khoản này"]},"key":"settings.edit"},
    "web_sale_phong.manage_settings": {"id":"sale_phong.manage_settings","handler":"forms","scope":"organization_scope","title":"Đổi số ngày báo sắp trống trên trang Sale Phòng của công ty","link":"/sale-phong","fields":{"soonDays":["integer",true,"Số ngày từ 0 đến 365, không sửa hotline hay chính sách"]},"key":"sale_phong.manage_settings"},
    "web_contracts.handover": {"id":"contracts.handover","handler":"next_tasks","scope":"building","title":"Lập biên bản tài sản chưa ký cho hợp đồng đang hiệu lực","link":"/assets","fields":{"id":["uuid",true,"Mã hợp đồng đang hiệu lực"],"type":["oneOf",true,"Nhận hoặc trả căn hộ",["CHECK_IN","CHECK_OUT"]],"date":["date",true,"Ngày bàn giao"],"items":["text",true,"Danh sách tài sản do người dùng cung cấp, dạng {\"items\":[\"1 bàn\",\"2 ghế\"]} (1–40 dòng)",2000]},"key":"contracts.handover"},
    "web_tasks.approve": {"id":"tasks.approve","handler":"next_tasks","scope":"building","title":"Chủ công ty duyệt hoặc từ chối yêu cầu xin dời hạn đang chờ","link":"/my-day/ly-do-doi","fields":{"id":["uuid",true,"Mã công việc đang xin dời hạn"],"decision":["oneOf",true,"Chấp nhận hoặc từ chối xin dời, không dùng để nghiệm thu",["ACCEPT","REJECT"]]},"key":"tasks.approve"},
    "web_chat_zalo.manage_templates": {"id":"chat_zalo.manage_templates","handler":"next_directory","scope":"organization_scope","title":"Tạo, sửa, bật hoặc tắt mẫu tin soạn nhanh dùng chung trong công ty","link":"/chat-zalo","fields":{"operation":["oneOf",true,"CREATE để tạo mẫu, EDIT để sửa hoặc bật/tắt mẫu thường. Không gửi tin, không ZNS",["CREATE","EDIT"]],"id":["uuid",false,"Mã mẫu soạn nhanh, bắt buộc khi EDIT, bỏ khi CREATE"],"title":["text",false,"Tiêu đề mẫu, bắt buộc khi CREATE",100],"body":["text",false,"Nội dung mẫu soạn nhanh, bắt buộc khi CREATE. Chỉ dùng nội dung người dùng đã cung cấp",2000],"color":["text",false,"Màu dạng #rrggbb",7],"isActive":["boolean",false,"Đưa mẫu vào danh sách soạn nhanh. Mặc định bật khi tạo"]},"key":"chat_zalo.manage_templates"},
    "web_auto_debt.edit": {"id":"auto_debt.edit","handler":"next_work","scope":"organization_scope","title":"Bật hoặc tắt cấu hình gạch nợ toàn công ty đã có, giữ nguyên tài khoản","link":"/settings/categories/auto-debt","fields":{"id":["uuid",true,"Mã cấu hình gạch nợ đã có. Tra theo trạng thái hoặc ngày tạo, không nhập số tài khoản"],"enabled":["boolean",true,"Bật hoặc tắt cấu hình"]},"key":"auto_debt.edit"},
    "web_auto_debt.delete": {"id":"auto_debt.delete","handler":"next_work","scope":"organization_scope","title":"Xóa vĩnh viễn cấu hình gạch nợ toàn công ty đang tắt và không có quy tắc","link":"/settings/categories/auto-debt","fields":{"id":["uuid",true,"Mã cấu hình đang tắt. Tra theo ngày tạo hoặc trạng thái, không nhập số tài khoản"]},"key":"auto_debt.delete"},
    "web_cashbooks.edit": {"id":"cashbooks.edit","handler":"cashbook","scope":"organization_scope","title":"Đổi tên sổ quỹ, giữ nguyên số dư và người phụ trách","link":"/finance/cashbooks","fields":{"id":["uuid",true,"Mã sổ từ cashbooks.cashbookId, không dùng số tài khoản"],"name":["text",true,"Tên chỉ gồm chữ tiếng Việt, khoảng trắng hoặc gạch nối. Không đưa số tài khoản",80]},"key":"cashbooks.edit"},
    "web_cashbooks.delete": {"id":"cashbooks.delete","handler":"cashbook","scope":"organization_scope","title":"Lưu trữ sổ quỹ trống chưa có phiếu hoặc giao dịch","link":"/finance/cashbooks","fields":{"id":["uuid",true,"Mã sổ từ cashbooks.cashbookId, không dùng số tài khoản"]},"key":"cashbooks.delete"}
  }$spec$::jsonb
$fn$;

-- Private subroutine. The authority wrapper owns binding, organization-wide overlay,
-- typed field validation, confirmation against before, request deduplication and audit.
CREATE OR REPLACE FUNCTION app_private.hermes_directory_apply_v1(
 p_org uuid,p_actor uuid,p_buildings uuid[],p_action text,p_params jsonb,p_write boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public,app_private
AS $directory$
DECLARE
  x jsonb:=p_params;
  v_module text:=split_part(p_action,'.',1);
  v_op text:=split_part(p_action,'.',2);
  v_id uuid;
  v_bid uuid;
  v_hidden_owners uuid[]:='{}';
  v_done uuid;
  v_old jsonb;
  v_version text;
  v_links text;
  v_tiers jsonb:='[]';
  v_from numeric; v_to numeric; v_prev numeric:=0;
  v_result jsonb; v_n integer;
  v_title text;
  k text;
BEGIN
  IF p_actor IS NULL OR auth.uid() IS DISTINCT FROM p_actor OR p_org IS NULL OR p_buildings IS NULL THEN RAISE insufficient_privilege; END IF;
  IF p_write IS NULL OR jsonb_typeof(x) IS DISTINCT FROM 'object' OR p_action IS NULL OR p_action NOT IN (
    'warehouses.create','warehouses.edit','warehouses.delete','hotline.create','hotline.edit','hotline.delete','materials.create','materials.edit','materials.delete','task_types.create','task_types.edit','task_types.delete','vehicles.create','vehicles.edit','vehicles.delete','assets.create','assets.edit','assets.delete','services.create','services.edit','services.delete','service_quotas.create','service_quotas.edit','service_quotas.delete') THEN RAISE invalid_parameter_value; END IF;
  IF (v_op='create')=(x ? 'id') OR (v_op='edit' AND x - 'id' - 'buildingId' = '{}') OR
     (v_op='delete' AND x - 'id' - 'buildingId' <> '{}') THEN RAISE invalid_parameter_value; END IF;
  FOR k IN SELECT jsonb_object_keys(x) LOOP
    IF k IN ('reorderLevel','customerContactDeadline','acceptanceDeadline','completionDeadline','bonusAmount','quantity','purchasePrice','unitPrice') THEN
      IF jsonb_typeof(x->k)<>'number' OR x->>k !~ '^[0-9]+$' THEN RAISE invalid_parameter_value; END IF;
    ELSIF k IN ('isActive','businessHoursOnly','isRepair','isContract','countsForSalary') THEN
      IF jsonb_typeof(x->k)<>'boolean' THEN RAISE invalid_parameter_value; END IF;
    ELSIF jsonb_typeof(x->k)<>'string' OR btrim(x->>k)='' THEN RAISE invalid_parameter_value; END IF;
  END LOOP;
  v_id:=(x->>'id')::uuid;
  v_bid:=(x->>'buildingId')::uuid;
  -- These four tables restrict admin SELECT by owner, independently of the
  -- building and organization fences applied by the web step. Lock only visible rows.
  IF v_op<>'create' AND v_module IN ('materials','vehicles','assets','services')
     AND (public.is_admin() OR public.is_super_admin()) THEN
    v_hidden_owners:=public.demo_user_ids();
  END IF;
  -- Require both the bridge scope and the web permission on the same building.
  IF v_module IN ('vehicles','assets','services') THEN
    IF v_bid IS NULL OR NOT coalesce(v_bid=ANY(p_buildings),false) OR public.can_access_building(v_bid) IS NOT TRUE THEN
      RAISE insufficient_privilege;
    END IF;
    PERFORM 1 FROM public.buildings b WHERE b.organization_id=p_org AND b.id=v_bid AND b.deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
    IF x ? 'roomId' THEN
      PERFORM 1 FROM public.rooms r WHERE r.organization_id=p_org AND r.id=(x->>'roomId')::uuid AND r.building_id=v_bid AND r.deleted_at IS NULL FOR SHARE;
      IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
    END IF;
  ELSIF v_bid IS NOT NULL THEN RAISE invalid_parameter_value;
  END IF;
  -- The web uses UPDATE for soft deletes. Require both permissions.
  FOREACH k IN ARRAY ARRAY[v_module||'.view',p_action] ||
    CASE WHEN v_op='delete' AND v_module IN ('materials','vehicles','assets','services','service_quotas') THEN ARRAY[v_module||'.edit'] ELSE '{}'::text[] END LOOP
    IF NOT EXISTS(SELECT FROM app_private.authorized_scope_v3(k,p_org) s WHERE s.org_wide OR
      CASE WHEN v_bid IS NULL THEN cardinality(s.building_ids)>0 OR cardinality(s.cashbook_ids)>0 ELSE v_bid=ANY(s.building_ids) END)
      THEN RAISE insufficient_privilege; END IF;
  END LOOP;
  CASE v_module
    WHEN 'warehouses' THEN
      IF x - ARRAY['id','name','location']::text[] <> '{}' OR
         (v_op='create' AND NOT (x ?& ARRAY['name'])) THEN RAISE invalid_parameter_value; END IF;
      IF v_op<>'create' THEN
        SELECT to_jsonb(t),t.xmin::text INTO v_old,v_version FROM public.asset_warehouses t
          WHERE t.organization_id=p_org AND t.id=v_id AND t.building_id IS NULL
          FOR UPDATE;
        IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
        IF NOT EXISTS(SELECT FROM public.organization_memberships m WHERE m.user_id=(v_old->>'user_id')::uuid AND m.organization_id=p_org AND m.status='ACTIVE') THEN
          RAISE insufficient_privilege;
        END IF;
      END IF;
      v_title:=coalesce(nullif(btrim(x->>'name'),''),v_old->>'name');
      IF p_write THEN
        IF v_op='create' THEN
          INSERT INTO public.asset_warehouses(organization_id,user_id,name,location)
          VALUES(p_org,p_actor,nullif(btrim(x->>'name'),''),nullif(btrim(x->>'location'),'')) RETURNING id INTO v_done;
        ELSIF v_op='edit' THEN
          UPDATE public.asset_warehouses t SET name=CASE WHEN x ? 'name' THEN nullif(btrim(x->>'name'),'') ELSE t.name END,
          location=CASE WHEN x ? 'location' THEN nullif(btrim(x->>'location'),'') ELSE t.location END
          WHERE t.organization_id=p_org AND t.id=v_id RETURNING t.id INTO v_done;
        ELSE
          DELETE FROM public.asset_warehouses t
          WHERE t.organization_id=p_org AND t.id=v_id RETURNING t.id INTO v_done;
        END IF;
      END IF;
    WHEN 'hotline' THEN
      IF x - ARRAY['id','name','phoneNumber','description','isActive']::text[] <> '{}' OR
         (v_op='create' AND NOT (x ?& ARRAY['name','phoneNumber'])) THEN RAISE invalid_parameter_value; END IF;
      IF v_op<>'create' THEN
        SELECT to_jsonb(t),t.xmin::text INTO v_old,v_version FROM public.hotlines t
          WHERE t.organization_id=p_org AND t.id=v_id
          FOR UPDATE;
        IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
        IF NOT EXISTS(SELECT FROM public.organization_memberships m WHERE m.user_id=(v_old->>'user_id')::uuid AND m.organization_id=p_org AND m.status='ACTIVE') THEN
          RAISE insufficient_privilege;
        END IF;
      END IF;
      v_title:=coalesce(nullif(btrim(x->>'name'),''),v_old->>'name');
      IF p_write THEN
        IF v_op='create' THEN
          INSERT INTO public.hotlines(organization_id,user_id,name,phone_number,description,is_active)
          VALUES(p_org,p_actor,nullif(btrim(x->>'name'),''),nullif(btrim(x->>'phoneNumber'),''),nullif(btrim(x->>'description'),''),coalesce((x->>'isActive')::boolean,true)) RETURNING id INTO v_done;
        ELSIF v_op='edit' THEN
          UPDATE public.hotlines t SET name=CASE WHEN x ? 'name' THEN nullif(btrim(x->>'name'),'') ELSE t.name END,
          phone_number=CASE WHEN x ? 'phoneNumber' THEN nullif(btrim(x->>'phoneNumber'),'') ELSE t.phone_number END,
          description=CASE WHEN x ? 'description' THEN nullif(btrim(x->>'description'),'') ELSE t.description END,
          is_active=CASE WHEN x ? 'isActive' THEN (x->>'isActive')::boolean ELSE t.is_active END
          WHERE t.organization_id=p_org AND t.id=v_id RETURNING t.id INTO v_done;
        ELSE
          DELETE FROM public.hotlines t
          WHERE t.organization_id=p_org AND t.id=v_id RETURNING t.id INTO v_done;
        END IF;
      END IF;
    WHEN 'materials' THEN
      IF x - ARRAY['id','name','code','unit','categoryId','description','reorderLevel']::text[] <> '{}' OR
         (v_op='create' AND NOT (x ?& ARRAY['name','unit'])) THEN RAISE invalid_parameter_value; END IF;
      IF v_op<>'create' THEN
        SELECT to_jsonb(t),t.xmin::text INTO v_old,v_version FROM public.materials t
          WHERE t.organization_id=p_org AND t.id=v_id AND t.deleted_at IS NULL
            AND NOT (t.user_id=ANY(v_hidden_owners))
          FOR UPDATE;
        IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
      END IF;
      IF x ? 'categoryId' THEN
        PERFORM 1 FROM public.material_categories t WHERE t.organization_id=p_org AND t.id=(x->>'categoryId')::uuid FOR SHARE;
        IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
      END IF;
      v_title:=coalesce(nullif(btrim(x->>'name'),''),v_old->>'name');
      IF p_write THEN
        IF v_op='create' THEN
          INSERT INTO public.materials(organization_id,user_id,name,code,unit,category_id,description,reorder_level)
          VALUES(p_org,p_actor,nullif(btrim(x->>'name'),''),nullif(btrim(x->>'code'),''),nullif(btrim(x->>'unit'),''),(x->>'categoryId')::uuid,nullif(btrim(x->>'description'),''),coalesce((x->>'reorderLevel')::numeric,0)) RETURNING id INTO v_done;
        ELSIF v_op='edit' THEN
          UPDATE public.materials t SET name=CASE WHEN x ? 'name' THEN nullif(btrim(x->>'name'),'') ELSE t.name END,
          code=CASE WHEN x ? 'code' THEN nullif(btrim(x->>'code'),'') ELSE t.code END,
          unit=CASE WHEN x ? 'unit' THEN nullif(btrim(x->>'unit'),'') ELSE t.unit END,
          category_id=CASE WHEN x ? 'categoryId' THEN (x->>'categoryId')::uuid ELSE t.category_id END,
          description=CASE WHEN x ? 'description' THEN nullif(btrim(x->>'description'),'') ELSE t.description END,
          reorder_level=CASE WHEN x ? 'reorderLevel' THEN (x->>'reorderLevel')::numeric ELSE t.reorder_level END
          WHERE t.organization_id=p_org AND t.id=v_id RETURNING t.id INTO v_done;
        ELSE
          UPDATE public.materials t SET deleted_at=clock_timestamp()
          WHERE t.organization_id=p_org AND t.id=v_id RETURNING t.id INTO v_done;
        END IF;
      END IF;
    WHEN 'task_types' THEN
      IF x - ARRAY['id','name','jobGroupId','defaultDepartmentId','defaultPriority','customerContactDeadline','acceptanceDeadline','completionDeadline','businessHoursOnly','bonusAmount','isRepair','isContract','countsForSalary']::text[] <> '{}' OR
         (v_op='create' AND NOT (x ?& ARRAY['name','jobGroupId','defaultDepartmentId'])) THEN RAISE invalid_parameter_value; END IF;
      IF v_op<>'create' THEN
        SELECT to_jsonb(t),t.xmin::text INTO v_old,v_version FROM public.job_types t
          WHERE t.organization_id=p_org AND t.id=v_id AND t.system_key IS NULL
          FOR UPDATE;
        IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
      END IF;
      IF v_op='delete' THEN
        IF EXISTS (SELECT FROM public.jobs WHERE job_type_id=v_id) OR EXISTS (SELECT FROM public.issues WHERE job_type_id=v_id)
          OR EXISTS (SELECT FROM public.task_flows WHERE job_type_id=v_id) THEN RAISE invalid_parameter_value; END IF;
      ELSE
        PERFORM 1 FROM public.job_groups t WHERE t.organization_id=p_org AND t.id=coalesce(x->>'jobGroupId',v_old->>'job_group_id')::uuid
          AND EXISTS(SELECT FROM app_private.authorized_scope_v3('tasks.view',p_org) s WHERE s.org_wide OR cardinality(s.building_ids)>0) FOR SHARE;
        IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
        PERFORM 1 FROM public.departments t WHERE t.organization_id=p_org AND t.id=coalesce(x->>'defaultDepartmentId',v_old->>'default_department_id')::uuid
          AND t.user_id=p_actor AND t.is_active FOR SHARE;
        IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
      END IF;
      v_title:=coalesce(nullif(btrim(x->>'name'),''),v_old->>'name');
      IF p_write THEN
        IF v_op='create' THEN
          INSERT INTO public.job_types(organization_id,user_id,name,job_group_id,default_department_id,default_priority,customer_contact_deadline,acceptance_deadline,completion_deadline,business_hours_only,bonus_amount,is_repair,is_contract,counts_for_salary)
          VALUES(p_org,p_actor,nullif(btrim(x->>'name'),''),(x->>'jobGroupId')::uuid,(x->>'defaultDepartmentId')::uuid,coalesce((x->>'defaultPriority')::public.issue_priority,'MEDIUM'),coalesce((x->>'customerContactDeadline')::integer,0),coalesce((x->>'acceptanceDeadline')::integer,0),coalesce((x->>'completionDeadline')::integer,0),coalesce((x->>'businessHoursOnly')::boolean,false),coalesce((x->>'bonusAmount')::numeric,0),coalesce((x->>'isRepair')::boolean,false),coalesce((x->>'isContract')::boolean,false),coalesce((x->>'countsForSalary')::boolean,true)) RETURNING id INTO v_done;
        ELSIF v_op='edit' THEN
          UPDATE public.job_types t SET name=CASE WHEN x ? 'name' THEN nullif(btrim(x->>'name'),'') ELSE t.name END,
          job_group_id=CASE WHEN x ? 'jobGroupId' THEN (x->>'jobGroupId')::uuid ELSE t.job_group_id END,
          default_department_id=CASE WHEN x ? 'defaultDepartmentId' THEN (x->>'defaultDepartmentId')::uuid ELSE t.default_department_id END,
          default_priority=CASE WHEN x ? 'defaultPriority' THEN (x->>'defaultPriority')::public.issue_priority ELSE t.default_priority END,
          customer_contact_deadline=CASE WHEN x ? 'customerContactDeadline' THEN (x->>'customerContactDeadline')::integer ELSE t.customer_contact_deadline END,
          acceptance_deadline=CASE WHEN x ? 'acceptanceDeadline' THEN (x->>'acceptanceDeadline')::integer ELSE t.acceptance_deadline END,
          completion_deadline=CASE WHEN x ? 'completionDeadline' THEN (x->>'completionDeadline')::integer ELSE t.completion_deadline END,
          business_hours_only=CASE WHEN x ? 'businessHoursOnly' THEN (x->>'businessHoursOnly')::boolean ELSE t.business_hours_only END,
          bonus_amount=CASE WHEN x ? 'bonusAmount' THEN (x->>'bonusAmount')::numeric ELSE t.bonus_amount END,
          is_repair=CASE WHEN x ? 'isRepair' THEN (x->>'isRepair')::boolean ELSE t.is_repair END,
          is_contract=CASE WHEN x ? 'isContract' THEN (x->>'isContract')::boolean ELSE t.is_contract END,
          counts_for_salary=CASE WHEN x ? 'countsForSalary' THEN (x->>'countsForSalary')::boolean ELSE t.counts_for_salary END
          WHERE t.organization_id=p_org AND t.id=v_id RETURNING t.id INTO v_done;
        ELSE
          DELETE FROM public.job_types t
          WHERE t.organization_id=p_org AND t.id=v_id RETURNING t.id INTO v_done;
        END IF;
      END IF;
    WHEN 'vehicles' THEN
      IF x - ARRAY['id','buildingId','vehicleType','vehicleName','color','licensePlate','ownerName','ticketNumber','roomId']::text[] <> '{}' OR
         (v_op='create' AND NOT (x ?& ARRAY['buildingId','vehicleType','vehicleName','color','licensePlate','ownerName'])) THEN RAISE invalid_parameter_value; END IF;
      IF v_op<>'create' THEN
        SELECT to_jsonb(t),t.xmin::text INTO v_old,v_version FROM public.vehicles t
          WHERE t.organization_id=p_org AND t.id=v_id AND t.deleted_at IS NULL AND t.building_id=v_bid
            AND NOT (t.user_id=ANY(v_hidden_owners))
          FOR UPDATE;
        IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
      END IF;
      v_title:=coalesce(nullif(btrim(x->>'vehicleName'),''),v_old->>'vehicle_name',v_old->>'license_plate');
      IF p_write THEN
        IF v_op='create' THEN
          INSERT INTO public.vehicles(organization_id,user_id,building_id,vehicle_type,vehicle_name,color,license_plate,owner_name,ticket_number,room_id)
          VALUES(p_org,p_actor,(x->>'buildingId')::uuid,(x->>'vehicleType')::public.vehicle_type,nullif(btrim(x->>'vehicleName'),''),nullif(btrim(x->>'color'),''),nullif(btrim(x->>'licensePlate'),''),nullif(btrim(x->>'ownerName'),''),nullif(btrim(x->>'ticketNumber'),''),(x->>'roomId')::uuid) RETURNING id INTO v_done;
        ELSIF v_op='edit' THEN
          UPDATE public.vehicles t SET vehicle_type=CASE WHEN x ? 'vehicleType' THEN (x->>'vehicleType')::public.vehicle_type ELSE t.vehicle_type END,
          vehicle_name=CASE WHEN x ? 'vehicleName' THEN nullif(btrim(x->>'vehicleName'),'') ELSE t.vehicle_name END,
          color=CASE WHEN x ? 'color' THEN nullif(btrim(x->>'color'),'') ELSE t.color END,
          license_plate=CASE WHEN x ? 'licensePlate' THEN nullif(btrim(x->>'licensePlate'),'') ELSE t.license_plate END,
          owner_name=CASE WHEN x ? 'ownerName' THEN nullif(btrim(x->>'ownerName'),'') ELSE t.owner_name END,
          ticket_number=CASE WHEN x ? 'ticketNumber' THEN nullif(btrim(x->>'ticketNumber'),'') ELSE t.ticket_number END,
          room_id=CASE WHEN x ? 'roomId' THEN (x->>'roomId')::uuid ELSE t.room_id END
          WHERE t.organization_id=p_org AND t.id=v_id RETURNING t.id INTO v_done;
        ELSE
          UPDATE public.vehicles t SET deleted_at=clock_timestamp()
          WHERE t.organization_id=p_org AND t.id=v_id RETURNING t.id INTO v_done;
        END IF;
      END IF;
    WHEN 'assets' THEN
      IF x - ARRAY['id','buildingId','name','code','categoryId','supplierId','quantity','condition','purchaseDate','purchasePrice','roomId','description']::text[] <> '{}' OR
         (v_op='create' AND NOT (x ?& ARRAY['buildingId','name','categoryId','quantity','condition','purchasePrice'])) THEN RAISE invalid_parameter_value; END IF;
      IF v_op<>'create' THEN
        SELECT to_jsonb(t),t.xmin::text INTO v_old,v_version FROM public.assets t
          WHERE t.organization_id=p_org AND t.id=v_id AND t.deleted_at IS NULL AND t.building_id=v_bid
            AND NOT (t.user_id=ANY(v_hidden_owners))
          FOR UPDATE;
        IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
      END IF;
      IF x ? 'quantity' AND (x->>'quantity')::integer<1 THEN RAISE invalid_parameter_value; END IF;
      IF x ? 'categoryId' THEN
        PERFORM 1 FROM public.asset_categories t WHERE t.organization_id=p_org AND t.id=(x->>'categoryId')::uuid FOR SHARE;
        IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
      END IF;
      IF x ? 'supplierId' THEN
        PERFORM 1 FROM public.suppliers t WHERE t.organization_id=p_org AND t.id=(x->>'supplierId')::uuid AND t.deleted_at IS NULL
          AND EXISTS(SELECT FROM public.organization_memberships m WHERE m.organization_id=p_org AND m.user_id=t.user_id AND m.status='ACTIVE')
          AND EXISTS(SELECT FROM app_private.authorized_scope_v3('suppliers.view',p_org) s WHERE s.org_wide OR cardinality(s.building_ids)>0) FOR SHARE;
        IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
      END IF;
      v_title:=coalesce(nullif(btrim(x->>'name'),''),v_old->>'name');
      IF p_write THEN
        IF v_op='create' THEN
          INSERT INTO public.assets(organization_id,user_id,building_id,name,code,category_id,supplier_id,quantity,condition,purchase_date,purchase_price,room_id,description)
          VALUES(p_org,p_actor,(x->>'buildingId')::uuid,nullif(btrim(x->>'name'),''),nullif(btrim(x->>'code'),''),(x->>'categoryId')::uuid,(x->>'supplierId')::uuid,(x->>'quantity')::integer,(x->>'condition')::public.asset_condition,(x->>'purchaseDate')::date,(x->>'purchasePrice')::numeric,(x->>'roomId')::uuid,nullif(btrim(x->>'description'),'')) RETURNING id INTO v_done;
        ELSIF v_op='edit' THEN
          UPDATE public.assets t SET name=CASE WHEN x ? 'name' THEN nullif(btrim(x->>'name'),'') ELSE t.name END,
          code=CASE WHEN x ? 'code' THEN nullif(btrim(x->>'code'),'') ELSE t.code END,
          category_id=CASE WHEN x ? 'categoryId' THEN (x->>'categoryId')::uuid ELSE t.category_id END,
          supplier_id=CASE WHEN x ? 'supplierId' THEN (x->>'supplierId')::uuid ELSE t.supplier_id END,
          quantity=CASE WHEN x ? 'quantity' THEN (x->>'quantity')::integer ELSE t.quantity END,
          condition=CASE WHEN x ? 'condition' THEN (x->>'condition')::public.asset_condition ELSE t.condition END,
          purchase_date=CASE WHEN x ? 'purchaseDate' THEN (x->>'purchaseDate')::date ELSE t.purchase_date END,
          purchase_price=CASE WHEN x ? 'purchasePrice' THEN (x->>'purchasePrice')::numeric ELSE t.purchase_price END,
          room_id=CASE WHEN x ? 'roomId' THEN (x->>'roomId')::uuid ELSE t.room_id END,
          description=CASE WHEN x ? 'description' THEN nullif(btrim(x->>'description'),'') ELSE t.description END
          WHERE t.organization_id=p_org AND t.id=v_id RETURNING t.id INTO v_done;
        ELSE
          UPDATE public.assets t SET deleted_at=clock_timestamp()
          WHERE t.organization_id=p_org AND t.id=v_id RETURNING t.id INTO v_done;
        END IF;
      END IF;
    WHEN 'services' THEN
      IF x - ARRAY['id','buildingId','name','feeType','pricingType','unitPrice','unit','quotaId','description']::text[] <> '{}' OR
         (v_op='create' AND NOT (x ?& ARRAY['buildingId','name','feeType','pricingType','unitPrice'])) THEN RAISE invalid_parameter_value; END IF;
      IF v_op<>'create' THEN
        SELECT to_jsonb(t),t.xmin::text INTO v_old,v_version FROM public.services t
          WHERE t.organization_id=p_org AND t.id=v_id AND t.deleted_at IS NULL
            AND NOT (t.user_id=ANY(v_hidden_owners))
          FOR UPDATE;
        IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
      END IF;
      IF v_op<>'create' THEN
        -- Không sửa cấu hình chung của tòa khác hay tự gỡ liên kết hiện hành.
        PERFORM 1 FROM public.building_services WHERE service_id=v_id ORDER BY id FOR UPDATE;
        SELECT t.xmin::text INTO v_links FROM public.building_services t
          WHERE t.service_id=v_id AND t.organization_id=p_org AND t.building_id=v_bid AND t.is_active;
        IF NOT FOUND OR (SELECT count(*) FROM public.building_services WHERE service_id=v_id)<>1 THEN RAISE insufficient_privilege; END IF;
        v_version:=v_version||':'||v_links;
      END IF;
      IF x ? 'quotaId' THEN
        PERFORM 1 FROM public.service_quotas t WHERE t.organization_id=p_org AND t.id=(x->>'quotaId')::uuid AND t.deleted_at IS NULL
          AND EXISTS(SELECT FROM app_private.authorized_scope_v3('service_quotas.view',p_org) s WHERE s.org_wide OR cardinality(s.building_ids)>0) FOR SHARE;
        IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
      END IF;
      v_title:=coalesce(nullif(btrim(x->>'name'),''),v_old->>'name');
      IF p_write THEN
        IF v_op='create' THEN
          INSERT INTO public.services(organization_id,user_id,name,fee_type,pricing_type,unit_price,unit,quota_id,description,type)
          VALUES(p_org,p_actor,nullif(btrim(x->>'name'),''),(x->>'feeType')::public.fee_type,(x->>'pricingType')::public.pricing_type,(x->>'unitPrice')::numeric,nullif(btrim(x->>'unit'),''),(x->>'quotaId')::uuid,nullif(btrim(x->>'description'),''),'FIXED') RETURNING id INTO v_done;
          INSERT INTO public.building_services(organization_id,building_id,service_id,is_active)
          VALUES(p_org,v_bid,v_done,true);
          IF NOT FOUND THEN RAISE serialization_failure; END IF;
        ELSIF v_op='edit' THEN
          UPDATE public.services t SET name=CASE WHEN x ? 'name' THEN nullif(btrim(x->>'name'),'') ELSE t.name END,
          fee_type=CASE WHEN x ? 'feeType' THEN (x->>'feeType')::public.fee_type ELSE t.fee_type END,
          pricing_type=CASE WHEN x ? 'pricingType' THEN (x->>'pricingType')::public.pricing_type ELSE t.pricing_type END,
          unit_price=CASE WHEN x ? 'unitPrice' THEN (x->>'unitPrice')::numeric ELSE t.unit_price END,
          unit=CASE WHEN x ? 'unit' THEN nullif(btrim(x->>'unit'),'') ELSE t.unit END,
          quota_id=CASE WHEN x ? 'quotaId' THEN (x->>'quotaId')::uuid ELSE t.quota_id END,
          description=CASE WHEN x ? 'description' THEN nullif(btrim(x->>'description'),'') ELSE t.description END
          WHERE t.organization_id=p_org AND t.id=v_id RETURNING t.id INTO v_done;
        ELSE
          UPDATE public.services t SET deleted_at=clock_timestamp()
          WHERE t.organization_id=p_org AND t.id=v_id RETURNING t.id INTO v_done;
        END IF;
      END IF;
    WHEN 'service_quotas' THEN
      IF x - ARRAY['id','name','description','tiers']::text[] <> '{}' OR
         (v_op='create' AND NOT (x ?& ARRAY['name','tiers'])) THEN RAISE invalid_parameter_value; END IF;
      IF v_op<>'create' THEN
        SELECT to_jsonb(t),t.xmin::text INTO v_old,v_version FROM public.service_quotas t
          WHERE t.organization_id=p_org AND t.id=v_id AND t.deleted_at IS NULL
          FOR UPDATE;
        IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
      END IF;
      IF v_op<>'create' THEN
        -- Khóa định mức trước, rồi khóa các bậc theo thứ tự ổn định. CAS xét cả thay đổi riêng ở bảng con.
        PERFORM 1 FROM public.service_quota_tiers WHERE quota_id=v_id ORDER BY id FOR UPDATE;
        IF EXISTS(SELECT FROM public.service_quota_tiers WHERE quota_id=v_id AND organization_id IS DISTINCT FROM p_org) THEN RAISE insufficient_privilege; END IF;
        SELECT string_agg(t.id::text||':'||t.xmin::text,',' ORDER BY t.id) INTO v_links FROM public.service_quota_tiers t WHERE t.quota_id=v_id;
        v_version:=v_version||':'||coalesce(v_links,'');
      END IF;
      IF x ? 'tiers' THEN
        IF v_op='edit' THEN
          FOREACH k IN ARRAY ARRAY['service_quotas.create','service_quotas.delete'] LOOP
            IF NOT EXISTS(SELECT FROM app_private.authorized_scope_v3(k,p_org) s WHERE s.org_wide OR cardinality(s.building_ids)>0) THEN
              RAISE insufficient_privilege;
            END IF;
          END LOOP;
        END IF;
        FOREACH k IN ARRAY string_to_array(x->>'tiers',',') LOOP
          IF k !~ '^[0-9]{1,10}:(?:[0-9]{1,10}|[*]):[0-9]{1,13}$' OR jsonb_array_length(v_tiers)>=200 THEN RAISE invalid_parameter_value; END IF;
          v_from:=split_part(k,':',1)::numeric;
          v_to:=nullif(split_part(k,':',2),'*')::numeric;
          IF v_from IS DISTINCT FROM v_prev OR v_to<=v_from THEN RAISE invalid_parameter_value; END IF;
          v_prev:=v_to;
          v_tiers:=v_tiers||jsonb_build_array(jsonb_build_object('tier_number',jsonb_array_length(v_tiers)+1,
            'from_value',v_from,'to_value',v_to,'unit_price',split_part(k,':',3)::numeric));
        END LOOP;
      END IF;
      v_title:=coalesce(nullif(btrim(x->>'name'),''),v_old->>'name');
      IF p_write THEN
        IF v_op='create' THEN
          INSERT INTO public.service_quotas(organization_id,user_id,name,description)
          VALUES(p_org,p_actor,nullif(btrim(x->>'name'),''),nullif(btrim(x->>'description'),'')) RETURNING id INTO v_done;
          INSERT INTO public.service_quota_tiers(organization_id,quota_id,tier_number,from_value,to_value,unit_price)
          SELECT p_org,v_done,t.tier_number,t.from_value,t.to_value,t.unit_price FROM jsonb_to_recordset(v_tiers)
            AS t(tier_number integer,from_value numeric,to_value numeric,unit_price numeric);
          GET DIAGNOSTICS v_n=ROW_COUNT;
          IF v_n<>jsonb_array_length(v_tiers) THEN RAISE serialization_failure; END IF;
        ELSIF v_op='edit' AND x ? 'tiers' THEN
          v_result:=public.replace_service_quota_v1(v_id,v_title,coalesce(x->>'description',v_old->>'description'),v_tiers);
          v_done:=(v_result#>>'{quota,id}')::uuid;
          IF (v_result#>>'{quota,organization_id}')::uuid IS DISTINCT FROM p_org OR
             (SELECT jsonb_agg(jsonb_build_object('tier_number',t.tier_number,'from_value',t.from_value,'to_value',t.to_value,
                 'unit_price',t.unit_price) ORDER BY t.tier_number)
                FROM public.service_quota_tiers t WHERE t.quota_id=v_id AND t.organization_id=p_org) IS DISTINCT FROM v_tiers THEN
            RAISE serialization_failure;
          END IF;
        ELSIF v_op='edit' THEN
          UPDATE public.service_quotas t SET name=CASE WHEN x ? 'name' THEN nullif(btrim(x->>'name'),'') ELSE t.name END,
          description=CASE WHEN x ? 'description' THEN nullif(btrim(x->>'description'),'') ELSE t.description END
          WHERE t.organization_id=p_org AND t.id=v_id RETURNING t.id INTO v_done;
        ELSE
          UPDATE public.service_quotas t SET deleted_at=clock_timestamp()
          WHERE t.organization_id=p_org AND t.id=v_id RETURNING t.id INTO v_done;
        END IF;
      END IF;
    ELSE RAISE invalid_parameter_value;
  END CASE;
  IF v_title IS NULL THEN RAISE invalid_parameter_value; END IF;
  IF NOT p_write THEN
    RETURN jsonb_build_object('before',CASE WHEN v_old IS NOT NULL THEN jsonb_build_object('id',v_id,'version',encode(sha256(convert_to(v_version,'UTF8')),'hex'),'updatedAt',v_old->'updated_at') END,'title',v_title);
  END IF;
  IF v_done IS NULL OR (v_op<>'create' AND v_done IS DISTINCT FROM v_id) THEN RAISE serialization_failure; END IF;
  RETURN jsonb_build_object('id',v_done,'title',v_title);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR invalid_datetime_format OR datetime_field_overflow
    OR check_violation OR unique_violation OR foreign_key_violation THEN
  RAISE invalid_parameter_value;
END
$directory$;

-- Each operation is called twice by the authenticated preview/confirmation wrapper.
-- Do not return a record body, personal notes, phone numbers or receipt data.
CREATE OR REPLACE FUNCTION app_private.hermes_operations_apply_v1(
  p_org uuid, p_actor uuid, p_buildings uuid[], p_action text, p_params jsonb, p_write boolean
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = pg_catalog, public, app_private
AS $operations$
DECLARE
  v_admin boolean := public.is_super_admin() OR public.is_admin();
  v_hidden_users uuid[] := CASE WHEN v_admin THEN public.demo_user_ids() ELSE '{}'::uuid[] END;
  v_hidden_sites uuid[] := CASE WHEN v_admin THEN public.demo_building_ids() ELSE '{}'::uuid[] END;
  v_id uuid;
  v_building uuid;
  v_room uuid;
  v_label text;
  v_title text;
  v_before jsonb;
  v_result jsonb;
  v_note text;
  v_extra text;
  v_allowed boolean;
  v_changes jsonb := '{}'::jsonb;
  v_job record;
  v_res record;
  v_person record;
  v_meter record;
BEGIN
  IF p_org IS NULL OR p_actor IS NULL OR auth.uid() IS DISTINCT FROM p_actor
     OR app_private.org_active_member_v1(p_org,p_actor) IS DISTINCT FROM true
     OR (public.is_super_admin() AND coalesce(p_org=ANY(public.sandbox_org_ids()),false))
     OR NOT coalesce(p_org=ANY(public.my_org_ids()),false) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE='42501';
  END IF;
  IF p_write IS NULL OR p_action IS NULL OR p_action NOT IN (
      'tasks.complete','customers.edit','customers.delete','leads.edit','leads.delete',
      'meters.edit','meters.delete','deposits.edit','deposits.delete')
     OR jsonb_typeof(p_params) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_params->'id') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'invalid_operation' USING ERRCODE='22023';
  END IF;
  v_id := (p_params->>'id')::uuid;

  -- Resolve the building from the actual target, never from a model-supplied scope.
  IF p_action='tasks.complete' THEN
    SELECT j.building_id,j.room_id INTO v_building,v_room FROM public.jobs j
      WHERE j.id=v_id AND NOT coalesce(j.user_id=ANY(v_hidden_users),false) AND j.organization_id=p_org AND j.assignee_id=p_actor;
  ELSIF p_action IN ('leads.edit','leads.delete') THEN
    SELECT l.building_id,l.room_id INTO v_building,v_room FROM public.leads l
      WHERE l.id=v_id AND NOT coalesce(l.user_id=ANY(v_hidden_users),false) AND l.organization_id=p_org AND l.deleted_at IS NULL;
  ELSIF p_action IN ('meters.edit','meters.delete') THEN
    SELECT m.building_id,m.room_id INTO v_building,v_room FROM public.meters m
      WHERE m.id=v_id AND NOT coalesce(m.user_id=ANY(v_hidden_users),false) AND m.organization_id=p_org AND m.deleted_at IS NULL;
  ELSIF p_action IN ('deposits.edit','deposits.delete') THEN
    SELECT h.building_id,h.room_id INTO v_building,v_room FROM public.room_reservations h
      WHERE h.id=v_id AND h.organization_id=p_org;
  END IF;
  IF p_action NOT IN ('customers.edit','customers.delete') THEN
    IF v_building IS NULL OR coalesce(v_building=ANY(v_hidden_sites),false)
       OR NOT coalesce(v_building=ANY(p_buildings),false)
      OR public.can_access_building(v_building) IS DISTINCT FROM true
      OR NOT EXISTS(SELECT 1 FROM public.buildings b WHERE b.id=v_building AND NOT coalesce(b.user_id=ANY(v_hidden_users),false) AND b.organization_id=p_org
        AND b.deleted_at IS NULL) THEN
      RAISE EXCEPTION 'outside_scope' USING ERRCODE='42501';
    END IF;
    IF v_room IS NOT NULL THEN
      -- Guard already holds the organization lock. Never wait on a room held by the web RPC.
      SELECT r.name INTO v_label FROM public.rooms r
        WHERE r.id=v_room AND r.building_id=v_building AND r.organization_id=p_org AND r.deleted_at IS NULL
        FOR NO KEY UPDATE NOWAIT;
      IF NOT FOUND THEN RAISE EXCEPTION 'outside_scope' USING ERRCODE='42501'; END IF;
    END IF;
  END IF;
  PERFORM app_private.lock_org_for_decision_v1(p_org);
  SELECT a.allowed INTO v_allowed FROM app_private.authorize_tenant_action_v3(p_actor,p_org,p_action,v_building,NULL) a;
  IF v_allowed IS DISTINCT FROM true THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  -- Direct soft-deletes in useLeads/useMeters are UPDATEs. Require the edit
  -- permission too, and require view before returning a label to the caller.
  FOREACH v_extra IN ARRAY ARRAY[split_part(p_action,'.',1)||'.view',
    CASE WHEN p_action IN ('leads.delete','meters.delete') THEN split_part(p_action,'.',1)||'.edit' END]
  LOOP
    IF v_extra IS NOT NULL AND NOT coalesce((SELECT a.allowed FROM
      app_private.authorize_tenant_action_v3(p_actor,p_org,v_extra,v_building,NULL) a),false) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE='42501';
    END IF;
  END LOOP;

  IF p_action='tasks.complete' THEN
    SELECT j.status,j.code,j.updated_at,j.job_type_id,t.photo_required,t.steps,t.updated_at AS type_version
      INTO v_job FROM public.jobs j JOIN public.job_types t ON t.id=j.job_type_id AND t.organization_id=j.organization_id
      WHERE j.id=v_id AND NOT coalesce(j.user_id=ANY(v_hidden_users),false) AND j.organization_id=p_org AND j.assignee_id=p_actor AND j.building_id=v_building
        AND j.room_id IS NOT DISTINCT FROM v_room FOR UPDATE OF j FOR SHARE OF t;
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
    IF v_job.status IS DISTINCT FROM 'IN_PROGRESS' OR v_job.updated_at IS NULL THEN
      RAISE EXCEPTION 'job_changed' USING ERRCODE='40001';
    END IF;
    IF app_private.job_is_inspection_v1(v_id,p_org,v_job.job_type_id) IS DISTINCT FROM false
       OR (CASE WHEN jsonb_typeof(v_job.steps)='array' AND v_job.steps<>'[]'::jsonb
         THEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_job.steps) s
                      WHERE coalesce((s->>'photos_min')::numeric,0)>0)
         ELSE v_job.photo_required IS DISTINCT FROM false END) THEN
      RAISE EXCEPTION 'complete_on_web_with_evidence' USING ERRCODE='22023';
    END IF;
    v_title := 'Hoàn thành việc '||coalesce(v_job.code,v_id::text)||' (không gửi ảnh/GPS)';
    v_before := jsonb_build_object('version',v_job.updated_at,'jobTypeVersion',v_job.type_version,'status',v_job.status);
    IF p_write THEN
      v_result := public.complete_job_v1(p_job=>v_id,p_photos=>'[]'::jsonb,
        p_note=>p_params->>'note',p_expected_updated_at=>v_job.updated_at);
      IF v_result->>'job_id' IS DISTINCT FROM v_id::text OR v_result->>'status' IS DISTINCT FROM 'COMPLETED' THEN
        RAISE EXCEPTION 'job_changed' USING ERRCODE='40001';
      END IF;
    END IF;

  ELSIF p_action IN ('deposits.edit','deposits.delete') THEN
    PERFORM app_private.authorize_room_reservation_writer_v1(p_org,v_building,p_action);
    SELECT h.revision,h.status,h.hold_until,h.intended_move_in_on,h.topup_due_on
      INTO v_res FROM public.room_reservations h
      WHERE h.id=v_id AND h.organization_id=p_org AND h.building_id=v_building AND h.room_id=v_room FOR UPDATE;
    IF NOT FOUND OR v_res.status IS DISTINCT FROM 'HOLD' OR NOT EXISTS (
      SELECT 1 FROM public.room_next_claims c WHERE c.reservation_id=v_id AND c.room_id=v_room
        AND c.organization_id=p_org AND c.status='LIVE') THEN
      RAISE EXCEPTION 'reservation_changed' USING ERRCODE='40001';
    END IF;
    v_before := jsonb_build_object('version',v_res.revision,'holdUntil',v_res.hold_until,
      'intendedMoveInOn',v_res.intended_move_in_on,'topupDueOn',v_res.topup_due_on);
    IF p_action='deposits.delete' THEN
      IF EXISTS (SELECT 1 FROM app_private.reservation_receipt_projection_v1(v_id) p
        WHERE p.released IS DISTINCT FROM true) THEN
        RAISE EXCEPTION 'active_deposit_receipt' USING ERRCODE='22023';
      END IF;
      v_title := 'Hủy giữ chỗ phòng '||v_label;
    ELSE
      IF p_params->>'holdUntil' IS NULL OR coalesce((p_params->>'topupDueOn')::date,v_res.topup_due_on)>(p_params->>'holdUntil')::date THEN
        RAISE EXCEPTION 'invalid_hold_terms' USING ERRCODE='22023';
      END IF;
      v_changes := jsonb_strip_nulls(jsonb_build_object('hold_until',(p_params->>'holdUntil')::date,
        'intended_move_in_on',(p_params->>'intendedMoveInOn')::date,'topup_due_on',(p_params->>'topupDueOn')::date));
      v_title := 'Đổi lịch giữ chỗ phòng '||v_label;
    END IF;
    IF p_write THEN
      v_result := public.update_room_reservation_v1(p_org,v_id,v_res.revision,
        'hermes-operations-'||gen_random_uuid()::text,
        CASE WHEN p_action='deposits.delete' THEN 'CANCEL' ELSE 'UPDATE' END,v_changes,NULL);
      IF v_result->>'id' IS DISTINCT FROM v_id::text OR v_result->>'organization_id' IS DISTINCT FROM p_org::text
        OR (v_result->>'revision')::bigint IS DISTINCT FROM v_res.revision+1
        OR v_result->>'status' IS DISTINCT FROM (CASE WHEN p_action='deposits.delete' THEN 'CANCELLED' ELSE 'HOLD' END)
        OR NOT (v_result @> v_changes) THEN
        RAISE EXCEPTION 'reservation_changed' USING ERRCODE='40001';
      END IF;
    END IF;
  ELSE
    IF p_action IN ('leads.edit','customers.edit','meters.edit') THEN
      v_note := nullif(btrim(CASE WHEN p_action='meters.edit' THEN p_params->>'locationNote' ELSE p_params->>'notes' END),'');
      IF v_note IS NULL OR length(v_note)>(CASE WHEN p_action='meters.edit' THEN 200 ELSE 1000 END) THEN
        RAISE EXCEPTION 'invalid_notes' USING ERRCODE='22023';
      END IF;
    END IF;
    IF p_action IN ('customers.edit','customers.delete') THEN
      -- current_visible_owner_ids spans memberships. Lock an active owner in
      -- this exact organization before preview and through the write RPC.
      SELECT c.full_name,c.updated_at,c.user_id INTO v_person FROM public.customers c
        JOIN public.organization_memberships m ON m.organization_id=c.organization_id
          AND m.user_id=c.user_id AND m.status='ACTIVE'
        WHERE c.id=v_id AND c.organization_id=p_org AND c.deleted_at IS NULL
          AND NOT coalesce(c.user_id=ANY(v_hidden_users),false) AND c.user_id=ANY(public.current_visible_owner_ids()) FOR UPDATE OF c FOR SHARE OF m;
      IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
      v_before := jsonb_build_object('version',v_person.updated_at,'ownerId',v_person.user_id);
      v_title := 'Cư dân '||v_person.full_name;
      IF p_action='customers.delete' THEN
        IF EXISTS (SELECT 1 FROM public.contract_customers cc JOIN public.contracts c ON c.id=cc.contract_id
          WHERE cc.customer_id=v_id AND c.status='ACTIVE' AND c.deleted_at IS NULL) THEN
          RAISE EXCEPTION 'active_contract' USING ERRCODE='22023';
        END IF;
        IF p_write THEN
          PERFORM public.soft_delete_customer(v_id);
          IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.id=v_id AND c.organization_id=p_org
              AND c.user_id=v_person.user_id AND c.user_id=ANY(public.current_visible_owner_ids())
              AND c.deleted_at IS NOT NULL) THEN
            RAISE EXCEPTION 'customer_changed' USING ERRCODE='40001';
          END IF;
        END IF;
      ELSIF p_write THEN
        UPDATE public.customers c SET notes=v_note WHERE c.id=v_id AND c.organization_id=p_org AND c.deleted_at IS NULL
          AND c.user_id=v_person.user_id AND c.user_id=ANY(public.current_visible_owner_ids())
          AND EXISTS (SELECT 1 FROM public.organization_memberships m
            WHERE m.organization_id=p_org AND m.user_id=c.user_id AND m.status='ACTIVE');
        IF NOT FOUND THEN RAISE EXCEPTION 'customer_changed' USING ERRCODE='40001'; END IF;
      END IF;
    ELSIF p_action IN ('leads.edit','leads.delete') THEN
      SELECT l.customer_name,l.updated_at,l.status,l.contract_id,l.deposit_id INTO v_person FROM public.leads l
        WHERE l.id=v_id AND NOT coalesce(l.user_id=ANY(v_hidden_users),false) AND l.organization_id=p_org AND l.building_id=v_building
          AND l.room_id IS NOT DISTINCT FROM v_room AND l.deleted_at IS NULL FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
      v_before := jsonb_build_object('version',v_person.updated_at,'status',v_person.status);
      v_title := 'Khách hẹn '||v_person.customer_name;
      IF p_action='leads.delete' AND (v_person.status='CONVERTED' OR v_person.contract_id IS NOT NULL OR v_person.deposit_id IS NOT NULL) THEN
        RAISE EXCEPTION 'lead_converted' USING ERRCODE='22023';
      END IF;
      IF p_write THEN
        IF p_action='leads.delete' THEN
          UPDATE public.leads SET deleted_at=now() WHERE id=v_id AND organization_id=p_org AND building_id=v_building AND deleted_at IS NULL;
        ELSE
          UPDATE public.leads SET notes=v_note WHERE id=v_id AND organization_id=p_org AND building_id=v_building AND deleted_at IS NULL;
        END IF;
        IF NOT FOUND THEN RAISE EXCEPTION 'lead_changed' USING ERRCODE='40001'; END IF;
      END IF;
    ELSE
      SELECT m.code,m.updated_at INTO v_meter FROM public.meters m
        WHERE m.id=v_id AND NOT coalesce(m.user_id=ANY(v_hidden_users),false) AND m.organization_id=p_org AND m.building_id=v_building
          AND m.room_id IS NOT DISTINCT FROM v_room AND m.deleted_at IS NULL FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
      v_before := jsonb_build_object('version',v_meter.updated_at);
      v_title := 'Công tơ '||v_meter.code;
      IF p_action='meters.delete' AND EXISTS(SELECT 1 FROM public.meter_readings m
        WHERE m.meter_id=v_id AND m.deleted_at IS NULL) THEN
        RAISE EXCEPTION 'meter_has_readings' USING ERRCODE='22023';
      END IF;
      IF p_write THEN
        IF p_action='meters.delete' THEN
          UPDATE public.meters SET deleted_at=now() WHERE id=v_id AND organization_id=p_org AND building_id=v_building AND deleted_at IS NULL;
        ELSE
          UPDATE public.meters SET location_note=v_note WHERE id=v_id AND organization_id=p_org AND building_id=v_building AND deleted_at IS NULL;
        END IF;
        IF NOT FOUND THEN RAISE EXCEPTION 'meter_changed' USING ERRCODE='40001'; END IF;
      END IF;
    END IF;
  END IF;

  IF v_before->>'version' IS NULL OR v_title IS NULL THEN
    RAISE EXCEPTION 'stale_record' USING ERRCODE='40001';
  END IF;
  v_title := left(regexp_replace(v_title,'[[:cntrl:]]+',' ','g'),120);
  IF NOT p_write THEN
    RETURN jsonb_build_object('before',v_before||jsonb_build_object('id',v_id,'buildingId',v_building,'roomId',v_room),'title',v_title);
  END IF;
  RETURN jsonb_build_object('id',v_id,'title',v_title);
EXCEPTION
  WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE='22023';
END
$operations$;

-- Private helper, called only by the CRM-bound preview/confirmation wrapper.
-- Organization-wide CRM grants and the connection's organization overlay are
-- both required for areas. Do not infer either one from access to a single site.
CREATE OR REPLACE FUNCTION app_private.hermes_property_apply_v1(
  p_org uuid, p_actor uuid, p_buildings uuid[], p_action text, p_params jsonb, p_write boolean
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = pg_catalog, public, app_private
AS $property$
DECLARE
  v_admin boolean := public.is_super_admin() OR public.is_admin();
  v_hidden_users uuid[] := CASE WHEN v_admin THEN public.demo_user_ids() ELSE '{}'::uuid[] END;
  v_hidden_sites uuid[] := CASE WHEN v_admin THEN public.demo_building_ids() ELSE '{}'::uuid[] END;
  v_id uuid;
  v_building uuid;
  v_room uuid;
  v_name text;
  v_title text;
  v_before jsonb;
  v_floor integer;
  v_rent bigint;
  v_deposit bigint;
  v_meter_type text;
  v_reading bigint;
  v_service uuid;
  v_choices uuid[];
  v_members uuid[];
  v_record record;
  v_voucher uuid;
  v_check text;
  v_checks text[];
  v_n integer;
  v_is_area boolean := p_action IN ('areas.create','areas.edit','areas.delete');
  v_is_notice boolean := p_action IN ('notifications.edit','notifications.delete');
BEGIN
  IF p_org IS NULL OR p_actor IS NULL OR auth.uid() IS DISTINCT FROM p_actor
     OR app_private.org_active_member_v1(p_org,p_actor) IS DISTINCT FROM true
     OR (public.is_super_admin() AND coalesce(p_org=ANY(public.sandbox_org_ids()),false))
     OR NOT coalesce(p_org=ANY(public.my_org_ids()),false) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE='42501';
  END IF;
  IF p_action IS NULL OR p_write IS NULL OR jsonb_typeof(p_params) IS DISTINCT FROM 'object'
     OR NOT (v_is_area OR v_is_notice OR p_action IN ('rooms.create','meters.create','leads.convert')) THEN
    RAISE EXCEPTION 'invalid_operation' USING ERRCODE='22023';
  END IF;
  IF p_action NOT IN ('areas.create','rooms.create','meters.create') THEN
    v_id := (p_params->>'id')::uuid;
    IF v_id IS NULL THEN RAISE EXCEPTION 'missing_id' USING ERRCODE='22023'; END IF;
  END IF;
  IF p_action IN ('areas.create','areas.edit','rooms.create','meters.create') THEN
    v_name := nullif(btrim(p_params->>(CASE WHEN p_action='meters.create' THEN 'code' ELSE 'name' END)),'');
    IF v_name IS NULL OR length(v_name)>(CASE WHEN v_is_area THEN 100 ELSE 80 END)
       OR v_name ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'invalid_name' USING ERRCODE='22023'; END IF;
  END IF;
  v_checks := ARRAY[p_action,split_part(p_action,'.',1)||'.view'];
  IF p_action='areas.delete' THEN
    v_checks := v_checks||ARRAY['areas.edit'];
  ELSIF p_action='leads.convert' THEN
    -- The web's resume path requires a matching, already recorded receipt.
    v_voucher := (p_params->>'voucherId')::uuid;
    SELECT l.building_id,l.room_id INTO v_building,v_room FROM public.leads l
      WHERE l.id=v_id AND NOT coalesce(l.user_id=ANY(v_hidden_users),false) AND l.organization_id=p_org AND l.deleted_at IS NULL;
    v_checks := v_checks||ARRAY['leads.edit','income_expenses.view','deposits.view'];
  ELSIF p_action='rooms.create' THEN
    v_building := (p_params->>'buildingId')::uuid;
    v_checks := v_checks||ARRAY['buildings.view'];
  ELSIF p_action='meters.create' THEN
    v_building := (p_params->>'buildingId')::uuid;
    v_room := (p_params->>'roomId')::uuid;
    IF v_room IS NULL THEN RAISE EXCEPTION 'room_required' USING ERRCODE='22023'; END IF;
    v_checks := v_checks||ARRAY['rooms.view','services.view'];
  END IF;

  IF NOT v_is_area AND NOT v_is_notice THEN
    IF v_building IS NULL OR coalesce(v_building=ANY(v_hidden_sites),false)
       OR NOT coalesce(v_building=ANY(p_buildings),false)
       OR public.can_access_building(v_building) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'outside_scope' USING ERRCODE='42501';
    END IF;
    PERFORM 1 FROM public.buildings b WHERE b.id=v_building AND NOT coalesce(b.user_id=ANY(v_hidden_users),false) AND b.organization_id=p_org
      AND b.deleted_at IS NULL AND b.is_virtual IS FALSE FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'outside_scope' USING ERRCODE='42501'; END IF;
    IF v_room IS NOT NULL THEN
      PERFORM 1 FROM public.rooms r WHERE r.id=v_room AND r.organization_id=p_org AND r.building_id=v_building
        AND r.deleted_at IS NULL FOR NO KEY UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'outside_scope' USING ERRCODE='42501'; END IF;
    END IF;
  END IF;
  PERFORM app_private.lock_org_for_decision_v1(p_org);
  FOREACH v_check IN ARRAY v_checks LOOP
    IF NOT coalesce((SELECT a.allowed FROM app_private.authorize_tenant_action_v3(
        p_actor,p_org,v_check,v_building,NULL) a),false) OR
        (v_is_area AND NOT EXISTS (SELECT 1 FROM app_private.authorized_scope_v3(v_check,p_org) s WHERE s.org_wide)) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE='42501';
    END IF;
  END LOOP;

  IF v_is_area THEN
    -- areas_insert_rbac requires the legacy create grant. Soft deletion and
    -- unlinking area_buildings both use the legacy edit grant. These checks
    -- supplement the org-wide v3 grants above, including areas.delete.
    IF public.is_super_admin() IS DISTINCT FROM true THEN
      PERFORM r.id FROM public.roles r JOIN public.staff_assignments sa ON sa.role_id=r.id
        WHERE sa.organization_id=p_org AND sa.staff_id=p_actor
          AND sa.building_id IS NULL AND sa.area_id IS NULL
          AND (r.organization_id=p_org OR (r.organization_id IS NULL AND r.is_system))
        ORDER BY r.id FOR SHARE OF r,sa;
      PERFORM 1 FROM public.staff_assignments sa
        LEFT JOIN public.roles r ON r.id=sa.role_id
          AND (r.organization_id=p_org OR (r.organization_id IS NULL AND r.is_system))
        WHERE sa.organization_id=p_org AND sa.staff_id=p_actor
          AND sa.building_id IS NULL AND sa.area_id IS NULL
          AND (coalesce(sa.permissions,r.permissions) @> '{"__superadmin":true}'::jsonb
            OR r.name='Admin'
            OR (coalesce(sa.permissions,r.permissions)->'areas'->
              (CASE WHEN p_action='areas.create' THEN 'create' ELSE 'edit' END))='true'::jsonb)
        FOR SHARE OF sa;
      IF NOT FOUND THEN RAISE EXCEPTION 'area_write_forbidden' USING ERRCODE='42501'; END IF;
    END IF;
    IF p_action<>'areas.create' THEN
      SELECT a.name,a.updated_at INTO v_record FROM public.areas a
        WHERE a.id=v_id AND NOT coalesce(a.user_id=ANY(v_hidden_users),false) AND a.organization_id=p_org AND a.deleted_at IS NULL FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
      -- Lock every current member and verify the full set before exposing even
      -- the count. A partial area must never be unassigned by the worker.
      PERFORM 1 FROM public.area_buildings ab WHERE ab.area_id=v_id ORDER BY ab.building_id FOR UPDATE;
      IF EXISTS(SELECT 1 FROM public.area_buildings ab LEFT JOIN public.buildings b ON b.id=ab.building_id
        WHERE ab.area_id=v_id AND (ab.organization_id IS DISTINCT FROM p_org OR b.organization_id IS DISTINCT FROM p_org
          OR b.deleted_at IS NOT NULL OR NOT coalesce(ab.building_id=ANY(p_buildings),false)
          OR coalesce(b.user_id=ANY(v_hidden_users),false) OR coalesce(ab.user_id=ANY(v_hidden_users),false)
          OR coalesce(ab.building_id=ANY(v_hidden_sites),false)
          OR public.can_access_building(ab.building_id) IS DISTINCT FROM true)) THEN
        RAISE EXCEPTION 'outside_scope' USING ERRCODE='42501';
      END IF;
      SELECT coalesce(array_agg(ab.building_id ORDER BY ab.building_id),'{}'::uuid[]) INTO v_members
        FROM public.area_buildings ab WHERE ab.area_id=v_id AND ab.organization_id=p_org;
      v_before := jsonb_build_object('version',v_record.updated_at,'id',v_id,'buildings',v_members);
      v_title := 'Khu vực '||v_record.name||' ('||cardinality(v_members)||' tòa)';
    END IF;
    IF p_action='areas.delete' THEN
      -- A canonical scope exists even for an unused area. Lock the FK target
      -- against new grants and retain it when soft-deleting the entity.
      PERFORM 1 FROM public.authorization_scopes s WHERE s.organization_id=p_org AND s.area_id=v_id FOR UPDATE;
      IF EXISTS(SELECT 1 FROM public.staff_assignments s WHERE s.area_id=v_id)
         OR EXISTS(SELECT 1 FROM public.authorization_scopes s WHERE s.organization_id=p_org AND s.area_id=v_id
             AND (EXISTS(SELECT 1 FROM public.role_binding_scopes r
                    WHERE r.organization_id=p_org AND r.scope_id=s.id)
               OR EXISTS(SELECT 1 FROM public.member_override_scopes o
                    WHERE o.organization_id=p_org AND o.scope_id=s.id))) THEN
        RAISE EXCEPTION 'area_used_for_permissions' USING ERRCODE='22023';
      END IF;
      IF p_write THEN
        UPDATE public.areas SET deleted_at=now() WHERE id=v_id AND organization_id=p_org AND deleted_at IS NULL;
        IF NOT FOUND THEN RAISE EXCEPTION 'area_changed' USING ERRCODE='40001'; END IF;
        DELETE FROM public.area_buildings WHERE area_id=v_id AND organization_id=p_org AND building_id=ANY(v_members);
        GET DIAGNOSTICS v_n = ROW_COUNT;
        IF v_n<>cardinality(v_members) OR EXISTS(SELECT 1 FROM public.area_buildings WHERE area_id=v_id) THEN
          RAISE EXCEPTION 'area_members_changed' USING ERRCODE='40001';
        END IF;
      END IF;
    ELSE
      IF EXISTS(SELECT 1 FROM public.areas a WHERE a.organization_id=p_org AND a.deleted_at IS NULL
         AND lower(btrim(a.name))=lower(v_name) AND a.id IS DISTINCT FROM v_id) THEN
        RAISE EXCEPTION 'area_exists' USING ERRCODE='22023';
      END IF;
      IF p_action='areas.create' THEN
        v_title := 'Khu vực '||v_name;
        IF p_write THEN
          INSERT INTO public.areas(organization_id,user_id,name) VALUES(p_org,p_actor,v_name) RETURNING id INTO v_id;
        END IF;
      ELSIF p_write THEN
        UPDATE public.areas SET name=v_name WHERE id=v_id AND organization_id=p_org AND deleted_at IS NULL;
        IF NOT FOUND THEN RAISE EXCEPTION 'area_changed' USING ERRCODE='40001'; END IF;
      END IF;
    END IF;

  ELSIF v_is_notice THEN
    SELECT n.status,n.created_at,n.push_state INTO v_record FROM public.notifications n
      WHERE n.id=v_id AND n.user_id=p_actor AND n.organization_id=p_org AND n.channel='IN_APP' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
    IF (p_action='notifications.delete' AND (v_record.status IS DISTINCT FROM 'READ' OR v_record.push_state IN ('QUEUED','SENDING')))
      OR (p_action='notifications.edit' AND v_record.status IS DISTINCT FROM 'PENDING') THEN
      RAISE EXCEPTION 'notification_changed' USING ERRCODE='40001';
    END IF;
    v_before := jsonb_build_object('version',v_record.created_at,'id',v_id,'status',v_record.status,'pushState',v_record.push_state);
    v_title := 'Thông báo riêng '||v_id::text;
    IF p_write THEN
      IF p_action='notifications.delete' THEN
        DELETE FROM public.notifications WHERE id=v_id AND user_id=p_actor AND organization_id=p_org
          AND channel='IN_APP' AND status='READ';
      ELSE
        UPDATE public.notifications SET status='READ' WHERE id=v_id AND user_id=p_actor AND organization_id=p_org
          AND channel='IN_APP' AND status='PENDING';
      END IF;
      IF NOT FOUND THEN RAISE EXCEPTION 'notification_changed' USING ERRCODE='40001'; END IF;
    END IF;

  ELSIF p_action='rooms.create' THEN
    v_floor := (p_params->>'floor')::integer;
    v_rent := (p_params->>'rentPrice')::bigint;
    v_deposit := (p_params->>'depositAmount')::bigint;
    IF v_floor IS NULL OR v_floor<=0 OR v_rent IS NULL OR v_rent NOT BETWEEN 0 AND 9007199254740991
        OR v_deposit IS NULL OR v_deposit NOT BETWEEN 0 AND 9007199254740991 THEN
      RAISE EXCEPTION 'invalid_room' USING ERRCODE='22023';
    END IF;
    PERFORM 1 FROM public.floors f WHERE f.organization_id=p_org AND f.building_id=v_building AND f.floor_number=v_floor FOR SHARE;
    IF NOT FOUND OR EXISTS(SELECT 1 FROM public.rooms r WHERE r.organization_id=p_org AND r.building_id=v_building
      AND r.deleted_at IS NULL AND lower(btrim(r.name))=lower(v_name)) THEN
      RAISE EXCEPTION 'invalid_floor_or_room_exists' USING ERRCODE='22023';
    END IF;
    v_title := 'Phòng '||v_name||', tầng '||v_floor;
    IF p_write THEN
      INSERT INTO public.rooms(organization_id,building_id,floor,name,rent_price,deposit_amount,status)
        VALUES(p_org,v_building,v_floor,v_name,v_rent,v_deposit,'AVAILABLE') RETURNING id INTO v_id;
    END IF;

  ELSIF p_action='meters.create' THEN
    v_meter_type := p_params->>'meterType';
    v_reading := (p_params->>'initialReading')::bigint;
    IF v_meter_type IS NULL OR v_meter_type NOT IN ('ELECTRICITY','WATER','GAS')
       OR v_reading IS NULL OR v_reading NOT BETWEEN 0 AND 9007199254740991 THEN
      RAISE EXCEPTION 'invalid_meter' USING ERRCODE='22023';
    END IF;
    -- Same priority as useMeters.resolveServiceId. No arbitrary tie breaker.
    WITH choices AS (
      SELECT s.id,s.is_default,
        CASE WHEN (v_meter_type='ELECTRICITY' AND s.fee_type='TIEN_DIEN') OR
                   (v_meter_type='WATER' AND s.fee_type='TIEN_NUOC') THEN 1
             WHEN (v_meter_type='ELECTRICITY' AND s.code IN ('ELEC','DIEN')) OR
                  (v_meter_type='WATER' AND s.code IN ('WATER','NUOC')) OR
                  (v_meter_type='GAS' AND s.code='GAS') THEN 2
             WHEN (v_meter_type='ELECTRICITY' AND s.name IN ('Điện','Tiền điện')) OR
                  (v_meter_type='WATER' AND s.name IN ('Nước','Tiền nước')) OR
                  (v_meter_type='GAS' AND s.name='Gas') THEN 3 END AS priority
        FROM public.services s WHERE NOT coalesce(s.user_id=ANY(v_hidden_users),false) AND s.organization_id=p_org AND s.deleted_at IS NULL FOR SHARE
    ) SELECT array_agg(id) INTO v_choices FROM (
      SELECT id,dense_rank() OVER(ORDER BY priority,is_default DESC NULLS LAST) AS preference
      FROM choices WHERE priority IS NOT NULL
    ) ranked WHERE preference=1;
    IF cardinality(v_choices) IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'meter_service_missing_or_ambiguous' USING ERRCODE='22023';
    END IF;
    v_service := v_choices[1];
    IF EXISTS(SELECT 1 FROM public.meters m WHERE m.organization_id=p_org AND lower(m.code)=lower(v_name)
      AND m.deleted_at IS NULL) THEN RAISE EXCEPTION 'meter_exists' USING ERRCODE='22023'; END IF;
    v_title := 'Công tơ '||v_name||' · '||v_meter_type;
    v_before := jsonb_build_object('version',v_service,'serviceId',v_service,'roomId',v_room);
    IF p_write THEN
      INSERT INTO public.meters(organization_id,user_id,building_id,room_id,code,meter_type,initial_reading,service_id)
        VALUES(p_org,p_actor,v_building,v_room,v_name,v_meter_type::public.meter_type,v_reading,v_service) RETURNING id INTO v_id;
    END IF;

  ELSE
    SELECT l.customer_name,l.updated_at,l.status,l.contract_id,l.deposit_id INTO v_record FROM public.leads l
      WHERE l.id=v_id AND NOT coalesce(l.user_id=ANY(v_hidden_users),false) AND l.organization_id=p_org AND l.building_id=v_building AND l.room_id IS NOT DISTINCT FROM v_room
        AND l.deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND OR v_record.status IS NULL OR v_record.status NOT IN ('B1_LEAD','B2_APPOINTMENT','B3_CONSULTATION')
      OR v_record.contract_id IS NOT NULL OR v_record.deposit_id IS NOT NULL THEN
      RAISE EXCEPTION 'lead_changed' USING ERRCODE='40001';
    END IF;
    IF v_voucher IS NULL OR public.get_lead_deposit_income_v1(p_org,v_id) IS DISTINCT FROM v_voucher THEN
      RAISE EXCEPTION 'matching_receipt_required' USING ERRCODE='42501';
    END IF;
    PERFORM 1 FROM public.income_expenses i WHERE i.id=v_voucher AND NOT coalesce(i.user_id=ANY(v_hidden_users),false) AND i.organization_id=p_org
      AND i.building_id=v_building AND (v_room IS NULL OR i.room_id=v_room) AND i.deleted_at IS NULL
      AND i.type='INCOME' AND i.approval_status='APPROVED' AND public.ie_has_deposit_item(i.id)
      AND NOT app_private.reservation_deposit_is_settled_v1(i.id) FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'invalid_receipt' USING ERRCODE='22023'; END IF;
    v_title := 'Hoàn tất chuyển đổi '||v_record.customer_name;
    v_before := jsonb_build_object('version',v_record.updated_at,'id',v_id,'voucherId',v_voucher,'buildingId',v_building);
    IF p_write THEN
      UPDATE public.leads SET status='CONVERTED' WHERE id=v_id AND organization_id=p_org AND building_id=v_building
        AND deleted_at IS NULL AND status=v_record.status RETURNING status INTO v_check;
      IF v_check IS DISTINCT FROM 'CONVERTED' THEN RAISE EXCEPTION 'lead_changed' USING ERRCODE='40001'; END IF;
    END IF;
  END IF;

  IF v_title IS NULL OR (v_before IS NOT NULL AND v_before->>'version' IS NULL)
    OR (p_write AND v_id IS NULL) THEN RAISE EXCEPTION 'stale_record' USING ERRCODE='40001'; END IF;
  v_title := left(regexp_replace(v_title,'[[:cntrl:]]+',' ','g'),120);
  IF NOT p_write THEN RETURN jsonb_build_object('before',v_before,'title',v_title); END IF;
  RETURN jsonb_build_object('id',v_id,'title',v_title);
EXCEPTION
  WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow OR numeric_value_out_of_range THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE='22023';
END
$property$;

-- Mirrors QuickCreateBuildingDialog, useBuildings, useFloors and useRooms.
-- The floors page uses categories.view but the floors policies use buildings.*.
CREATE OR REPLACE FUNCTION app_private.hermes_building_apply_v1(
  p_org uuid, p_actor uuid, p_buildings uuid[], p_action text, p_params jsonb, p_write boolean
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = pg_catalog, public, app_private
AS $building$
DECLARE
  v_admin boolean := public.is_super_admin() OR public.is_admin();
  v_hidden_users uuid[] := CASE WHEN v_admin THEN public.demo_user_ids() ELSE '{}'::uuid[] END;
  v_hidden_sites uuid[] := CASE WHEN v_admin THEN public.demo_building_ids() ELSE '{}'::uuid[] END;
  v_id uuid;
  v_building uuid;
  v_name text;
  v_code text;
  v_number integer;
  v_title text;
  v_before jsonb;
  v_check text;
  v_checks text[];
  v_site record;
  v_record record;
  v_is_floor boolean := p_action IN ('categories.create','categories.edit','categories.delete');
  v_create_site boolean := p_action='buildings.create';
BEGIN
  IF p_org IS NULL OR p_actor IS NULL OR auth.uid() IS DISTINCT FROM p_actor
     OR app_private.org_active_member_v1(p_org,p_actor) IS DISTINCT FROM true
     OR (public.is_super_admin() AND coalesce(p_org=ANY(public.sandbox_org_ids()),false))
     OR NOT coalesce(p_org=ANY(public.my_org_ids()),false) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE='42501';
  END IF;
  IF p_action IS NULL OR p_write IS NULL OR jsonb_typeof(p_params) IS DISTINCT FROM 'object'
     OR NOT (v_is_floor OR p_action IN ('buildings.create','buildings.edit','buildings.delete','rooms.delete')) THEN
    RAISE EXCEPTION 'invalid_operation' USING ERRCODE='22023';
  END IF;
  IF p_action NOT IN ('buildings.create','categories.create') THEN
    v_id := (p_params->>'id')::uuid;
    IF v_id IS NULL THEN RAISE EXCEPTION 'missing_id' USING ERRCODE='22023'; END IF;
  END IF;
  IF p_action IN ('buildings.create','buildings.edit','categories.create','categories.edit') THEN
    v_name := nullif(btrim(p_params->>'name'),'');
    IF v_name IS NULL OR length(v_name)>100 OR v_name ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION 'invalid_name' USING ERRCODE='22023';
    END IF;
  END IF;
  v_checks := ARRAY[p_action,split_part(p_action,'.',1)||'.view'];
  IF p_action='rooms.delete' THEN
    SELECT r.building_id INTO v_building FROM public.rooms r
      WHERE r.id=v_id AND r.organization_id=p_org AND r.deleted_at IS NULL;
    v_checks := v_checks||ARRAY['rooms.edit','buildings.view'];
  ELSIF v_is_floor THEN
    IF p_action='categories.create' THEN
      v_building := (p_params->>'buildingId')::uuid;
      IF coalesce(p_params->>'floor','') !~ '^[1-9][0-9]{0,2}$' THEN
        RAISE EXCEPTION 'invalid_floor' USING ERRCODE='22023';
      END IF;
      v_number := (p_params->>'floor')::integer;
    ELSE
      SELECT f.building_id INTO v_building FROM public.floors f WHERE f.id=v_id AND f.organization_id=p_org;
    END IF;
    v_checks := v_checks||ARRAY['buildings.view','buildings.'||split_part(p_action,'.',2)];
    IF p_action='categories.delete' THEN v_checks := v_checks||ARRAY['rooms.view']; END IF;
  ELSIF v_create_site THEN
    v_code := nullif(btrim(p_params->>'code'),'');
    IF length(v_code)>32 OR v_code ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'invalid_code' USING ERRCODE='22023'; END IF;
  ELSE
    v_building := v_id;
    IF p_action='buildings.delete' THEN v_checks := v_checks||ARRAY['buildings.edit','rooms.view']; END IF;
  END IF;
  IF NOT v_create_site THEN
    IF v_building IS NULL OR coalesce(v_building=ANY(v_hidden_sites),false)
       OR NOT coalesce(v_building=ANY(p_buildings),false)
       OR public.can_access_building(v_building) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'outside_scope' USING ERRCODE='42501';
    END IF;
    SELECT b.name,b.updated_at,b.status INTO v_site FROM public.buildings b
      WHERE b.id=v_building AND NOT coalesce(b.user_id=ANY(v_hidden_users),false) AND b.organization_id=p_org AND b.deleted_at IS NULL AND b.is_virtual IS FALSE FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'outside_scope' USING ERRCODE='42501'; END IF;
  END IF;
  PERFORM app_private.lock_org_for_decision_v1(p_org);
  FOREACH v_check IN ARRAY v_checks LOOP
    IF NOT coalesce((SELECT a.allowed FROM app_private.authorize_tenant_action_v3(
          p_actor,p_org,v_check,v_building,NULL) a),false)
       OR (v_create_site AND NOT EXISTS(SELECT 1 FROM app_private.authorized_scope_v3(v_check,p_org) s WHERE s.org_wide)) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE='42501';
    END IF;
  END LOOP;

  IF p_action='rooms.delete' THEN
    SELECT r.name,r.updated_at,r.status,r.floor INTO v_record FROM public.rooms r
      WHERE r.id=v_id AND r.organization_id=p_org AND r.building_id=v_building AND r.deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'outside_scope' USING ERRCODE='42501'; END IF;
    -- Keep even previous contracts and receipts reachable. This path is for unused rooms.
    IF v_record.status IS DISTINCT FROM 'AVAILABLE'
       OR EXISTS (SELECT 1 FROM public.contracts WHERE room_id=v_id)
       OR EXISTS (SELECT 1 FROM public.deposits WHERE room_id=v_id)
       OR EXISTS (SELECT 1 FROM public.room_next_claims WHERE room_id=v_id)
       OR EXISTS (SELECT 1 FROM public.room_reservations WHERE room_id=v_id)
       OR EXISTS (SELECT 1 FROM public.invoices WHERE room_id=v_id)
       OR EXISTS (SELECT 1 FROM public.income_expenses WHERE room_id=v_id)
       OR EXISTS (SELECT 1 FROM public.jobs WHERE room_id=v_id)
       OR EXISTS (SELECT 1 FROM public.meters WHERE room_id=v_id AND deleted_at IS NULL)
       OR EXISTS (SELECT 1 FROM public.leads WHERE room_id=v_id AND deleted_at IS NULL)
       OR EXISTS (SELECT 1 FROM public.vehicles WHERE room_id=v_id AND deleted_at IS NULL)
       OR EXISTS (SELECT 1 FROM public.assets WHERE room_id=v_id AND deleted_at IS NULL) THEN
      RAISE EXCEPTION 'room_in_use' USING ERRCODE='22023';
    END IF;
    v_title := 'Phòng '||v_record.name||' · '||v_site.name;
    v_before := jsonb_build_object('id',v_id,'buildingId',v_building,'version',v_record.updated_at,
      'name',v_record.name,'status',v_record.status,'floor',v_record.floor,'buildingName',v_site.name);
    IF p_write THEN
      UPDATE public.rooms SET deleted_at=now() WHERE id=v_id AND organization_id=p_org
        AND building_id=v_building AND deleted_at IS NULL AND status='AVAILABLE';
      IF NOT FOUND THEN RAISE EXCEPTION 'room_changed' USING ERRCODE='40001'; END IF;
    END IF;

  ELSIF v_is_floor THEN
    IF p_action='categories.create' THEN
      IF EXISTS(SELECT 1 FROM public.floors f WHERE f.building_id=v_building AND f.floor_number=v_number) THEN
        RAISE EXCEPTION 'duplicate_floor' USING ERRCODE='22023';
      END IF;
      v_title := 'Tầng '||v_number||' · '||v_name||' · '||v_site.name;
      IF p_write THEN
        INSERT INTO public.floors(organization_id,user_id,building_id,floor_number,name)
          VALUES(p_org,p_actor,v_building,v_number,v_name) RETURNING id INTO v_id;
      END IF;
    ELSE
      SELECT f.floor_number,f.name,f.updated_at INTO v_record FROM public.floors f
        WHERE f.id=v_id AND f.organization_id=p_org AND f.building_id=v_building FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'outside_scope' USING ERRCODE='42501'; END IF;
      v_title := 'Tầng '||v_record.floor_number||' · '||v_site.name;
      v_before := jsonb_build_object('id',v_id,'buildingId',v_building,'version',v_record.updated_at,
        'floor',v_record.floor_number,'name',v_record.name,'buildingName',v_site.name);
      IF p_action='categories.edit' THEN
        IF v_name=v_record.name THEN RAISE EXCEPTION 'no_change' USING ERRCODE='22023'; END IF;
        v_title := v_title||' → '||v_name;
        IF p_write THEN
          UPDATE public.floors SET name=v_name WHERE id=v_id AND organization_id=p_org AND building_id=v_building;
          IF NOT FOUND THEN RAISE EXCEPTION 'floor_changed' USING ERRCODE='40001'; END IF;
        END IF;
      ELSE
        IF EXISTS(SELECT 1 FROM public.rooms r WHERE r.building_id=v_building
            AND r.floor=v_record.floor_number AND r.deleted_at IS NULL) THEN
          RAISE EXCEPTION 'floor_in_use' USING ERRCODE='22023';
        END IF;
        IF p_write THEN
          DELETE FROM public.floors WHERE id=v_id AND organization_id=p_org AND building_id=v_building;
          IF NOT FOUND THEN RAISE EXCEPTION 'floor_changed' USING ERRCODE='40001'; END IF;
        END IF;
      END IF;
    END IF;

  ELSE
    IF NOT v_create_site THEN
      v_before := jsonb_build_object('id',v_id,'buildingId',v_building,'version',v_site.updated_at,
        'name',v_site.name,'status',v_site.status);
    END IF;
    IF p_action='buildings.delete' THEN
      -- A canonical scope exists even for an unused building. Lock the FK target
      -- against new grants and retain it when soft-deleting the entity.
      PERFORM 1 FROM public.authorization_scopes s WHERE s.organization_id=p_org AND s.building_id=v_id FOR UPDATE;
      IF EXISTS(SELECT 1 FROM public.rooms WHERE building_id=v_id AND deleted_at IS NULL)
         OR EXISTS(SELECT 1 FROM public.floors WHERE building_id=v_id)
         OR EXISTS(SELECT 1 FROM public.area_buildings WHERE building_id=v_id)
         OR EXISTS(SELECT 1 FROM public.authorization_scopes s WHERE s.organization_id=p_org AND s.building_id=v_id
             AND (EXISTS(SELECT 1 FROM public.role_binding_scopes r
                    WHERE r.organization_id=p_org AND r.scope_id=s.id)
               OR EXISTS(SELECT 1 FROM public.member_override_scopes o
                    WHERE o.organization_id=p_org AND o.scope_id=s.id)))
         OR EXISTS(SELECT 1 FROM public.staff_assignments WHERE building_id=v_id)
         OR EXISTS(SELECT 1 FROM public.meters WHERE building_id=v_id AND deleted_at IS NULL)
         OR EXISTS(SELECT 1 FROM public.assets WHERE building_id=v_id AND deleted_at IS NULL)
         OR EXISTS(SELECT 1 FROM public.vehicles WHERE building_id=v_id AND deleted_at IS NULL)
         OR EXISTS(SELECT 1 FROM public.jobs WHERE building_id=v_id)
         OR EXISTS(SELECT 1 FROM public.invoices WHERE building_id=v_id)
         OR EXISTS(SELECT 1 FROM public.income_expenses WHERE building_id=v_id) THEN
        RAISE EXCEPTION 'building_in_use' USING ERRCODE='22023';
      END IF;
      v_title := 'Tòa '||v_site.name;
      IF p_write THEN
        UPDATE public.buildings SET deleted_at=now() WHERE id=v_id AND organization_id=p_org
          AND deleted_at IS NULL AND is_virtual IS FALSE;
        IF NOT FOUND THEN RAISE EXCEPTION 'building_changed' USING ERRCODE='40001'; END IF;
      END IF;
    ELSE
      IF EXISTS(SELECT 1 FROM public.buildings b WHERE b.organization_id=p_org AND b.deleted_at IS NULL
          AND (lower(btrim(b.name))=lower(v_name) OR (v_code IS NOT NULL AND lower(btrim(b.code))=lower(v_code)))) THEN
        RAISE EXCEPTION 'duplicate_building' USING ERRCODE='22023';
      END IF;
      IF v_create_site THEN
        v_title := 'Tòa '||v_name;
        IF p_write THEN
          INSERT INTO public.buildings(organization_id,user_id,name,code,status,province,district,ward,street_address)
            VALUES(p_org,p_actor,v_name,v_code,'ACTIVE','','','','') RETURNING id INTO v_id;
        END IF;
      ELSE
        v_title := 'Tòa '||v_site.name||' → '||v_name;
        IF p_write THEN
          UPDATE public.buildings SET name=v_name WHERE id=v_id AND organization_id=p_org
            AND deleted_at IS NULL AND is_virtual IS FALSE;
          IF NOT FOUND THEN RAISE EXCEPTION 'building_changed' USING ERRCODE='40001'; END IF;
        END IF;
      END IF;
    END IF;
  END IF;
  IF NOT p_write THEN RETURN jsonb_build_object('before',v_before,'title',v_title); END IF;
  IF v_id IS NULL THEN RAISE EXCEPTION 'unconfirmed_write' USING ERRCODE='40001'; END IF;
  RETURN jsonb_build_object('id',v_id,'title',v_title);
END;
$building$;

-- The web wrapper validates typed fields, policy overlays, request identity and CAS.
CREATE OR REPLACE FUNCTION app_private.hermes_extra_apply_v1(
  p_org uuid,p_actor uuid,p_buildings uuid[],p_action text,p_params jsonb,p_write boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public,app_private AS $extra$
DECLARE
  x jsonb:=p_params;
  is_reading boolean:=p_action IN ('meter_readings.edit','meter_readings.delete');
  bid uuid;
  hidden_owners uuid[]:='{}';
  k text;
  checks text[];
  row_id uuid;
  target record;
  src record;
  dst record;
  before_state jsonb;
  target_title text;
BEGIN
  IF p_actor IS NULL OR auth.uid() IS DISTINCT FROM p_actor OR p_org IS NULL OR coalesce(cardinality(p_buildings),0)=0
    OR NOT coalesce(p_org=ANY(public.my_org_ids()),false) THEN RAISE insufficient_privilege; END IF;
  IF p_action IS NULL OR p_write IS NULL OR jsonb_typeof(x) IS DISTINCT FROM 'object'
    OR NOT (is_reading OR p_action IN ('assets.move','assets.maintain')) THEN RAISE invalid_parameter_value; END IF;
  -- Both target tables have a restrictive demo owner policy for admin reads.
  IF public.is_admin() OR public.is_super_admin() THEN hidden_owners:=public.demo_user_ids(); END IF;
  IF is_reading THEN
    IF NOT (x ? 'id') OR (p_action='meter_readings.delete' AND x-'id'<>'{}')
      OR (p_action='meter_readings.edit' AND (x-'id'='{}' OR x-ARRAY['id','currentReading','readingDate','notes']<>'{}')) THEN
      RAISE invalid_parameter_value;
    END IF;
    SELECT r.id,r.building_id,r.reading_code,r.reading_date,r.previous_reading,r.current_reading,r.xmin::text AS version
      INTO target FROM public.meter_readings r WHERE r.id=(x->>'id')::uuid AND r.organization_id=p_org
      AND r.building_id=ANY(p_buildings) AND r.deleted_at IS NULL AND NOT (r.user_id=ANY(hidden_owners)) FOR UPDATE;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
    checks:=ARRAY['meter_readings.view','meter_readings.edit'];
    IF p_action='meter_readings.delete' THEN checks:=array_append(checks,p_action); END IF;
  ELSE
    SELECT a.id,a.building_id,a.room_id,a.quantity,a.name,a.xmin::text AS version INTO target
      FROM public.assets a WHERE a.id=(x->>'assetId')::uuid AND a.organization_id=p_org
      AND a.building_id=ANY(p_buildings) AND a.deleted_at IS NULL AND NOT (a.user_id=ANY(hidden_owners)) FOR SHARE;
    IF NOT FOUND OR public.can_access_org_entity('assets','create') IS DISTINCT FROM true THEN RAISE insufficient_privilege; END IF;
    checks:=ARRAY['assets.view','assets.create',p_action];
    IF p_action='assets.move' THEN checks:=array_append(checks,'rooms.view'); END IF;
  END IF;
  bid:=target.building_id;
  IF public.can_access_building(bid) IS DISTINCT FROM true THEN RAISE insufficient_privilege; END IF;
  PERFORM 1 FROM public.buildings b WHERE b.organization_id=p_org AND b.id=bid AND b.deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  FOREACH k IN ARRAY checks LOOP
    IF NOT EXISTS(SELECT 1 FROM app_private.authorized_scope_v3(k,p_org) s WHERE s.org_wide OR bid=ANY(s.building_ids)) THEN
      RAISE insufficient_privilege;
    END IF;
  END LOOP;

  before_state:=to_jsonb(target);
  IF is_reading THEN
    -- Keep the meter-capture trigger as final authority. Refuse evidence-backed
    -- readings already at preview, including readings referenced by evidence links.
    IF NOT coalesce(bid=ANY(app_private.buildings_for_v3('meter_readings.edit')),false)
      OR EXISTS(SELECT FROM app_private.meter_captures c WHERE c.reading_id=target.id)
      OR EXISTS(SELECT FROM app_private.meter_capture_evidence_links l WHERE l.start_reading_id=target.id OR l.end_reading_id=target.id)
      THEN RAISE insufficient_privilege; END IF;
    IF x ? 'currentReading' AND (NOT coalesce(x->>'currentReading' ~ '^[0-9]{1,8}([.][0-9]{1,2})?$',false)
      OR (x->>'currentReading')::numeric<target.previous_reading) THEN RAISE invalid_parameter_value; END IF;
    target_title:=concat(coalesce(target.reading_code,target.id::text),' · ',target.reading_date,' · ',target.current_reading);
    IF p_write THEN
      IF p_action='meter_readings.edit' THEN
        UPDATE public.meter_readings SET current_reading=coalesce((x->>'currentReading')::numeric,current_reading),
          reading_date=coalesce((x->>'readingDate')::date,reading_date),notes=coalesce(x->>'notes',notes)
          WHERE id=target.id AND organization_id=p_org AND building_id=bid AND deleted_at IS NULL RETURNING id INTO row_id;
      ELSE
        UPDATE public.meter_readings SET deleted_at=clock_timestamp()
          WHERE id=target.id AND organization_id=p_org AND building_id=bid AND deleted_at IS NULL RETURNING id INTO row_id;
      END IF;
    END IF;
  ELSIF p_action='assets.move' THEN
    -- useCreateAssetMovement records an event. It does not reassign the asset.
    IF x-ARRAY['assetId','roomId','quantity','movementDate','reason']<>'{}'
      OR NOT (x ?& ARRAY['roomId','quantity','movementDate'])
      OR NOT coalesce((x->>'quantity')::numeric BETWEEN 1 AND target.quantity,false)
      OR (x->>'roomId')::uuid=target.room_id THEN RAISE invalid_parameter_value; END IF;
    SELECT r.id,r.name,r.xmin::text AS version INTO src FROM public.rooms r
      WHERE r.organization_id=p_org AND r.id=target.room_id AND r.building_id=bid AND r.deleted_at IS NULL FOR SHARE;
    IF target.room_id IS NOT NULL AND NOT FOUND THEN RAISE insufficient_privilege; END IF;
    SELECT r.id,r.name,r.xmin::text AS version INTO dst FROM public.rooms r
      WHERE r.organization_id=p_org AND r.id=(x->>'roomId')::uuid AND r.building_id=bid AND r.deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
    before_state:=before_state||jsonb_build_object('fromRoom',to_jsonb(src),'toRoom',to_jsonb(dst));
    target_title:=concat(target.name,' · ',coalesce(src.name,'Chưa gắn phòng'),' → ',dst.name);
    IF p_write THEN
      INSERT INTO public.asset_movements(organization_id,user_id,asset_id,from_room_id,to_room_id,from_location,to_location,quantity,movement_date,reason)
        VALUES(p_org,p_actor,target.id,src.id,dst.id,src.name,dst.name,(x->>'quantity')::integer,(x->>'movementDate')::date,x->>'reason')
        RETURNING id INTO row_id;
    END IF;
  ELSE
    IF x-ARRAY['assetId','issueDescription','maintenanceDate','cost','assignToMe','status','notes']<>'{}'
      OR NOT (x ?& ARRAY['issueDescription','maintenanceDate','status'])
      OR x->>'status' NOT IN ('PENDING','IN_PROGRESS','COMPLETED')
      OR (x ? 'cost' AND (x->>'cost')::numeric NOT BETWEEN 0 AND 9999999999999)
      THEN RAISE invalid_parameter_value; END IF;
    target_title:=target.name;
    IF p_write THEN
      INSERT INTO public.asset_maintenance(organization_id,user_id,asset_id,issue_description,maintenance_date,cost,assigned_to,status,notes)
        VALUES(p_org,p_actor,target.id,x->>'issueDescription',(x->>'maintenanceDate')::date,nullif((x->>'cost')::numeric,0),
          CASE WHEN x->'assignToMe'='true'::jsonb THEN p_actor END,x->>'status',x->>'notes')
        RETURNING id INTO row_id;
    END IF;
  END IF;
  IF NOT p_write THEN RETURN jsonb_build_object('before',before_state,'title',target_title); END IF;
  IF row_id IS NULL THEN RAISE serialization_failure; END IF;
  RETURN jsonb_build_object('id',row_id,'title',target_title);
END $extra$;

-- Personal transactions from FinanceEditor. Never route a company voucher here.
-- Only the private, preview/confirmation wrapper may call this helper.
CREATE OR REPLACE FUNCTION app_private.hermes_more_apply_v1(
  p_org uuid, p_actor uuid, p_buildings uuid[], p_action text, p_params jsonb, p_write boolean
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = pg_catalog, public, app_private
AS $more$
DECLARE
  v_action text;
  v_check text;
  v_ui jsonb;
  v_wallet record;
  v_category record;
  v_tx record;
  v_wallet_id uuid;
  v_type text;
  v_id uuid;
  v_name text;
  v_note text;
  v_date date;
  v_amount bigint;
  v_version integer;
  v_request uuid;
  v_title text;
  v_before jsonb;
  v_fields jsonb := '{}'::jsonb;
  v_payload jsonb;
  v_result jsonb;
  v_entity jsonb;
BEGIN
  IF p_org IS NULL OR p_actor IS NULL OR auth.uid() IS DISTINCT FROM p_actor
     OR app_private.org_active_member_v1(p_org,p_actor) IS DISTINCT FROM true
     OR NOT coalesce(p_org=ANY(public.my_org_ids()),false) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE='42501';
  END IF;
  IF p_write IS NULL OR jsonb_typeof(p_params) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'invalid_operation' USING ERRCODE='22023';
  END IF;
  CASE p_action
    WHEN 'personal_finance.create' THEN v_action := 'transaction.create';
    WHEN 'personal_finance.edit' THEN v_action := 'transaction.update';
    WHEN 'personal_finance.delete' THEN v_action := 'transaction.delete';
    ELSE RAISE EXCEPTION 'invalid_operation' USING ERRCODE='22023';
  END CASE;

  -- The web projects get_my_permissions() for the current owner across companies.
  -- Require matching grants in the selected company independently on both calls.
  PERFORM app_private.lock_org_for_decision_v1(p_org);
  v_ui := public.get_my_permissions();
  FOREACH v_check IN ARRAY ARRAY['personal_finance.view',p_action] LOOP
    IF NOT EXISTS (SELECT 1 FROM app_private.authorize_tenant_action_v3(
         p_actor,p_org,v_check,NULL,NULL) a WHERE a.allowed)
       OR NOT EXISTS (SELECT 1 FROM app_private.authorized_scope_v3(v_check,p_org) s WHERE s.org_wide)
       OR ((v_ui->'__superadmin') IS DISTINCT FROM 'true'::jsonb AND
           (v_ui->'personal_finance'->split_part(v_check,'.',2)) IS DISTINCT FROM 'true'::jsonb) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE='42501';
    END IF;
  END LOOP;

  -- Same actor lock as personal_finance_mutate. Bootstrap runs only within that
  -- RPC on a confirmed write, never to satisfy an incomplete preview.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor::text,741));
  IF v_action='transaction.create' THEN
    IF p_params-ARRAY['walletId','type','categoryName','amount','date','description']<>'{}'::jsonb
       OR NOT (p_params ?& ARRAY['walletId','type','categoryName','amount','date']) THEN
      RAISE EXCEPTION 'missing_transaction_fields' USING ERRCODE='22023';
    END IF;
    v_wallet_id := (p_params->>'walletId')::uuid;
    v_type := p_params->>'type';
    v_name := nullif(btrim(p_params->>'categoryName'),'');
    IF v_type IS NULL OR v_type NOT IN ('INCOME','EXPENSE') OR v_name IS NULL OR length(v_name)>80
       OR v_name ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'invalid_category' USING ERRCODE='22023'; END IF;
  ELSE
    IF (v_action='transaction.update' AND p_params-ARRAY['id','amount','date','description']<>'{}'::jsonb)
       OR (v_action='transaction.delete' AND p_params-'id'<>'{}'::jsonb) THEN
      RAISE EXCEPTION 'invalid_fields' USING ERRCODE='22023';
    END IF;
    v_id := (p_params->>'id')::uuid;
    SELECT t.wallet_id,t.category_id,t.type,t.txn_date,t.amount,t.description,t.version
      INTO v_tx FROM public.personal_transactions t
      WHERE t.id=v_id AND t.user_id=p_actor AND t.deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
    IF v_tx.wallet_id IS NULL OR v_tx.category_id IS NULL OR v_tx.version IS NULL OR v_tx.version<1 THEN
      RAISE EXCEPTION 'review_legacy_transaction_on_web' USING ERRCODE='22023';
    END IF;
    v_type := v_tx.type;
    v_wallet_id := v_tx.wallet_id;
    v_version := v_tx.version;
  END IF;
  SELECT w.name,w.version INTO v_wallet FROM public.personal_wallets w
    WHERE w.id=v_wallet_id AND w.user_id=p_actor AND w.hidden IS FALSE FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'wallet_unavailable' USING ERRCODE='42501'; END IF;
  IF v_action='transaction.create' THEN
    -- personal_categories_name is unique on (user_id,type,lower(btrim(name))).
    SELECT c.id,c.name,c.version INTO v_category FROM public.personal_categories c
      WHERE c.user_id=p_actor AND c.type=v_type AND c.hidden IS FALSE AND btrim(c.name)=v_name FOR SHARE;
  ELSE
    SELECT c.id,c.name,c.version INTO v_category FROM public.personal_categories c
      WHERE c.user_id=p_actor AND c.id=v_tx.category_id AND c.type=v_type AND c.hidden IS FALSE FOR SHARE;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'category_unavailable' USING ERRCODE='42501'; END IF;
  v_before := jsonb_build_object('walletId',v_wallet_id,'walletVersion',v_wallet.version,
    'categoryId',v_category.id,'categoryVersion',v_category.version,'type',v_type);
  v_title := CASE WHEN v_type='INCOME' THEN 'Thu' ELSE 'Chi' END||' cá nhân · '||
    left(v_wallet.name,28)||' · '||left(v_category.name,25);
  IF v_action='transaction.create' THEN
    v_fields := jsonb_build_object('wallet_id',v_wallet_id,'category_id',v_category.id,'type',v_type);
    v_before := v_before||jsonb_build_object('version',v_wallet.version);
  ELSE
    v_before := v_before||jsonb_build_object('id',v_id,'version',v_version,'date',v_tx.txn_date,'amount',v_tx.amount);
    v_title := v_title||' · '||v_tx.amount||' đ · '||v_tx.txn_date;
  END IF;
  IF p_params ? 'amount' THEN
    IF jsonb_typeof(p_params->'amount') IS DISTINCT FROM 'number' OR (p_params->>'amount') !~ '^[1-9][0-9]{0,12}$' THEN
      RAISE EXCEPTION 'invalid_amount' USING ERRCODE='22023';
    END IF;
    v_amount := (p_params->>'amount')::bigint;
    IF v_amount>1000000000000 THEN RAISE EXCEPTION 'invalid_amount' USING ERRCODE='22023'; END IF;
    v_fields := v_fields||jsonb_build_object('amount',v_amount);
  END IF;
  IF p_params ? 'date' THEN
    IF coalesce(p_params->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
      RAISE EXCEPTION 'invalid_date' USING ERRCODE='22023';
    END IF;
    v_date := (p_params->>'date')::date;
    IF v_date NOT BETWEEN DATE '1900-01-01' AND DATE '9999-12-31' THEN
      RAISE EXCEPTION 'invalid_date' USING ERRCODE='22023';
    END IF;
    v_fields := v_fields||jsonb_build_object('txn_date',v_date);
  END IF;
  IF p_params ? 'description' THEN
    v_note := nullif(btrim(p_params->>'description'),'');
    -- FinanceEditor caps descriptions at 500 UTF-16 code units.
    IF jsonb_typeof(p_params->'description') IS DISTINCT FROM 'string' OR v_note IS NULL
       OR length(v_note)>500 OR (SELECT sum(CASE WHEN ascii(ch)>65535 THEN 2 ELSE 1 END)
          FROM regexp_split_to_table(v_note,'') ch)>500 THEN
      RAISE EXCEPTION 'invalid_description' USING ERRCODE='22023';
    END IF;
    v_fields := v_fields||jsonb_build_object('description',v_note);
  END IF;
  IF v_action='transaction.update' THEN
    IF coalesce(v_amount,v_tx.amount)=v_tx.amount AND coalesce(v_date,v_tx.txn_date)=v_tx.txn_date
       AND coalesce(v_note,v_tx.description) IS NOT DISTINCT FROM v_tx.description THEN
      RAISE EXCEPTION 'no_change' USING ERRCODE='22023';
    END IF;
  END IF;
  v_title := left(regexp_replace(v_title,'[[:cntrl:]]+',' ','g'),120);
  IF NOT p_write THEN RETURN jsonb_build_object('title',v_title,'before',v_before); END IF;

  v_payload := jsonb_build_object('action',v_action,'data',v_fields);
  IF v_action<>'transaction.create' THEN
    v_payload := v_payload||jsonb_build_object('id',v_id,'expected_version',v_version);
  END IF;
  v_request := gen_random_uuid();
  v_result := public.personal_finance_mutate(v_request,v_payload);
  v_entity := v_result#>'{entities,0}';
  IF v_result->>'owner_id' IS DISTINCT FROM p_actor::text OR v_result->>'request_key' IS DISTINCT FROM v_request::text
     OR v_result->>'action' IS DISTINCT FROM v_action OR jsonb_array_length(v_result->'entities') IS DISTINCT FROM 1
     OR v_entity->>'user_id' IS DISTINCT FROM p_actor::text OR (v_entity->>'id') IS NULL
     OR (v_id IS NOT NULL AND v_entity->>'id' IS DISTINCT FROM v_id::text)
     OR (v_entity->>'version')::integer IS DISTINCT FROM coalesce(v_version,0)+1
     OR (v_action='transaction.delete' AND v_entity->'deleted' IS DISTINCT FROM 'true'::jsonb)
     OR (v_action<>'transaction.delete' AND (v_entity @> v_fields) IS DISTINCT FROM true) THEN
    RAISE EXCEPTION 'transaction_changed' USING ERRCODE='40001';
  END IF;
  RETURN jsonb_build_object('id',v_entity->>'id','title',v_title);
END;
$more$;

-- Private branch of hermes_web_action_step_v1. The caller also checks the
-- binding, common organization overlay, version, receipt and consent.
CREATE OR REPLACE FUNCTION app_private.hermes_forms_apply_v1(
  p_org uuid, p_actor uuid, p_buildings uuid[], p_action text, p_params jsonb, p_write boolean
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path=pg_catalog,public,app_private AS $forms$
DECLARE
  area text := split_part(p_action,'.',1);
  required text[] := ARRAY[p_action,area||'.view'];
  k text;
  target uuid;
  old_record record;
  before_state jsonb;
  title text;
  new_name text;
  setting_key constant text := 'contract_show_expiring_status';
  requested jsonb;
  changed uuid;
  days integer;
  previous jsonb;
  saved jsonb;
  owner_uid uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR auth.uid() IS DISTINCT FROM p_actor
     OR p_org IS NULL OR p_actor IS NULL OR NOT coalesce(p_org=ANY(public.my_org_ids()),false)
     OR app_private.org_active_member_v1(p_org,p_actor) IS DISTINCT FROM true
     OR (public.is_super_admin() AND coalesce(p_org=ANY(public.sandbox_org_ids()),false)) THEN
    RAISE insufficient_privilege;
  END IF;
  IF p_write IS NULL OR p_action IS NULL OR p_action NOT IN
     ('templates.edit','templates.delete','settings.create','settings.edit','sale_phong.manage_settings')
     OR jsonb_typeof(p_params) IS DISTINCT FROM 'object' THEN RAISE invalid_parameter_value; END IF;

  PERFORM app_private.lock_org_for_decision_v1(p_org);
  IF p_action='templates.delete' THEN required:=required||ARRAY['templates.edit']; END IF;
  FOREACH k IN ARRAY required LOOP
    IF NOT EXISTS (SELECT FROM app_private.authorized_scope_v3(k,p_org) s WHERE s.org_wide)
       OR NOT EXISTS (SELECT FROM app_private.authorize_tenant_action_v3(p_actor,p_org,k,NULL,NULL) a WHERE a.allowed)
       OR (area='templates' AND public.can_access_org_entity('templates',split_part(k,'.',2)) IS DISTINCT FROM true)
    THEN RAISE insufficient_privilege; END IF;
  END LOOP;

  IF area='templates' THEN
    IF jsonb_typeof(p_params->'id') IS DISTINCT FROM 'string' OR
       (p_action='templates.edit' AND p_params-ARRAY['id','name']<>'{}'::jsonb) OR
       (p_action='templates.delete' AND p_params-'id'<>'{}'::jsonb)
    THEN RAISE invalid_parameter_value; END IF;
    target:=(p_params->>'id')::uuid;
    SELECT d.code,d.name,d.type,d.updated_at,d.is_default INTO old_record
      FROM public.document_templates d WHERE d.id=target AND d.organization_id=p_org
        AND d.deleted_at IS NULL AND d.type IN ('deposit_contract','lease_contract','handover_report','invoice','receipt','other')
        AND NOT ((public.is_admin() OR public.is_super_admin()) AND d.user_id=ANY(public.demo_user_ids()))
      FOR UPDATE NOWAIT;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
    -- Avoid ensure_single_default_template_trigger affecting another template.
    IF old_record.is_default IS DISTINCT FROM false OR old_record.updated_at IS NULL THEN
      RAISE EXCEPTION 'template_needs_web_review' USING ERRCODE='22023';
    END IF;
    title:=left(old_record.code,30)||' · '||left(old_record.name,72);
    before_state:=jsonb_build_object('id',target,'version',old_record.updated_at,'type',old_record.type,'name',old_record.name);
    IF p_action='templates.edit' THEN
      new_name:=nullif(btrim(p_params->>'name'),'');
      IF jsonb_typeof(p_params->'name') IS DISTINCT FROM 'string' OR new_name IS NULL
         OR length(new_name)>120 OR new_name~'[[:cntrl:]]' OR new_name=old_record.name THEN
        RAISE invalid_parameter_value;
      END IF;
      IF p_write THEN
        UPDATE public.document_templates SET name=new_name WHERE id=target AND organization_id=p_org
          AND deleted_at IS NULL AND updated_at=old_record.updated_at AND is_default IS FALSE
          RETURNING id INTO changed;
      END IF;
    ELSE
      -- Keep historical references usable. Never delete the stored document.
      IF EXISTS (SELECT FROM public.buildings WHERE target IN (contract_template_id,invoice_template_id))
        OR EXISTS (SELECT FROM public.rooms WHERE target IN (lease_template_id,invoice_template_id))
        OR EXISTS (SELECT FROM public.contracts WHERE target IN (contract_template_id,invoice_template_id))
        OR EXISTS (SELECT FROM public.invoices WHERE template_id=target)
        THEN RAISE EXCEPTION 'template_in_use' USING ERRCODE='22023'; END IF;
      IF p_write THEN
        UPDATE public.document_templates SET deleted_at=clock_timestamp() WHERE id=target AND organization_id=p_org
          AND deleted_at IS NULL AND updated_at=old_record.updated_at AND is_default IS FALSE
          RETURNING id INTO changed;
      END IF;
    END IF;

  ELSIF area='settings' THEN
    -- settings is unique by (user_id,key), even across organizations. Split the
    -- web upsert into two intents so a create never takes over another row.
    requested:=p_params->'enabled';
    IF p_params-'enabled'<>'{}'::jsonb OR jsonb_typeof(requested) IS DISTINCT FROM 'boolean' THEN
      RAISE invalid_parameter_value;
    END IF;
    SELECT s.id,s.organization_id,s.value,s.updated_at INTO old_record FROM public.settings s
      WHERE s.user_id=p_actor AND s.key=setting_key FOR UPDATE NOWAIT;
    IF FOUND THEN
      IF old_record.organization_id IS DISTINCT FROM p_org THEN RAISE insufficient_privilege; END IF;
      IF p_action<>'settings.edit' OR old_record.updated_at IS NULL THEN RAISE serialization_failure; END IF;
      IF jsonb_typeof(old_record.value) IS DISTINCT FROM 'boolean' OR requested=old_record.value THEN
        RAISE invalid_parameter_value;
      END IF;
      target:=old_record.id;
      before_state:=jsonb_build_object('id',target,'version',old_record.updated_at,'enabled',old_record.value);
      IF p_write THEN
        UPDATE public.settings SET value=requested WHERE id=target AND user_id=p_actor AND organization_id=p_org
          AND key=setting_key AND updated_at=old_record.updated_at RETURNING id INTO changed;
      END IF;
    ELSE
      IF p_action<>'settings.create' THEN RAISE serialization_failure; END IF;
      IF p_write THEN
        INSERT INTO public.settings(organization_id,user_id,key,value) VALUES(p_org,p_actor,setting_key,requested)
          ON CONFLICT (user_id,key) DO NOTHING RETURNING id INTO changed;
      END IF;
    END IF;
    title:='Hiển thị hợp đồng sắp hết hạn · '||CASE WHEN requested='true'::jsonb THEN 'Bật' ELSE 'Tắt' END;

  ELSE
    IF p_params-'soonDays'<>'{}'::jsonb OR jsonb_typeof(p_params->'soonDays') IS DISTINCT FROM 'number'
       OR (p_params->>'soonDays') !~ '^[0-9]{1,3}$' THEN RAISE invalid_parameter_value; END IF;
    days:=(p_params->>'soonDays')::integer;
    IF days>365 THEN RAISE invalid_parameter_value; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('public_room_settings:'||p_org::text,0));
    previous:=public.get_public_room_settings_v1(p_org);
    owner_uid:=(previous->>'owner_id')::uuid;
    IF previous->>'organization_id' IS DISTINCT FROM p_org::text OR owner_uid IS NULL
      OR previous->'can_manage' IS DISTINCT FROM 'true'::jsonb
      OR ((public.is_admin() OR public.is_super_admin()) AND owner_uid=ANY(public.demo_user_ids()))
    THEN RAISE insufficient_privilege; END IF;
    SELECT ps.organization_id,ps.updated_at INTO old_record FROM public.public_room_settings ps
      WHERE ps.owner_id=owner_uid FOR UPDATE NOWAIT;
    IF FOUND THEN
      IF old_record.organization_id IS DISTINCT FROM p_org THEN RAISE insufficient_privilege; END IF;
      IF old_record.updated_at IS DISTINCT FROM (previous->>'updated_at')::timestamptz
        OR previous->'exists' IS DISTINCT FROM 'true'::jsonb THEN RAISE serialization_failure; END IF;
    ELSIF previous->'exists' IS DISTINCT FROM 'false'::jsonb THEN RAISE serialization_failure; END IF;
    -- The native RPC trims policy strings on save. Refuse when that normalization
    -- would modify a field the user did not request, even on the first save.
    IF (previous->>'soon_days')::integer IS NOT DISTINCT FROM days
      OR (previous->>'sale_policy') IS DISTINCT FROM nullif(btrim(previous->>'sale_policy'),'')
      OR (previous->>'hotline_id' IS NOT NULL AND NOT EXISTS(
        SELECT FROM public.hotlines h WHERE h.id=(previous->>'hotline_id')::uuid
          AND h.user_id=owner_uid AND h.organization_id=p_org AND coalesce(h.is_active,true)))
    THEN RAISE invalid_parameter_value; END IF;
    before_state:=jsonb_build_object('version',previous->'updated_at','ownerId',owner_uid,'soonDays',previous->'soon_days');
    title:='Số ngày sắp trống của công ty · '||(previous->>'soon_days')||' → '||days;
    IF p_write THEN
      saved:=public.save_public_room_settings_v1(p_org,(previous->>'updated_at')::timestamptz,days,
        (previous->>'show_rented')::boolean,(previous->>'hotline_id')::uuid,previous->>'sale_policy');
      IF saved->>'organization_id' IS DISTINCT FROM p_org::text OR saved->>'owner_id' IS DISTINCT FROM owner_uid::text
         OR saved->'changed' IS DISTINCT FROM 'true'::jsonb OR saved->'exists' IS DISTINCT FROM 'true'::jsonb
         OR saved->'soon_days' IS DISTINCT FROM to_jsonb(days)
         OR saved->'show_rented' IS DISTINCT FROM previous->'show_rented'
         OR saved->'hotline_id' IS DISTINCT FROM previous->'hotline_id'
         OR saved->'sale_policy' IS DISTINCT FROM previous->'sale_policy'
      THEN RAISE serialization_failure; END IF;
      -- Settings use owner_id as PK. Do not disclose that user UUID to the bot.
      changed:=p_org;
    END IF;
  END IF;
  IF p_write AND (changed IS NULL OR (target IS NOT NULL AND changed IS DISTINCT FROM target)) THEN
    RAISE serialization_failure;
  END IF;
  title:=left(regexp_replace(title,'[[:cntrl:]]+',' ','g'),120);
  IF NOT p_write THEN RETURN jsonb_build_object('before',before_state,'title',title); END IF;
  RETURN jsonb_build_object('id',changed,'title',title);
END;
$forms$;

-- Private web preview/apply only. The outer step checks the connection, company
-- policy, complete dependency intersection, explicit consent and receipt CAS.
CREATE OR REPLACE FUNCTION app_private.hermes_next_tasks_apply_v1(
  p_org uuid,p_actor uuid,p_buildings uuid[],p_action text,p_params jsonb,p_write boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public,app_private AS $next_tasks$
DECLARE
  x jsonb:=p_params;
  admin boolean:=public.is_super_admin() OR public.is_admin();
  hidden uuid[]:=CASE WHEN admin THEN public.demo_user_ids() ELSE '{}'::uuid[] END;
  target record;
  request_row record;
  checks text[];
  k text;
  inventory jsonb;
  snapshot jsonb;
  label text;
  outcome jsonb;
  result_id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR p_org IS NULL OR p_actor IS NULL OR p_actor IS DISTINCT FROM auth.uid()
     OR app_private.org_active_member_v1(p_org,p_actor) IS DISTINCT FROM true
     OR NOT coalesce(p_org=ANY(public.my_org_ids()),false)
     OR (public.is_super_admin() AND p_org=ANY(public.sandbox_org_ids()))
     OR coalesce(cardinality(p_buildings),0)=0 THEN RAISE insufficient_privilege; END IF;
  IF p_write IS NULL OR p_action IS NULL OR p_action NOT IN ('contracts.handover','tasks.approve')
     OR jsonb_typeof(x) IS DISTINCT FROM 'object' OR jsonb_typeof(x->'id') IS DISTINCT FROM 'string'
     THEN RAISE invalid_parameter_value; END IF;
  PERFORM app_private.lock_org_for_decision_v1(p_org);
  IF p_action='contracts.handover' THEN
    IF x-ARRAY['id','type','date','items']<>'{}' OR NOT coalesce(x->>'type' IN ('CHECK_IN','CHECK_OUT'),false)
       OR NOT coalesce(x->>'date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$',false)
       OR jsonb_typeof(x->'items') IS DISTINCT FROM 'string' OR length(x->>'items')>2000
       THEN RAISE invalid_parameter_value; END IF;
    -- AssetHandoverDialog sends the JSON input as a string. Validate its
    -- contents separately and retain exactly that string in the jsonb column.
    BEGIN
      inventory:=(x->>'items')::jsonb;
      PERFORM (x->>'date')::date;
    EXCEPTION WHEN data_exception THEN RAISE invalid_parameter_value; END;
    IF jsonb_typeof(inventory) IS DISTINCT FROM 'object'
       OR jsonb_typeof(inventory->'items') IS DISTINCT FROM 'array' THEN RAISE invalid_parameter_value; END IF;
    IF (SELECT count(*) FROM json_object_keys((x->>'items')::json))<>1
       OR jsonb_array_length(inventory->'items') NOT BETWEEN 1 AND 40
       OR EXISTS(SELECT FROM jsonb_array_elements(inventory->'items') e
           WHERE jsonb_typeof(e)<>'string' OR length(btrim(e#>>'{}')) NOT BETWEEN 1 AND 160 OR (e#>>'{}') ~ '[[:cntrl:]]')
       THEN RAISE invalid_parameter_value; END IF;
    checks:=ARRAY[p_action,'contracts.view','assets.view','assets.create','rooms.view','buildings.view'];
    SELECT c.id,c.contract_number,c.room_id,r.name AS room_name,r.building_id,
           c.xmin::text AS version,r.xmin::text AS room_version
      INTO target FROM public.contracts c JOIN public.rooms r ON r.id=c.room_id AND r.organization_id=c.organization_id
      WHERE c.id=(x->>'id')::uuid AND c.organization_id=p_org AND r.building_id=ANY(p_buildings)
        AND c.status='ACTIVE' AND c.deleted_at IS NULL AND r.deleted_at IS NULL
        AND NOT coalesce(c.user_id=ANY(hidden),false) FOR UPDATE OF c NOWAIT FOR SHARE OF r NOWAIT;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  ELSE
    -- This action only decides PENDING_OWNER postponements. Never complete,
    -- accept work, attest photos, alter evidence, or grade an applied change.
    IF x-ARRAY['id','decision']<>'{}' OR NOT coalesce(x->>'decision' IN ('ACCEPT','REJECT'),false)
       THEN RAISE invalid_parameter_value; END IF;
    IF app_private.ie_actor_is_company_owner_v1(p_org,p_actor) IS DISTINCT FROM true
       OR app_private.org_work_flag_v1(p_org,'postpone') IS DISTINCT FROM true THEN RAISE insufficient_privilege; END IF;
    checks:=ARRAY[p_action,'tasks.view','tasks.edit','buildings.view'];
    -- Respect the same job-before-request lock order as decide_job_postpone_v1.
    SELECT j.id,j.code,j.room_id,j.building_id,j.assignee_id,j.deadline,j.status,j.xmin::text AS version
      INTO target FROM public.jobs j WHERE j.id=(x->>'id')::uuid AND j.organization_id=p_org AND j.building_id=ANY(p_buildings)
      AND NOT coalesce(j.user_id=ANY(hidden),false) AND j.assignee_id<>p_actor
      AND NOT coalesce(j.assignee_id=ANY(hidden),false) FOR UPDATE NOWAIT;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
    IF target.room_id IS NOT NULL THEN
      PERFORM 1 FROM public.rooms r WHERE r.id=target.room_id AND r.organization_id=p_org
        AND r.building_id=target.building_id AND r.deleted_at IS NULL FOR SHARE NOWAIT;
      IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
    END IF;
  END IF;
  IF public.can_access_building(target.building_id) IS DISTINCT FROM true
     OR (admin AND target.building_id=ANY(public.demo_building_ids())) THEN RAISE insufficient_privilege; END IF;
  PERFORM 1 FROM public.buildings b WHERE b.id=target.building_id AND b.organization_id=p_org
    AND b.deleted_at IS NULL AND NOT b.is_virtual AND NOT coalesce(b.user_id=ANY(hidden),false) FOR SHARE NOWAIT;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  FOREACH k IN ARRAY checks LOOP
    IF NOT EXISTS(SELECT FROM app_private.authorized_scope_v3(k,p_org) s WHERE s.org_wide OR target.building_id=ANY(s.building_ids))
       OR NOT EXISTS(SELECT FROM app_private.authorize_tenant_action_v3(p_actor,p_org,k,target.building_id,NULL) a WHERE a.allowed)
       THEN RAISE insufficient_privilege; END IF;
  END LOOP;
  snapshot:=to_jsonb(target);
  IF p_action='contracts.handover' THEN
    IF NOT coalesce(target.building_id=ANY(app_private.buildings_for_v3('assets.create')),false)
       OR public.building_of_contract(target.id) IS DISTINCT FROM target.building_id THEN RAISE insufficient_privilege; END IF;
    -- Refuse a second handover for this direction on the same day.
    IF EXISTS(SELECT FROM public.asset_handovers h WHERE h.organization_id=p_org AND h.contract_id=target.id
              AND h.type=x->>'type' AND h.handover_date=(x->>'date')::date) THEN RAISE serialization_failure; END IF;
    label:=concat(coalesce(target.contract_number,target.id::text),' · ',target.room_name,' · Chưa ký');
    IF p_write THEN
      INSERT INTO public.asset_handovers(organization_id,user_id,contract_id,type,handover_date,items)
        VALUES(p_org,p_actor,target.id,x->>'type',(x->>'date')::date,x->'items') RETURNING id INTO result_id;
    END IF;
  ELSE
    -- The unique partial index permits just one pending change per job.
    SELECT d.id,d.seq,d.actor_id,d.old_deadline,d.new_deadline,d.xmin::text AS version
      INTO request_row FROM public.job_deadline_changes d WHERE d.organization_id=p_org AND d.job_id=target.id
      AND d.kind='POSTPONE' AND d.status='PENDING_OWNER' AND d.owner_decision IS NULL AND d.owner_decided_by IS NULL
      AND d.owner_decided_at IS NULL AND d.actor_id<>p_actor AND d.actor_id=target.assignee_id FOR UPDATE NOWAIT;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
    IF target.status IS DISTINCT FROM 'IN_PROGRESS' OR target.deadline IS DISTINCT FROM request_row.old_deadline
       OR request_row.old_deadline IS NULL OR request_row.new_deadline<=request_row.old_deadline THEN RAISE serialization_failure; END IF;
    snapshot:=snapshot||jsonb_build_object('pending',to_jsonb(request_row));
    label:=concat(target.code,' · Xin dời từ ',to_char(request_row.old_deadline AT TIME ZONE 'Asia/Ho_Chi_Minh','DD/MM/YYYY HH24:MI'),
                  ' đến ',to_char(request_row.new_deadline AT TIME ZONE 'Asia/Ho_Chi_Minh','DD/MM/YYYY HH24:MI'));
    IF p_write THEN
      outcome:=public.decide_job_postpone_v1(request_row.id,x->>'decision'='ACCEPT',NULL);
      IF outcome->>'change_id' IS DISTINCT FROM request_row.id::text OR outcome->>'job_id' IS DISTINCT FROM target.id::text
         OR outcome->>'owner_decision' IS DISTINCT FROM (CASE WHEN x->>'decision'='ACCEPT' THEN 'ACCEPTED' ELSE 'REJECTED' END)
         OR outcome->>'status' IS DISTINCT FROM (CASE WHEN x->>'decision'='ACCEPT' THEN 'APPLIED' ELSE 'REJECTED' END)
         THEN RAISE serialization_failure; END IF;
      result_id:=target.id;
    END IF;
  END IF;
  IF NOT p_write THEN RETURN jsonb_build_object('before',snapshot,'title',label); END IF;
  IF result_id IS NULL THEN RAISE serialization_failure; END IF;
  RETURN jsonb_build_object('id',result_id,'title',label);
EXCEPTION WHEN lock_not_available OR SQLSTATE 'PT409' THEN RAISE serialization_failure;
END $next_tasks$;

-- The authenticated wrapper enforces connection + organization policy, an
-- ORGANIZATION scope, preview CAS, a private confirmation and durable receipts.
-- The only write below is the same RPC used by useZaloTemplatesAdmin.
CREATE OR REPLACE FUNCTION app_private.hermes_next_directory_apply_v1(
  p_org uuid,p_actor uuid,p_buildings uuid[],p_action text,p_params jsonb,p_write boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public,app_private AS $next_directory$
DECLARE
  x jsonb:=p_params;
  creating boolean:=p_params->>'operation'='CREATE';
  permissions jsonb;
  permission text;
  op text;
  current_row public.zalo_message_templates%ROWTYPE;
  saved public.zalo_message_templates%ROWTYPE;
  ver text;
  before_state jsonb;
  label text;
  next_title text;
  next_body text;
  next_color text;
  next_order integer;
  next_active boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR p_org IS NULL OR p_actor IS NULL
    OR p_actor IS DISTINCT FROM auth.uid() OR p_buildings IS NULL OR NOT coalesce(p_org=ANY(public.my_org_ids()),false)
    OR app_private.org_active_member_v1(p_org,p_actor) IS DISTINCT FROM true
    OR NOT EXISTS(SELECT FROM public.organization_memberships m WHERE m.organization_id=p_org AND m.user_id=p_actor
      AND m.status='ACTIVE' AND m.revoked_at IS NULL AND m.valid_from<=now() AND (m.valid_to IS NULL OR m.valid_to>now()))
    OR (public.is_super_admin() AND coalesce(p_org=ANY(public.sandbox_org_ids()),false)) THEN RAISE insufficient_privilege; END IF;
  IF p_action IS DISTINCT FROM 'chat_zalo.manage_templates' OR p_write IS NULL OR jsonb_typeof(x) IS DISTINCT FROM 'object'
    OR NOT coalesce(x->>'operation' IN ('CREATE','EDIT'),false)
    OR x-ARRAY['operation','id','title','body','color','isActive']<>'{}'
    OR (creating AND (x ? 'id' OR NOT (x ?& ARRAY['title','body'])))
    OR (NOT creating AND (jsonb_typeof(x->'id') IS DISTINCT FROM 'string' OR x-ARRAY['operation','id']='{}'))
    OR (x ? 'title' AND (jsonb_typeof(x->'title')<>'string' OR length(btrim(x->>'title')) NOT BETWEEN 1 AND 100
      OR x->>'title' ~ '[[:cntrl:]]' OR x->>'title' !~ '[^[:space:]]'))
    OR (x ? 'body' AND (jsonb_typeof(x->'body')<>'string' OR length(x->>'body')>2000 OR x->>'body' !~ '[^[:space:]]'))
    OR (x ? 'color' AND (jsonb_typeof(x->'color')<>'string' OR x->>'color' !~ '^#[0-9a-fA-F]{6}$'))
    OR (x ? 'isActive' AND jsonb_typeof(x->'isActive')<>'boolean') THEN RAISE invalid_parameter_value; END IF;

  PERFORM app_private.lock_org_for_decision_v1(p_org);
  permissions:=public.get_my_permissions();
  FOREACH permission IN ARRAY ARRAY['chat_zalo.view',p_action] LOOP
    op:=split_part(permission,'.',2);
    IF (permissions->'__superadmin' IS DISTINCT FROM 'true'::jsonb AND permissions->'chat_zalo'->op IS DISTINCT FROM 'true'::jsonb)
      OR public.zalo_can(op,p_org) IS DISTINCT FROM true
      OR NOT EXISTS(SELECT FROM app_private.authorized_scope_v3(permission,p_org) s WHERE s.org_wide)
      OR NOT EXISTS(SELECT FROM app_private.authorize_tenant_action_v3(p_actor,p_org,permission,NULL,NULL) a WHERE a.allowed)
      THEN RAISE insufficient_privilege; END IF;
  END LOOP;

  IF creating THEN
    SELECT count(*)::integer INTO next_order FROM public.zalo_message_templates t WHERE t.organization_id=p_org;
    next_color:=coalesce(x->>'color','#0f9960');
    next_active:=coalesce((x->>'isActive')::boolean,true);
    next_title:=btrim(x->>'title');
    next_body:=x->>'body';
    label:=concat(next_title,' · ',CASE WHEN next_active THEN 'Đang dùng' ELSE 'Tắt' END);
    before_state:=NULL;
  ELSE
    SELECT t.* INTO current_row FROM public.zalo_message_templates t
      WHERE t.id=(x->>'id')::uuid AND t.organization_id=p_org AND t.zns_template_id IS NULL AND t.variables='{}'::jsonb
      FOR UPDATE NOWAIT;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
    SELECT t.xmin::text INTO ver FROM public.zalo_message_templates t WHERE t.id=current_row.id AND t.organization_id=p_org;
    next_title:=coalesce(btrim(x->>'title'),current_row.title);
    next_body:=coalesce(x->>'body',current_row.body);
    next_color:=coalesce(x->>'color',current_row.color);
    next_active:=coalesce((x->>'isActive')::boolean,current_row.is_active);
    next_order:=current_row.sort_order;
    IF nullif(btrim(next_body),'') IS NULL OR nullif(btrim(next_title),'') IS NULL
       OR next_title<>btrim(next_title) OR (next_title,next_body,next_color,next_active)
          IS NOT DISTINCT FROM (current_row.title,current_row.body,current_row.color,current_row.is_active)
       THEN RAISE invalid_parameter_value; END IF;
    before_state:=jsonb_build_object('id',current_row.id,'version',ver,'updatedAt',current_row.updated_at,'active',current_row.is_active);
    label:=concat(left(regexp_replace(current_row.title,'[[:cntrl:]]+',' ','g'),100),' · ',
      CASE WHEN current_row.is_active THEN 'Đang dùng' ELSE 'Tắt' END);
  END IF;
  IF (creating OR current_row.title IS DISTINCT FROM next_title) AND EXISTS(
    SELECT FROM public.zalo_message_templates t WHERE t.organization_id=p_org AND t.id IS DISTINCT FROM current_row.id
      AND public.hermes_name_fold_v1(t.title)=public.hermes_name_fold_v1(next_title)) THEN RAISE serialization_failure; END IF;
  IF NOT p_write THEN RETURN jsonb_build_object('before',before_state,'title',label); END IF;

  -- Preserve all omitted fields, including metadata and original display order.
  saved:=public.zalo_save_template(next_title,next_body,current_row.id,current_row.category,
    next_color,next_order,next_active,p_org);
  IF saved.id IS NULL OR (creating AND saved.user_id IS DISTINCT FROM p_actor)
    OR (NOT creating AND (saved.id IS DISTINCT FROM current_row.id OR saved.user_id IS DISTINCT FROM current_row.user_id))
    OR saved.organization_id IS DISTINCT FROM p_org OR saved.zns_template_id IS NOT NULL OR saved.variables IS DISTINCT FROM '{}'::jsonb
    OR (saved.title,saved.body,saved.category,saved.color,saved.sort_order,saved.is_active)
      IS DISTINCT FROM (next_title,next_body,current_row.category,next_color,next_order,next_active)
    THEN RAISE serialization_failure; END IF;
  RETURN jsonb_build_object('id',saved.id,'title',left(saved.title,100));
EXCEPTION WHEN lock_not_available THEN RAISE serialization_failure;
END $next_directory$;

-- The wrapper supplies the exact company, CRM and connection overlays, private
-- confirmation, a row-version CAS and replay receipts. No bank field in the
-- command, lookup result, snapshot, preview, outcome, or receipt.
CREATE OR REPLACE FUNCTION app_private.hermes_next_work_apply_v1(
  p_org uuid,p_actor uuid,p_buildings uuid[],p_action text,p_params jsonb,p_write boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public,app_private AS $next_work$
DECLARE
  x jsonb:=p_params;
  rec record;
  k text;
  label text;
  changed uuid;
  wanted boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR p_actor IS NULL OR auth.uid() IS DISTINCT FROM p_actor
    OR p_org IS NULL OR p_buildings IS NULL OR NOT coalesce(p_org=ANY(public.my_org_ids()),false)
    OR app_private.org_active_member_v1(p_org,p_actor) IS DISTINCT FROM true
    OR (public.is_super_admin() AND coalesce(p_org=ANY(public.sandbox_org_ids()),false))
    OR NOT EXISTS(SELECT FROM public.organization_memberships m WHERE m.organization_id=p_org AND m.user_id=p_actor
      AND m.status='ACTIVE' AND m.revoked_at IS NULL AND m.valid_from<=now() AND (m.valid_to IS NULL OR m.valid_to>now()))
    THEN RAISE insufficient_privilege; END IF;
  IF p_write IS NULL OR p_action IS NULL OR p_action NOT IN ('auto_debt.edit','auto_debt.delete')
    OR jsonb_typeof(x) IS DISTINCT FROM 'object' OR jsonb_typeof(x->'id') IS DISTINCT FROM 'string'
    OR (p_action='auto_debt.edit' AND (x-ARRAY['id','enabled']<>'{}' OR jsonb_typeof(x->'enabled') IS DISTINCT FROM 'boolean'))
    OR (p_action='auto_debt.delete' AND x-'id'<>'{}') THEN RAISE invalid_parameter_value; END IF;
  PERFORM app_private.lock_org_for_decision_v1(p_org);
  FOREACH k IN ARRAY ARRAY['auto_debt.view',p_action] LOOP
    IF public.can_access_org_entity('auto_debt',split_part(k,'.',2)) IS DISTINCT FROM true
      OR NOT EXISTS(SELECT FROM app_private.authorized_scope_v3(k,p_org) s WHERE s.org_wide)
      OR NOT EXISTS(SELECT FROM app_private.authorize_tenant_action_v3(p_actor,p_org,k,NULL,NULL) a WHERE a.allowed)
      THEN RAISE insufficient_privilege; END IF;
  END LOOP;
  -- No per-building configurations. Lock and project only nonsensitive fields.
  -- Require a configured account before enabling, as the web form does.
  SELECT d.id,d.is_enabled,d.created_at,d.xmin::text AS version INTO rec
    FROM public.auto_debt_config d WHERE d.id=(x->>'id')::uuid AND d.organization_id=p_org
      AND d.building_id IS NULL AND d.user_id=ANY(public.current_visible_owner_ids())
        AND app_private.org_active_member_v1(p_org,d.user_id) IS TRUE
      AND d.is_enabled IS NOT NULL AND (d.matching_rules IS NULL OR d.matching_rules='{}'::jsonb)
      AND (p_action='auto_debt.delete' OR nullif(btrim(d.bank_account),'') IS NOT NULL)
    FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  IF p_action='auto_debt.edit' THEN
    wanted:=(x->>'enabled')::boolean;
    IF wanted=rec.is_enabled THEN RAISE invalid_parameter_value; END IF;
  ELSIF rec.is_enabled THEN RAISE invalid_parameter_value; END IF;
  label:=concat('Gạch nợ · ',to_char(rec.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh','DD/MM/YYYY HH24:MI:SS'),
    ' · ',CASE WHEN rec.is_enabled THEN 'Đang bật' ELSE 'Đã tắt' END,' · ',right(rec.id::text,8));
  IF NOT p_write THEN RETURN jsonb_build_object('before',to_jsonb(rec),'title',label); END IF;
  IF p_action='auto_debt.edit' THEN
    UPDATE public.auto_debt_config d SET is_enabled=wanted
      WHERE d.id=rec.id AND d.organization_id=p_org AND d.building_id IS NULL AND d.is_enabled=rec.is_enabled RETURNING id INTO changed;
  ELSE
    DELETE FROM public.auto_debt_config d WHERE d.id=rec.id AND d.organization_id=p_org AND d.building_id IS NULL
      AND d.is_enabled IS FALSE AND (d.matching_rules IS NULL OR d.matching_rules='{}'::jsonb) RETURNING id INTO changed;
  END IF;
  IF changed IS DISTINCT FROM rec.id THEN RAISE serialization_failure; END IF;
  RETURN jsonb_build_object('id',changed,'title',label);
EXCEPTION WHEN lock_not_available THEN RAISE serialization_failure;
END $next_work$;

-- Mandatory wrapper: authenticated private invocation, organization-wide CRM
-- and connection + policy scope, cashbooks.view, action, consent, CAS, receipt.
-- Only a generated TK code may leave the database as a target.
CREATE OR REPLACE FUNCTION app_private.hermes_cashbook_target_v1(
  p_org uuid,p_actor uuid,p_action text,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public,app_private AS $target$
DECLARE
  a record;
  k text;
  mid uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR p_org IS NULL OR p_actor IS NULL
    OR p_actor IS DISTINCT FROM auth.uid() OR p_id IS NULL OR p_action IS NULL
    OR p_action NOT IN ('cashbooks.edit','cashbooks.delete')
    OR NOT coalesce(p_org=ANY(public.my_org_ids()),false)
    OR app_private.org_active_member_v1(p_org,p_actor) IS DISTINCT FROM true
    OR (public.is_super_admin() AND coalesce(p_org=ANY(public.sandbox_org_ids()),false))
    THEN RAISE insufficient_privilege; END IF;
  PERFORM app_private.lock_org_for_decision_v1(p_org);
  SELECT m.id INTO mid FROM public.organization_memberships m WHERE m.user_id=p_actor AND m.organization_id=p_org
    AND m.status='ACTIVE' AND m.revoked_at IS NULL AND m.valid_from<=now()
    AND (m.valid_to IS NULL OR m.valid_to>now()) FOR SHARE NOWAIT;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  FOREACH k IN ARRAY ARRAY['cashbooks.view',p_action] LOOP
    IF NOT EXISTS(SELECT FROM app_private.authorized_scope_v3(k,p_org) s WHERE s.org_wide)
      OR NOT EXISTS(SELECT FROM app_private.authorize_tenant_action_v3(p_actor,p_org,k,NULL,p_id) d WHERE d.allowed)
      THEN RAISE insufficient_privilege; END IF;
  END LOOP;
  SELECT b.code,b.xmin::text AS version,b.quick_default_building_id AS building_id,b.lock_date,b.is_default,
         b.initial_amount=0 AS zero_opening
    INTO a FROM public.accounts b
    WHERE b.id=p_id AND b.organization_id=p_org AND b.deleted_at IS NULL AND NOT b.is_virtual
      AND b.code COLLATE "C" ~ '^TK[0-9]{6}$'
      AND (b.user_id=p_actor OR b.id IN (SELECT app_private.my_possessed_cashbook_ids_v1())
        OR p_org IN (SELECT app_private.my_company_owner_org_ids_v1()))
      AND NOT ((public.is_admin() OR public.is_super_admin()) AND coalesce(b.user_id=ANY(public.demo_user_ids()),false))
    FOR UPDATE NOWAIT;
  IF NOT FOUND OR NOT EXISTS(SELECT FROM public.list_cashbook_visibility_v2() v WHERE v.cashbook_id=p_id
    AND CASE p_action WHEN 'cashbooks.edit' THEN v.can_manage ELSE v.can_delete END)
    THEN RAISE insufficient_privilege; END IF;
  RETURN jsonb_build_object('code',a.code,'version',a.version,'membership',mid,'building',a.building_id,
    'locked',a.lock_date IS NOT NULL,'default',a.is_default,'zero',a.zero_opening);
END $target$;



CREATE OR REPLACE FUNCTION app_private.hermes_cashbook_apply_v1(
  p_org uuid,p_actor uuid,p_buildings uuid[],p_action text,p_params jsonb,p_write boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public,app_private AS $book$
DECLARE
  target uuid;
  rec jsonb;
  result jsonb;
  label text;
  proposed text:=p_params->>'name';
BEGIN
  IF p_write IS NULL OR p_buildings IS NULL OR p_action IS NULL OR p_action NOT IN ('cashbooks.edit','cashbooks.delete')
    OR jsonb_typeof(p_params) IS DISTINCT FROM 'object' OR jsonb_typeof(p_params->'id') IS DISTINCT FROM 'string'
    OR (p_action='cashbooks.delete' AND p_params-'id'<>'{}')
    OR (p_action='cashbooks.edit' AND (p_params-ARRAY['id','name']<>'{}'
      OR jsonb_typeof(p_params->'name') IS DISTINCT FROM 'string' OR length(proposed)>80
      OR proposed COLLATE "C" !~ '^[a-zA-ZÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚÝàáâãèéêìíòóôõùúýĂăĐđĨĩŨũƠơƯưẠ-ỹ]+([ -][a-zA-ZÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚÝàáâãèéêìíòóôõùúýĂăĐđĨĩŨũƠơƯưẠ-ỹ]+)*$'))
    THEN RAISE invalid_parameter_value; END IF;
  target:=(p_params->>'id')::uuid;
  rec:=app_private.hermes_cashbook_target_v1(p_org,p_actor,p_action,target);
  label:='Sổ quỹ '||(rec->>'code');
  IF EXISTS(SELECT FROM app_private.cashbook_closure_requests r WHERE r.cashbook_id=target AND r.status='PENDING')
    THEN RAISE insufficient_privilege; END IF;
  IF p_action='cashbooks.delete' THEN
    IF rec->'default'<>'false' OR rec->'locked'<>'false' OR rec->'zero'<>'true' OR rec->>'building' IS NOT NULL
      OR app_private.evaluate_feature_route('cashbook.archive.v1',p_org) IS DISTINCT FROM 'CANONICAL'
      OR EXISTS(SELECT FROM public.income_expenses t WHERE t.account_id=target OR t.change_account_id=target OR t.rounding_account_id=target)
      OR EXISTS(SELECT FROM public.income_expense_postings t WHERE t.account_id=target)
      OR EXISTS(SELECT FROM public.income_expense_posting_lines t WHERE t.account_id=target)
      OR EXISTS(SELECT FROM public.invoice_payment_tenders t WHERE t.account_id=target OR t.change_account_id=target OR t.rounding_account_id=target)
      OR EXISTS(SELECT FROM public.cash_handovers t WHERE t.from_account_id=target OR t.to_account_id=target)
      OR EXISTS(SELECT FROM public.cashbook_reconciliations t WHERE t.account_id=target)
      OR EXISTS(SELECT FROM app_private.cashbook_closures t WHERE t.cashbook_id=target)
      OR EXISTS(SELECT FROM app_private.termination_forfeit_authorizations t WHERE t.account_id=target)
      OR EXISTS(SELECT FROM app_private.finance_execution_scopes t WHERE t.assigned_cashbook_id=target)
      OR EXISTS(SELECT FROM app_private.personal_cash_books t WHERE t.account_id=target)
      OR EXISTS(SELECT FROM app_private.building_receiving_cashbooks t WHERE t.account_id=target)
      OR EXISTS(SELECT FROM public.buildings t WHERE t.default_account_id_tk=target OR t.default_account_id_tt=target)
      OR EXISTS(SELECT FROM public.building_fee_accounts t WHERE t.default_account_id=target)
      OR EXISTS(SELECT FROM public.company_wallets t WHERE t.account_id=target)
      OR EXISTS(SELECT FROM app_private.house_pool_returns t WHERE t.account_id=target)
      THEN RAISE insufficient_privilege; END IF;
  ELSIF EXISTS(SELECT FROM public.accounts a WHERE a.id=target AND a.name=proposed)
    THEN RAISE invalid_parameter_value;
  END IF;
  IF NOT p_write THEN RETURN jsonb_build_object('title',label,'before',rec); END IF;
  IF p_action='cashbooks.edit' THEN
    -- Unlike other nulls in this RPC a null quick-default building CLEARS the
    -- existing association. Replay precisely the original id under row lock.
    result:=public.update_cashbook_metadata_v1(target,proposed,NULL,NULL,NULL,(rec->>'building')::uuid,NULL,NULL)::jsonb;
  ELSE
    result:=public.archive_cashbook_v1(target)::jsonb;
  END IF;
  IF (result->>'cashbook_id')::uuid IS DISTINCT FROM target
    OR (p_action='cashbooks.delete' AND result->'archived' IS DISTINCT FROM 'true'::jsonb)
    OR NOT EXISTS(SELECT FROM public.accounts a WHERE a.id=target AND a.organization_id=p_org
      AND CASE WHEN p_action='cashbooks.delete' THEN a.deleted_at IS NOT NULL
        ELSE a.deleted_at IS NULL AND a.name=proposed AND a.quick_default_building_id IS NOT DISTINCT FROM (rec->>'building')::uuid END)
    THEN RAISE serialization_failure; END IF;
  RETURN jsonb_build_object('id',target,'title',label);
EXCEPTION WHEN lock_not_available THEN RAISE serialization_failure;
END $book$;

-- Called only after the web step narrows the connection and policy overlays.
-- p_action is the CRM permission (deposits.edit, not deposits.reschedule).
CREATE OR REPLACE FUNCTION app_private.hermes_web_lookup_v1(
  p_org uuid,p_actor uuid,p_buildings uuid[],p_action text,p_field text,p_search text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $lookup$
DECLARE
  source_key text;
  required_keys text[];
  allowed_ids uuid[];
  hidden_owners uuid[]:='{}';
  hidden_buildings uuid[]:='{}';
  term text;
  result jsonb;
  k text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR auth.uid() IS DISTINCT FROM p_actor OR p_actor IS NULL
    OR p_org IS NULL OR p_buildings IS NULL OR NOT coalesce(p_org=ANY(public.my_org_ids()),false)
    OR (public.is_super_admin() AND p_org=ANY(public.sandbox_org_ids()))
    OR NOT EXISTS(SELECT FROM public.organization_memberships m WHERE m.organization_id=p_org AND m.user_id=p_actor
      AND m.status='ACTIVE' AND m.revoked_at IS NULL AND m.valid_from<=now() AND (m.valid_to IS NULL OR m.valid_to>now()))
    THEN RAISE insufficient_privilege; END IF;
  IF p_search IS NULL OR length(p_search)>100 OR p_search ~ '[[:cntrl:]]' THEN RAISE invalid_parameter_value; END IF;
  term:=public.hermes_name_fold_v1(p_search);
  IF coalesce(term,'')='' THEN RAISE invalid_parameter_value; END IF;

  IF p_action='chat_zalo.manage_templates' THEN
    IF p_field IS DISTINCT FROM 'id' THEN RAISE invalid_parameter_value; END IF;
    FOREACH k IN ARRAY ARRAY['chat_zalo.view',p_action] LOOP
      IF (public.get_my_permissions()->'__superadmin' IS DISTINCT FROM 'true'::jsonb
        AND public.get_my_permissions()->'chat_zalo'->split_part(k,'.',2) IS DISTINCT FROM 'true'::jsonb)
        OR public.zalo_can(split_part(k,'.',2),p_org) IS DISTINCT FROM true
        OR NOT EXISTS(SELECT FROM app_private.authorized_scope_v3(k,p_org) s WHERE s.org_wide)
        OR NOT EXISTS(SELECT FROM app_private.authorize_tenant_action_v3(p_actor,p_org,k,NULL,NULL) a WHERE a.allowed)
        THEN RAISE insufficient_privilege; END IF;
    END LOOP;
    WITH labels AS (
      SELECT t.id,left(btrim(regexp_replace(t.title,'[[:cntrl:]]+',' ','g')),130) AS title,
        t.is_active,public.hermes_name_fold_v1(t.title) AS folded
      FROM public.zalo_message_templates t WHERE t.organization_id=p_org AND t.zns_template_id IS NULL
        AND t.variables='{}'::jsonb AND btrim(t.title)<>''
    ), best AS (
      SELECT id,concat(title,' · ',CASE WHEN is_active THEN 'Đang dùng' ELSE 'Tắt' END) AS title,folded=term AS exact
      FROM labels WHERE NOT EXISTS(SELECT FROM unnest(string_to_array(term,' ')) word
        WHERE CASE WHEN word ~ '^[a-z0-9]*[0-9][a-z0-9]*$'
          THEN NOT (word=ANY(regexp_split_to_array(folded,'[^a-z0-9]+')))
          ELSE strpos(folded,word)=0 END)
      ORDER BY exact DESC,title,id LIMIT 5
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'title',title) ORDER BY exact DESC,title,id),'[]'::jsonb)
      INTO result FROM best;
    RETURN result;
  END IF;

  -- only status labels, a creation date or a configuration ID. Never match a
  -- bank identifier, including a suffix, and never expose stored rules.
  IF p_action IN ('auto_debt.edit','auto_debt.delete') THEN
    IF p_field IS DISTINCT FROM 'id' OR NOT (term IN ('gach no','tat ca','dang bat','bat','da tat','tat')
      OR p_search ~ '^[0-9]{2}/[0-9]{2}/[0-9]{4}$' OR p_search ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      OR p_search ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') THEN RAISE invalid_parameter_value; END IF;
    FOREACH k IN ARRAY ARRAY['auto_debt.view',p_action] LOOP
      IF public.can_access_org_entity('auto_debt',split_part(k,'.',2)) IS DISTINCT FROM true
        OR NOT EXISTS(SELECT FROM app_private.authorized_scope_v3(k,p_org) s WHERE s.org_wide)
        OR NOT EXISTS(SELECT FROM app_private.authorize_tenant_action_v3(p_actor,p_org,k,NULL,NULL) a WHERE a.allowed)
        THEN RAISE insufficient_privilege; END IF;
    END LOOP;
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'title',concat('Gạch nợ · ',
        to_char(r.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh','DD/MM/YYYY HH24:MI:SS'),' · ',
        CASE WHEN r.is_enabled THEN 'Đang bật' ELSE 'Đã tắt' END,' · ',right(r.id::text,8)))
        ORDER BY r.created_at DESC,r.id),'[]'::jsonb) INTO result
    FROM (SELECT d.id,d.created_at,d.is_enabled FROM public.auto_debt_config d
      WHERE d.organization_id=p_org AND d.building_id IS NULL AND d.user_id=ANY(public.current_visible_owner_ids())
        AND app_private.org_active_member_v1(p_org,d.user_id) IS TRUE
        AND d.is_enabled IS NOT NULL AND (d.matching_rules IS NULL OR d.matching_rules='{}'::jsonb)
        AND ((p_action='auto_debt.delete' AND d.is_enabled IS FALSE)
          OR (p_action='auto_debt.edit' AND nullif(btrim(d.bank_account),'') IS NOT NULL))
        AND (term IN ('gach no','tat ca') OR (term IN ('dang bat','bat') AND d.is_enabled)
          OR (term IN ('da tat','tat') AND NOT d.is_enabled) OR lower(p_search)=d.id::text
          OR p_search=to_char(d.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh','DD/MM/YYYY')
          OR p_search=to_char(d.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD'))
      ORDER BY d.created_at DESC,d.id LIMIT 5) r;
    RETURN result;
  END IF;

  source_key:=CASE
    WHEN p_field='categoryId' AND p_action IN ('materials.create','materials.edit') THEN 'materials'
    WHEN p_field='categoryId' AND p_action IN ('assets.create','assets.edit') THEN 'assets'
    WHEN p_field='jobGroupId' AND p_action IN ('task_types.create','task_types.edit') THEN 'groups'
    WHEN p_field='defaultDepartmentId' AND p_action IN ('task_types.create','task_types.edit') THEN 'departments'
    WHEN p_field='id' AND p_action IN ('deposits.edit','deposits.delete') THEN 'reservations'
    WHEN p_field='id' AND p_action IN ('areas.edit','areas.delete') THEN 'areas'
    WHEN p_field='id' AND p_action IN ('categories.edit','categories.delete') THEN 'floors'
  END;
  IF source_key IS NULL THEN RAISE invalid_parameter_value; END IF;
  required_keys:=ARRAY[p_action,split_part(p_action,'.',1)||'.view']||
    CASE WHEN source_key IN ('groups','departments') THEN ARRAY['tasks.view']
      WHEN source_key='reservations' THEN ARRAY['rooms.view','buildings.view']
      WHEN source_key='floors' THEN ARRAY['buildings.view','buildings.'||split_part(p_action,'.',2)]
      ELSE '{}'::text[] END;
  IF public.is_admin() OR public.is_super_admin() THEN
    hidden_owners:=coalesce(public.demo_user_ids(),'{}'::uuid[]);
    hidden_buildings:=coalesce(public.demo_building_ids(),'{}'::uuid[]);
  END IF;
  IF source_key IN ('floors','reservations','assets','areas') THEN
    SELECT ARRAY(SELECT b.id FROM public.buildings b WHERE b.id=ANY(p_buildings) AND b.organization_id=p_org
      AND b.deleted_at IS NULL AND b.is_virtual IS FALSE AND public.can_access_building(b.id)
      AND NOT (b.user_id=ANY(hidden_owners)) AND NOT (b.id=ANY(hidden_buildings))) INTO allowed_ids;
  END IF;
  FOREACH k IN ARRAY required_keys LOOP
    IF source_key IN ('floors','reservations','assets') AND k<>'categories.view' THEN
      SELECT ARRAY(SELECT b FROM unnest(allowed_ids) b CROSS JOIN app_private.authorized_scope_v3(k,p_org) s
        WHERE s.org_wide OR b=ANY(s.building_ids)) INTO allowed_ids;
      IF cardinality(allowed_ids)=0 THEN RAISE insufficient_privilege; END IF;
    ELSIF NOT EXISTS(SELECT FROM app_private.authorized_scope_v3(k,p_org) s WHERE s.org_wide) THEN
      RAISE insufficient_privilege;
    END IF;
  END LOOP;

  -- Fixed projections only. In particular, reservations expose no customer,
  -- amount, contact details, receipt or free-form notes.
  WITH candidates AS (
    SELECT c.id,c.name AS title FROM public.material_categories c
      WHERE source_key='materials' AND c.organization_id=p_org
    UNION ALL
    SELECT c.id,c.name FROM public.asset_categories c
      WHERE source_key='assets' AND c.organization_id=p_org
    UNION ALL
    SELECT g.id,g.name FROM public.job_groups g
      WHERE source_key='groups' AND g.organization_id=p_org
    UNION ALL
    SELECT d.id,concat_ws(' · ',d.name,d.code) FROM public.departments d
      WHERE source_key='departments' AND d.organization_id=p_org AND d.user_id=p_actor AND d.is_active
    UNION ALL
    SELECT a.id,concat_ws(' · ',a.name,a.code) FROM public.areas a
      WHERE source_key='areas' AND a.organization_id=p_org AND a.deleted_at IS NULL AND NOT (a.user_id=ANY(hidden_owners))
        AND NOT EXISTS(SELECT FROM public.area_buildings ab WHERE ab.area_id=a.id
          AND (ab.organization_id IS DISTINCT FROM p_org OR NOT coalesce(ab.building_id=ANY(allowed_ids),false)))
    UNION ALL
    SELECT f.id,concat_ws(' · ','Tòa '||coalesce(nullif(left(b.code,32),''),left(b.name,60)),'Tầng '||f.floor_number,CASE WHEN nullif(b.code,'') IS NOT NULL THEN left(b.name,60) END,f.name)
      FROM public.floors f JOIN public.buildings b ON b.id=f.building_id AND b.organization_id=p_org
      WHERE source_key='floors' AND f.organization_id=p_org AND f.building_id=ANY(allowed_ids)
    UNION ALL
    SELECT h.id,concat_ws(' · ','Tòa '||coalesce(nullif(left(b.code,32),''),left(b.name,60)),'Phòng '||left(r.name,60),CASE WHEN nullif(b.code,'') IS NOT NULL THEN left(b.name,40) END,'Giữ chỗ')
      FROM public.room_reservations h
      JOIN public.buildings b ON b.id=h.building_id AND b.organization_id=p_org
      JOIN public.rooms r ON r.id=h.room_id AND r.organization_id=p_org AND r.building_id=h.building_id AND r.deleted_at IS NULL
      WHERE source_key='reservations' AND h.organization_id=p_org AND h.building_id=ANY(allowed_ids) AND h.status='HOLD'
        AND EXISTS(SELECT FROM public.room_next_claims c WHERE c.reservation_id=h.id AND c.organization_id=p_org
          AND c.room_id=h.room_id AND c.status='LIVE')
  ), names AS (
    SELECT id,left(btrim(regexp_replace(title,'[[:cntrl:]]+',' ','g')),160) AS title FROM candidates
  ), labels AS (
    SELECT id,title,public.hermes_name_fold_v1(title) AS folded FROM names
  ), best AS (
    -- Literal search, with full alphanumeric tokens for identifiers. Searching
    -- for 101 must never offer room 1101 or 101A as the sole matching room.
    SELECT id,title,folded=term AS exact FROM labels
      WHERE NOT EXISTS(SELECT FROM unnest(string_to_array(term,' ')) word
        WHERE CASE WHEN word ~ '^[a-z0-9]*[0-9][a-z0-9]*$'
          THEN NOT (word=ANY(regexp_split_to_array(folded,'[^a-z0-9]+')))
          ELSE strpos(folded,word)=0 END)
      ORDER BY exact DESC,title,id LIMIT 5
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'title',title) ORDER BY exact DESC,title,id),'[]'::jsonb)
    INTO result FROM best;
  RETURN result;
END $lookup$;

-- Phạm vi lấy từ RPC chung tại mỗi lượt. Chỉ gọi các nhánh có tên cố định.
CREATE OR REPLACE FUNCTION app_private.hermes_web_action_step_v1(p_binding jsonb,p_action text,p_phase text,p_request_id uuid,
  p_params jsonb,p_resolved jsonb,p_expected_basis text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE
  spec jsonb:=app_private.hermes_web_catalog_v1()->p_action;
  perm text:=spec->>'id';
  area text:=split_part(perm,'.',1);
  resource text:=spec->>'scope';
  ctx jsonb;
  org uuid;
  actor uuid;
  c app_private.hermes_connections;
  pol app_private.hermes_org_policies;
  bd uuid[];
  extra text[]:='{}';
  reads text[]:=ARRAY[area||'.view'];
  key_name text;
  field jsonb;
  val jsonb;
  str text;
  current_step jsonb;
  receipt jsonb;
  answer jsonb;
  basis text;
  writing boolean;
  problem text;
  finish_binding jsonb:=p_binding;
  next_version bigint;
BEGIN
  IF spec IS NULL OR p_action IS DISTINCT FROM 'web_'||perm OR p_request_id IS NULL
    OR p_phase IS NULL OR p_phase NOT IN ('preview','apply')
    OR jsonb_typeof(p_params) IS DISTINCT FROM 'object' OR octet_length(p_params::text)>32768
    OR (p_phase='preview' AND (p_expected_basis IS NOT NULL OR p_resolved IS NOT NULL))
    OR (p_phase='apply' AND (p_resolved IS DISTINCT FROM '{}'::jsonb OR p_expected_basis IS NULL OR p_expected_basis !~ '^[a-f0-9]{64}$'))
  THEN RAISE invalid_parameter_value; END IF;

  ctx:=app_private.hermes_action_guard_v1(p_binding,p_action);
  org:=(ctx->>'organizationId')::uuid;
  actor:=(ctx->>'userId')::uuid;
  IF actor IS DISTINCT FROM auth.uid() OR actor IS NULL OR ctx->>'capability' IS DISTINCT FROM spec->>'key'
    OR ctx->>'confirm' IS DISTINCT FROM 'always' OR ctx->'privateOnly' IS DISTINCT FROM 'true'::jsonb
    OR NOT EXISTS(SELECT 1 FROM app_private.hermes_action_policies p WHERE p.action=p_action AND p.crm_permission=perm)
    THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO STRICT c FROM app_private.hermes_connections WHERE id=(ctx->>'connectionId')::uuid
    AND organization_id=org AND user_id=actor FOR SHARE;
  pol:=app_private.hermes_effective_org_policy_v1(org,c.read_capabilities,c.action_capabilities,c.scope_ids);
  SELECT ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(ctx->'buildingIds') AS x) INTO bd;

  IF public.is_super_admin() AND org=ANY(public.sandbox_org_ids()) THEN RAISE insufficient_privilege; END IF;
  IF public.is_admin() OR public.is_super_admin() THEN
    SELECT ARRAY(SELECT b.id FROM public.buildings b WHERE b.organization_id=org AND b.id=ANY(bd)
      AND NOT (b.id=ANY(coalesce(public.demo_building_ids(),'{}'::uuid[])))
      AND NOT (b.user_id=ANY(coalesce(public.demo_user_ids(),'{}'::uuid[])))) INTO bd;
  END IF;

  -- Lệnh xóa mềm dùng một số quyền cập nhật. Thay bậc giá thay cả danh sách.
  SELECT r.required_read,r.extra_action INTO STRICT reads,extra FROM app_private.hermes_web_requirements_v1(perm) r;
  IF perm='service_quotas.edit' AND p_params ? 'tiers' THEN extra:=ARRAY['service_quotas.create','service_quotas.delete']; END IF;
  IF p_params ? 'supplierId' THEN reads:=array_append(reads,'suppliers.view'); END IF;
  IF p_params ? 'quotaId' THEN reads:=array_append(reads,'service_quotas.view'); END IF;
  IF p_params ? 'roomId' THEN reads:=array_append(reads,'rooms.view'); END IF;
  IF p_params ? 'lookupField' AND area='task_types' THEN reads:=array_append(reads,'tasks.view'); END IF;
  IF area='task_types' AND (p_params ? 'jobGroupId' OR p_params ? 'defaultDepartmentId') THEN reads:=array_append(reads,'tasks.view'); END IF;

  IF (resource='organization_scope' OR reads && ARRAY['suppliers.view','service_quotas.view','categories.view']) AND NOT EXISTS (
    SELECT 1 FROM public.authorization_scopes s WHERE s.organization_id=org AND s.scope_type='ORGANIZATION'
      AND s.id=ANY(c.scope_ids) AND s.id=ANY(pol.scope_ids)
      AND s.area_id IS NULL AND s.building_id IS NULL AND s.cashbook_id IS NULL
  ) THEN RAISE insufficient_privilege; END IF;
  IF resource NOT IN ('organization_scope','building','self') OR resource IS NULL THEN RAISE insufficient_privilege; END IF;
  FOREACH key_name IN ARRAY reads LOOP
    IF NOT COALESCE(key_name=ANY(c.read_capabilities) AND key_name=ANY(pol.read_capabilities),false)
      OR NOT EXISTS (SELECT 1 FROM app_private.hermes_capabilities h WHERE h.capability=key_name AND h.mode='read' AND h.enabled)
      THEN RAISE insufficient_privilege; END IF;
  END LOOP;
  FOREACH key_name IN ARRAY extra LOOP
    -- rooms.edit thuộc Sale, không có action web tương ứng trong registry.
    IF NOT COALESCE(key_name=ANY(c.action_capabilities) AND key_name=ANY(pol.action_capabilities),false)
      OR NOT EXISTS (SELECT 1 FROM app_private.hermes_capabilities h WHERE h.capability=key_name AND h.mode='action' AND h.enabled)
      THEN RAISE insufficient_privilege; END IF;
    IF key_name='tasks.edit' THEN PERFORM app_private.hermes_action_guard_v1(p_binding,'task.update');
    ELSIF key_name<>'rooms.edit' THEN PERFORM app_private.hermes_action_guard_v1(p_binding,'web_'||key_name); END IF;
  END LOOP;
  FOREACH key_name IN ARRAY reads||extra||ARRAY[perm] LOOP
    IF resource='organization_scope' OR key_name IN ('suppliers.view','service_quotas.view','categories.view') THEN
      IF NOT EXISTS(SELECT 1 FROM app_private.authorized_scope_v3(key_name,org) s WHERE s.org_wide)
        THEN RAISE insufficient_privilege; END IF;
    ELSIF resource='building' THEN
      SELECT ARRAY(SELECT b FROM unnest(bd) b WHERE EXISTS(SELECT 1 FROM app_private.authorized_scope_v3(key_name,org) s
        WHERE s.org_wide OR b=ANY(s.building_ids))) INTO bd;
      IF cardinality(bd)=0 THEN RAISE insufficient_privilege; END IF;
    ELSIF NOT EXISTS(SELECT 1 FROM app_private.authorize_tenant_action_v3(actor,org,key_name,NULL,NULL) a WHERE a.allowed)
      THEN RAISE insufficient_privilege;
    END IF;
  END LOOP;
  IF p_params ? 'lookupField' THEN
    IF p_phase<>'preview' OR p_params-ARRAY['lookupField','search']::text[]<>'{}'
      OR jsonb_typeof(p_params->'lookupField') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p_params->'search') IS DISTINCT FROM 'string'
      OR spec->'fields'->(p_params->>'lookupField')->>0 IS DISTINCT FROM 'uuid'
      THEN RAISE invalid_parameter_value; END IF;
    RETURN jsonb_build_object('kind','matches','items',app_private.hermes_web_lookup_v1(
      org,actor,bd,perm,p_params->>'lookupField',p_params->>'search'));
  END IF;
  -- Chỉ nhận trường trong danh sách của đúng thao tác.
  IF EXISTS (SELECT FROM jsonb_object_keys(p_params) x WHERE NOT (spec->'fields' ? x)) THEN RAISE invalid_parameter_value; END IF;
  FOR key_name,field IN SELECT * FROM jsonb_each(spec->'fields') LOOP
    IF NOT (p_params ? key_name) THEN
      IF field->1='true'::jsonb THEN RAISE invalid_parameter_value; END IF;
      CONTINUE;
    END IF;
    val:=p_params->key_name;
    str:=p_params->>key_name;
    IF str IS NULL OR NOT COALESCE(CASE field->>0
      WHEN 'boolean' THEN jsonb_typeof(val)='boolean'
      WHEN 'integer' THEN jsonb_typeof(val)='number' AND str~'^[0-9]{1,16}$' AND str::numeric<=9007199254740991
      WHEN 'uuid' THEN jsonb_typeof(val)='string' AND str~*'^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      WHEN 'date' THEN jsonb_typeof(val)='string' AND str~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND to_char(str::date,'YYYY-MM-DD')=str
      WHEN 'oneOf' THEN jsonb_typeof(val)='string' AND (field->3) ? str
      WHEN 'text' THEN jsonb_typeof(val)='string' AND length(btrim(str))>0 AND length(str)<=(field->>3)::int
      ELSE false END,false) THEN RAISE invalid_parameter_value; END IF;
  END LOOP;

  -- Validate cashbook labels before durable receipt creation.
  IF perm='cashbooks.edit' AND (p_params->>'name') COLLATE "C" !~ '^[a-zA-ZÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚÝàáâãèéêìíòóôõùúýĂăĐđĨĩŨũƠơƯưẠ-ỹ]+([ -][a-zA-ZÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚÝàáâãèéêìíòóôõùúýĂăĐđĨĩŨũƠơƯưẠ-ỹ]+)*$'
    THEN RAISE invalid_parameter_value; END IF;
  IF p_phase='apply' THEN
    receipt:=app_private.hermes_action_receipt_begin_v1(p_binding,p_action,p_request_id,
      jsonb_build_object('params',p_params,'basis',p_expected_basis));
    CASE receipt->>'state'
      WHEN 'replay' THEN RETURN receipt->'result';
      WHEN 'conflict' THEN RETURN jsonb_build_object('kind','rejected','reason','request_conflict');
      WHEN 'new' THEN NULL;
      ELSE RETURN jsonb_build_object('kind','unknown');
    END CASE;
  END IF;
  BEGIN
    -- Đọc lại và khóa trạng thái đã trình cho người dùng.
    FOREACH writing IN ARRAY ARRAY[false,true] LOOP
      CASE spec->>'handler'
        WHEN 'directory' THEN current_step:=app_private.hermes_directory_apply_v1(org,actor,bd,perm,p_params,writing);
        WHEN 'operations' THEN current_step:=app_private.hermes_operations_apply_v1(org,actor,bd,perm,p_params,writing);
        WHEN 'property' THEN current_step:=app_private.hermes_property_apply_v1(org,actor,bd,perm,p_params,writing);
        WHEN 'building' THEN current_step:=app_private.hermes_building_apply_v1(org,actor,bd,perm,p_params,writing);
        WHEN 'extra' THEN current_step:=app_private.hermes_extra_apply_v1(org,actor,bd,perm,p_params,writing);
        WHEN 'more' THEN current_step:=app_private.hermes_more_apply_v1(org,actor,bd,perm,p_params,writing);
        WHEN 'forms' THEN current_step:=app_private.hermes_forms_apply_v1(org,actor,bd,perm,p_params,writing);
        WHEN 'next_tasks' THEN current_step:=app_private.hermes_next_tasks_apply_v1(org,actor,bd,perm,p_params,writing);
        WHEN 'next_directory' THEN current_step:=app_private.hermes_next_directory_apply_v1(org,actor,bd,perm,p_params,writing);
        WHEN 'next_work' THEN current_step:=app_private.hermes_next_work_apply_v1(org,actor,bd,perm,p_params,writing);
        WHEN 'cashbook' THEN current_step:=app_private.hermes_cashbook_apply_v1(org,actor,bd,perm,p_params,writing);
        ELSE RAISE invalid_parameter_value;
      END CASE;
      IF NOT writing THEN
        IF current_step->>'title' IS NULL OR NOT (current_step ? 'before') THEN RAISE invalid_parameter_value; END IF;
        basis:=encode(sha256(convert_to(jsonb_build_array(org,actor,c.id,ctx->'membershipId',p_action,p_request_id,p_params,current_step)::text,'UTF8')),'hex');
        IF p_phase='preview' THEN
          RETURN jsonb_build_object('kind','preview','basis',basis,'resolved','{}'::jsonb,'confirm','required',
            'preview',jsonb_build_object('title',spec->>'title','target',current_step->>'title','params',p_params));
        END IF;
        IF p_expected_basis IS DISTINCT FROM basis THEN RAISE EXCEPTION 'web_state_changed' USING ERRCODE='PZ001'; END IF;
      ELSE
        IF current_step->>'id' IS NULL THEN RAISE invalid_parameter_value; END IF;
        IF perm='buildings.create' THEN
          -- z90_sinh_authorization_scope generates a single BUILDING scope.
          -- Its insert bumps the org version. The guard already locked the org.
          -- Require that exact transition and a scope created with this building.
          next_version:=(p_binding->>'expectedAuthorizationVersion')::bigint+1;
          IF next_version IS NULL OR NOT EXISTS (
            SELECT FROM public.organizations o JOIN public.buildings b ON b.organization_id=o.id
            JOIN public.authorization_scopes s ON s.organization_id=o.id AND s.building_id=b.id
            WHERE o.id=org AND o.authorization_version=next_version
              AND b.id=(current_step->>'id')::uuid AND s.scope_type='BUILDING'
              AND s.area_id IS NULL AND s.cashbook_id IS NULL AND s.xmin=b.xmin
          ) THEN RAISE EXCEPTION 'web_state_changed' USING ERRCODE='PZ001'; END IF;
          finish_binding:=jsonb_set(p_binding,'{expectedAuthorizationVersion}',to_jsonb(next_version),false);
        END IF;
        answer:=jsonb_build_object('kind','applied','link',spec->>'link','result',jsonb_build_object('id',current_step->'id'));
      END IF;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    -- Contention and a changed binding must roll back even the pending receipt.
    IF SQLSTATE IN ('40001','40P01','55P03','PT409') THEN RAISE; END IF;
    GET STACKED DIAGNOSTICS problem=CONSTRAINT_NAME;
    answer:=jsonb_build_object('kind','rejected','reason',CASE WHEN SQLSTATE='PZ001' THEN 'state_changed'
      ELSE app_private.hermes_action_reason_v1(SQLSTATE,SQLERRM,NULLIF(problem,'')) END);
    IF p_phase='preview' THEN RETURN answer; END IF;
    RETURN app_private.hermes_action_receipt_finish_v1(p_binding,p_action,p_request_id,answer,SQLSTATE,NULL);
  END;
  RETURN app_private.hermes_action_receipt_finish_v1(finish_binding,p_action,p_request_id,answer);
END $fn$;

CREATE OR REPLACE FUNCTION public.hermes_web_action_v1(p_binding jsonb,p_action text,p_phase text,p_request_id uuid,p_params jsonb,
  p_resolved jsonb DEFAULT NULL,p_expected_basis text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public
BEGIN ATOMIC
  SELECT app_private.hermes_web_action_step_v1(p_binding,p_action,p_phase,p_request_id,p_params,p_resolved,p_expected_basis);
END;

ALTER FUNCTION app_private.hermes_cashbook_target_v1(uuid,uuid,text,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_cashbook_target_v1(uuid,uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
ALTER FUNCTION app_private.hermes_web_catalog_v1() OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_web_catalog_v1() FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
ALTER FUNCTION app_private.hermes_web_lookup_v1(uuid,uuid,uuid[],text,text,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_web_lookup_v1(uuid,uuid,uuid[],text,text,text) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
ALTER FUNCTION app_private.hermes_directory_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_directory_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
ALTER FUNCTION app_private.hermes_operations_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_operations_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
ALTER FUNCTION app_private.hermes_property_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_property_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
ALTER FUNCTION app_private.hermes_building_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_building_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
ALTER FUNCTION app_private.hermes_extra_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_extra_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
ALTER FUNCTION app_private.hermes_more_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_more_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
ALTER FUNCTION app_private.hermes_forms_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_forms_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
ALTER FUNCTION app_private.hermes_next_tasks_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_next_tasks_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
ALTER FUNCTION app_private.hermes_next_directory_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_next_directory_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
ALTER FUNCTION app_private.hermes_next_work_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_next_work_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
ALTER FUNCTION app_private.hermes_cashbook_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_cashbook_apply_v1(uuid,uuid,uuid[],text,jsonb,boolean) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
ALTER FUNCTION app_private.hermes_web_action_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_web_action_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION app_private.hermes_web_action_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text) TO authenticated;
ALTER FUNCTION public.hermes_web_action_v1(jsonb,text,text,uuid,jsonb,jsonb,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.hermes_web_action_v1(jsonb,text,text,uuid,jsonb,jsonb,text) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION public.hermes_web_action_v1(jsonb,text,text,uuid,jsonb,jsonb,text) TO authenticated;

CREATE OR REPLACE FUNCTION app_private.hermes_forms_read_v1(p_binding jsonb,p_permission text,p_search text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog AS $read_forms$
DECLARE
  c app_private.hermes_connections;
  bound jsonb;
  pol app_private.hermes_org_policies;
  ctx jsonb;
  actor uuid := auth.uid();
  org uuid;
  bid uuid;
  day_vn date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  required_keys text[] := ARRAY[p_permission];
  k text;
  state jsonb;
  rows_found jsonb;
  term text := btrim(p_search);
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR actor IS NULL OR app_private.is_actor_offboarded_v1() IS DISTINCT FROM false
  THEN RAISE insufficient_privilege; END IF;
  IF p_permission IS NULL OR p_permission NOT IN ('templates.view','settings.view','sale_phong.view','areas.view',
       'dashboard.view','dashboard.view_finance','thu_tien.report','auto_debt.view','users.view','sale_phong.view_analytics')
     OR p_search IS NULL OR length(p_search)>100 OR p_search ~ '[[:cntrl:]]'
     OR (p_permission IN ('settings.view','sale_phong.view','auto_debt.view','sale_phong.view_analytics') AND p_search<>'')
     THEN RAISE invalid_parameter_value; END IF;
  IF p_permission='users.view' AND (length(p_search)>80 OR p_search COLLATE "C" ~ '[^A-Za-zÀ-ÖØ-öø-ÿĂăĐđĨĩŨũƠơƯưẠ-ỹ ''-]')
    THEN RAISE invalid_parameter_value; END IF;
  IF p_permission='sale_phong.view_analytics' THEN
    required_keys:=required_keys||ARRAY['sale_phong.view'];
  ELSIF p_permission IN ('dashboard.view','dashboard.view_finance','thu_tien.report') THEN
    IF p_search !~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' THEN RAISE invalid_parameter_value; END IF;
    bid:=p_search::uuid;
    required_keys:=required_keys||CASE p_permission
      WHEN 'dashboard.view' THEN ARRAY['buildings.view','rooms.view','contracts.view']
      WHEN 'dashboard.view_finance' THEN ARRAY['dashboard.view','buildings.view','invoices.view']
      ELSE ARRAY['buildings.view','thu_tien.view','invoices.view'] END;
  END IF;
  -- Same live identity, session, membership and policy version checks as the action plane.
  bound:=app_private.hermes_action_binding_v1(p_binding);
  org:=(bound->>'organizationId')::uuid;
  IF org IS NULL OR bound->>'userId' IS DISTINCT FROM actor::text
     OR bound->>'connectionId' IS DISTINCT FROM p_binding->>'connectionId'
     OR bound->'policyEnabled' IS DISTINCT FROM 'true'::jsonb
     OR NOT coalesce(org=ANY(public.my_org_ids()),false) OR app_private.org_active_member_v1(org,actor) IS DISTINCT FROM true
     OR (public.is_super_admin() AND coalesce(org=ANY(public.sandbox_org_ids()),false)) THEN
    RAISE insufficient_privilege;
  END IF;
  PERFORM app_private.lock_org_for_decision_v1(org);
  SELECT * INTO c FROM app_private.hermes_connections WHERE id=(bound->>'connectionId')::uuid
    AND organization_id=org AND user_id=actor FOR SHARE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  ctx:=public.hermes_connection_context_v11(c.id);
  pol:=app_private.hermes_effective_org_policy_v1(org,c.read_capabilities,c.action_capabilities,c.scope_ids);
  IF ctx->>'id' IS DISTINCT FROM c.id::text OR ctx->>'state' IS DISTINCT FROM 'active'
     OR ctx->>'userId' IS DISTINCT FROM actor::text OR ctx->>'organizationId' IS DISTINCT FROM org::text
     OR ctx->>'epoch' IS DISTINCT FROM c.epoch::text OR ctx->>'policyVersion' IS DISTINCT FROM pol.version::text
     OR c.id::text IS DISTINCT FROM p_binding->>'connectionId' OR c.epoch::text IS DISTINCT FROM p_binding->>'expectedEpoch'
     OR ctx->>'membershipId' IS DISTINCT FROM p_binding->>'expectedMembershipId'
     OR ctx->>'authorizationVersion' IS DISTINCT FROM p_binding->>'expectedAuthorizationVersion'
     OR pol.version::text IS DISTINCT FROM p_binding->>'expectedPolicyVersion' THEN
    RAISE EXCEPTION 'hermes_domain_context_changed' USING ERRCODE='PT409';
  END IF;
  IF pol.enabled IS DISTINCT FROM true
     OR NOT EXISTS(SELECT FROM public.authorization_scopes s WHERE s.organization_id=org AND s.scope_type='ORGANIZATION'
        AND s.id=ANY(c.scope_ids) AND s.id=ANY(pol.scope_ids)
        AND s.building_id IS NULL AND s.area_id IS NULL AND s.cashbook_id IS NULL)
    THEN RAISE insufficient_privilege; END IF;
  FOREACH k IN ARRAY required_keys LOOP
    IF NOT coalesce(k=ANY(c.read_capabilities) AND k=ANY(pol.read_capabilities) AND (ctx#>'{effective,read}') ? k,false)
       OR NOT EXISTS(SELECT FROM app_private.hermes_capabilities h WHERE h.capability=k AND h.enabled AND h.mode='read')
       OR NOT EXISTS(SELECT FROM app_private.authorized_scope_v3(k,org) s WHERE s.org_wide)
       OR NOT EXISTS(SELECT FROM app_private.authorize_tenant_action_v3(actor,org,k,
             CASE WHEN k NOT IN ('dashboard.view','dashboard.view_finance') THEN bid END,NULL) a WHERE a.allowed)
      THEN RAISE insufficient_privilege; END IF;
  END LOOP;
  IF bid IS NOT NULL AND NOT EXISTS(SELECT FROM public.buildings b WHERE b.id=bid AND b.organization_id=org
       AND b.deleted_at IS NULL AND public.can_access_building(b.id)
       AND NOT (public.is_super_admin() AND b.id=ANY(public.demo_building_ids())))
    THEN RAISE insufficient_privilege; END IF;

  IF p_permission='users.view' THEN
    -- The web RPC chooses its own admin organization. Never use another
    -- membership's directory or fall back to an e-mail/handle for a name.
    IF app_private.current_admin_org_v1() IS DISTINCT FROM org THEN RAISE insufficient_privilege; END IF;
    state:=public.list_organization_members_v1();
    IF state->>'organizationId' IS DISTINCT FROM org::text OR jsonb_typeof(state->'members') IS DISTINCT FROM 'array'
      THEN RAISE insufficient_privilege; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('membershipId',s.id,'name',s.name)
        ORDER BY lower(s.name),s.id),'[]'::jsonb) INTO rows_found
    FROM (
      SELECT m.id,r.item->>'fullName' AS name
      FROM jsonb_array_elements(state->'members') r(item)
      JOIN public.organization_memberships m ON m.id=(r.item->>'membershipId')::uuid AND m.organization_id=org
        AND m.user_id=(r.item->>'userId')::uuid AND m.status='ACTIVE'
      WHERE r.item->>'status'='ACTIVE' AND app_private.org_active_member_v1(org,m.user_id)
        AND (m.valid_from IS NULL OR m.valid_from<=now()) AND (m.valid_to IS NULL OR m.valid_to>now())
        AND NOT ((public.is_admin() OR public.is_super_admin()) AND m.user_id=ANY(public.demo_user_ids()))
        AND jsonb_typeof(r.item->'fullName')='string' AND length(r.item->>'fullName') BETWEEN 3 AND 80
        AND (r.item->>'fullName') COLLATE "C" ~ '^[A-Za-zÀ-ÖØ-öø-ÿĂăĐđĨĩŨũƠơƯưẠ-ỹ]+([ ''-][A-Za-zÀ-ÖØ-öø-ÿĂăĐđĨĩŨũƠơƯưẠ-ỹ]+)+$'
        AND (term='' OR strpos(lower(r.item->>'fullName'),lower(term))>0)
      ORDER BY lower(r.item->>'fullName'),m.id LIMIT 20
    ) s;
    RETURN jsonb_build_object('organizationId',org,'permission',p_permission,'items',rows_found);
  ELSIF p_permission='sale_phong.view_analytics' THEN
    -- Only additive event counts from the CRM RPC. A session can touch many
    -- buildings or links, so do not expose session totals or per-building slices.
    -- Materialize the eligible tokens and the scope check in the same snapshot.
    WITH links AS MATERIALIZED (
      SELECT DISTINCT e.token FROM public.public_room_events e
       WHERE e.organization_id=org AND e.created_at >= ((day_vn-6)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
         AND e.created_at < ((day_vn+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
       LIMIT 51
    ), checked AS MATERIALIZED (
      SELECT l.token FROM links l JOIN public.public_room_share_tokens t ON t.token=l.token AND t.organization_id=org
       WHERE (SELECT count(*) FROM links)<=50
         AND app_private.pra_can_view_analytics_v1(t.owner_id)
         AND app_private.org_active_member_v1(org,t.owner_id)
         AND NOT ((public.is_admin() OR public.is_super_admin()) AND t.owner_id=ANY(public.demo_user_ids()))
         AND NOT EXISTS (SELECT FROM public.public_room_events other WHERE other.token=l.token
           AND other.created_at >= ((day_vn-6)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
           AND other.created_at < ((day_vn+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
           AND (other.organization_id IS DISTINCT FROM org OR other.owner_id IS DISTINCT FROM t.owner_id))
    ), summaries AS MATERIALIZED (
      SELECT p.room_opens,p.impressions,p.contact_clicks,p.favorites,p.deposit_dialogs
       FROM checked l CROSS JOIN LATERAL public.pra_summary(day_vn-6,day_vn,l.token,NULL::uuid[],false) p
    )
    SELECT CASE WHEN count(*)=(SELECT count(*) FROM links)
      THEN jsonb_build_array(jsonb_build_object('fromDate',day_vn-6,'toDate',day_vn,
        'roomOpens',coalesce(sum(room_opens),0),'impressions',coalesce(sum(impressions),0),
        'contactClicks',coalesce(sum(contact_clicks),0),'favorites',coalesce(sum(favorites),0),
        'depositDialogs',coalesce(sum(deposit_dialogs),0))) END INTO rows_found FROM summaries;
    IF rows_found IS NULL THEN RAISE insufficient_privilege; END IF;
    RETURN jsonb_build_object('organizationId',org,'permission',p_permission,'items',rows_found);
  END IF;

  -- Report queries must run as the authenticated caller in the public invoker.
  IF p_permission NOT IN ('templates.view','settings.view','sale_phong.view') THEN
    RETURN jsonb_build_object('organizationId',org,'permission',p_permission,'items','[]'::jsonb);
  END IF;
  IF p_permission='templates.view' THEN
    IF public.can_access_org_entity('templates','view') IS DISTINCT FROM true THEN RAISE insufficient_privilege; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id',d.id,'code',left(regexp_replace(d.code,'[[:cntrl:]]+',' ','g'),50),
      'name',left(regexp_replace(d.name,'[[:cntrl:]]+',' ','g'),120),
      'type',d.type,'isDefault',coalesce(d.is_default,false)) ORDER BY d.created_at DESC,d.id),'[]'::jsonb)
      INTO rows_found
      FROM (SELECT t.id,t.name,t.code,t.type,t.created_at,t.is_default FROM public.document_templates t
        WHERE t.organization_id=org AND t.deleted_at IS NULL
          AND t.type IN ('deposit_contract','lease_contract','handover_report','invoice','receipt','other')
          AND NOT ((public.is_admin() OR public.is_super_admin()) AND t.user_id=ANY(public.demo_user_ids()))
          AND (term='' OR strpos(lower(t.name),lower(term))>0 OR lower(t.code)=lower(term))
        ORDER BY t.created_at DESC,t.id LIMIT 20) d;
  ELSIF p_permission='settings.view' THEN
    IF EXISTS (SELECT FROM public.settings s WHERE s.user_id=actor AND s.key='contract_show_expiring_status'
        AND s.organization_id IS DISTINCT FROM org) THEN RAISE insufficient_privilege; END IF;
    SELECT s.value INTO state FROM public.settings s WHERE s.user_id=actor AND s.organization_id=org
      AND s.key='contract_show_expiring_status';
    IF FOUND AND jsonb_typeof(state) IS DISTINCT FROM 'boolean' THEN RAISE invalid_parameter_value; END IF;
    rows_found:=jsonb_build_array(jsonb_build_object('stored',state IS NOT NULL,
      'showExpiringContracts',coalesce(state,'true'::jsonb)));
  ELSE
    state:=public.get_public_room_settings_v1(org);
    IF state->>'organization_id' IS DISTINCT FROM org::text OR state->>'owner_id' IS NULL
       OR ((public.is_admin() OR public.is_super_admin()) AND (state->>'owner_id')::uuid=ANY(public.demo_user_ids()))
       OR EXISTS (SELECT FROM public.public_room_settings s WHERE s.owner_id=(state->>'owner_id')::uuid AND s.organization_id IS DISTINCT FROM org)
       OR jsonb_typeof(state->'soon_days') IS DISTINCT FROM 'number'
       OR (state->>'soon_days') !~ '^[0-9]{1,3}$' OR (state->>'soon_days')::integer>365
       OR jsonb_typeof(state->'exists') IS DISTINCT FROM 'boolean' THEN RAISE insufficient_privilege; END IF;
    rows_found:=jsonb_build_array(jsonb_build_object('stored',state->'exists','soonDays',state->'soon_days'));
  END IF;
  RETURN jsonb_build_object('organizationId',org,'permission',p_permission,'items',rows_found);
END;
$read_forms$;
CREATE OR REPLACE FUNCTION public.hermes_web_read_v1(p_binding jsonb,p_permission text,p_search text)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public
BEGIN ATOMIC
  WITH checked AS MATERIALIZED (
    SELECT app_private.hermes_forms_read_v1(p_binding,p_permission,p_search) AS context
  ), target AS MATERIALIZED (
    SELECT b.id FROM checked c JOIN public.buildings b ON b.organization_id=(c.context->>'organizationId')::uuid
    WHERE b.id::text=p_search AND b.deleted_at IS NULL AND p_permission IN ('dashboard.view','dashboard.view_finance','thu_tien.report')
  ), summary AS MATERIALIZED (
    SELECT t.id,public.get_dashboard_summary(t.id) AS data FROM target t
    WHERE p_permission IN ('dashboard.view','dashboard.view_finance')
  ), rounding AS MATERIALIZED (
    SELECT t.id,m.month_key,public.get_invoice_rounding_report_v1(m.month_key,NULL,t.id,0,1) AS data
    FROM target t CROSS JOIN (SELECT to_char(now() AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM') AS month_key) m
    WHERE p_permission='thu_tien.report'
  )
  SELECT CASE p_permission
    WHEN 'dashboard.view' THEN jsonb_set(c.context,'{items}',coalesce((
      SELECT jsonb_build_array(jsonb_build_object('buildingId',d.id,'totalRooms',d.data->'total_rooms',
        'occupiedRooms',d.data->'occupied_rooms','reservedRooms',d.data->'reserved_rooms',
        'expiringContracts30d',d.data->'contracts_expiring_soon')) FROM summary d),'[]'::jsonb))
    WHEN 'dashboard.view_finance' THEN jsonb_set(c.context,'{items}',coalesce((
      SELECT jsonb_build_array(jsonb_build_object('buildingId',d.id,'month',to_char(now() AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM'),
        'revenueThisMonth',d.data->'revenue_this_month','totalDebt',d.data->'total_debt')) FROM summary d),'[]'::jsonb))
    WHEN 'thu_tien.report' THEN jsonb_set(c.context,'{items}',coalesce((
      SELECT jsonb_build_array(jsonb_build_object('buildingId',r.id,'month',r.month_key,
        'invoiceCount',r.data->'invoice_count','roundingAmount',r.data->'total_amount',
        'roundingCount',r.data->'total_count')) FROM rounding r),'[]'::jsonb))
    WHEN 'auto_debt.view' THEN jsonb_set(c.context,'{items}',(
      SELECT jsonb_build_array(jsonb_build_object('total',count(*),'enabled',count(*) FILTER (WHERE d.is_enabled)))
      FROM public.auto_debt_config d WHERE d.organization_id=(c.context->>'organizationId')::uuid
        AND (d.building_id IS NULL OR EXISTS(SELECT FROM public.buildings b
          WHERE b.id=d.building_id AND b.organization_id=d.organization_id AND b.deleted_at IS NULL))))
    WHEN 'areas.view' THEN jsonb_set(c.context,'{items}',(
      SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'name',left(regexp_replace(a.name,'[[:cntrl:]]+',' ','g'),120),
         'status',a.status) ORDER BY a.created_at DESC,a.id),'[]'::jsonb)
      FROM (SELECT a.id,a.name,a.status,a.created_at FROM public.areas a
        WHERE a.organization_id=(c.context->>'organizationId')::uuid AND a.deleted_at IS NULL
        AND (btrim(p_search)='' OR strpos(lower(a.name),lower(btrim(p_search)))>0)
        ORDER BY a.created_at DESC,a.id LIMIT 20) a))
    ELSE c.context END FROM checked c;
END;

ALTER FUNCTION app_private.hermes_forms_read_v1(jsonb,text,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_forms_read_v1(jsonb,text,text) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION app_private.hermes_forms_read_v1(jsonb,text,text) TO authenticated;
ALTER FUNCTION public.hermes_web_read_v1(jsonb,text,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.hermes_web_read_v1(jsonb,text,text) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION public.hermes_web_read_v1(jsonb,text,text) TO authenticated;

-- Mandatory page dependencies. Optional links and price tier replacements
-- are checked by the write step once the actual fields are known.
CREATE OR REPLACE FUNCTION app_private.hermes_web_requirements_v1(p_permission text)
RETURNS TABLE(required_read text[],extra_action text[])
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $req$
DECLARE
  page_name text:=split_part(p_permission,'.',1);
  operation text:=split_part(p_permission,'.',2);
BEGIN
  required_read:=ARRAY[page_name||'.view'];
  extra_action:='{}';
  IF p_permission IN ('templates.delete','materials.delete','vehicles.delete','assets.delete','services.delete','service_quotas.delete',
      'leads.delete','meters.delete','areas.delete','leads.convert','buildings.delete','rooms.delete','meter_readings.delete') THEN
    extra_action:=array_append(extra_action,page_name||'.edit');
  END IF;
  IF page_name='categories' THEN
    extra_action:=array_append(extra_action,'buildings.'||operation);
    required_read:=array_append(required_read,'buildings.view');
  END IF;
  IF p_permission IN ('assets.move','assets.maintain') THEN extra_action:=array_append(extra_action,'assets.create'); END IF;
  IF p_permission IN ('categories.delete','buildings.delete','assets.move') THEN required_read:=array_append(required_read,'rooms.view'); END IF;
  IF p_permission IN ('rooms.create','rooms.delete') THEN required_read:=array_append(required_read,'buildings.view'); END IF;
  IF p_permission IN ('deposits.edit','deposits.delete') THEN required_read:=required_read||ARRAY['rooms.view','buildings.view']; END IF;
  IF p_permission='leads.convert' THEN required_read:=required_read||ARRAY['income_expenses.view','deposits.view']; END IF;
  IF p_permission='task_types.create' THEN required_read:=array_append(required_read,'tasks.view'); END IF;
  IF p_permission='meters.create' THEN required_read:=required_read||ARRAY['rooms.view','services.view']; END IF;
  IF p_permission='contracts.handover' THEN
    required_read:=required_read||ARRAY['assets.view','rooms.view','buildings.view'];
    extra_action:=ARRAY['assets.create'];
  ELSIF p_permission='tasks.approve' THEN
    required_read:=array_append(required_read,'buildings.view');
    extra_action:=ARRAY['tasks.edit'];
  END IF;
  RETURN NEXT;
END $req$;
ALTER FUNCTION app_private.hermes_web_requirements_v1(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_web_requirements_v1(text) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;

-- Keep all v10 projections, including existing Sale handling for deposits.edit.
CREATE OR REPLACE FUNCTION app_private.hermes_web_options_v1(base jsonb,kind text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE
  org uuid:=(base->>'organizationId')::uuid;
  path text[];
  read_path text[];
  reads text[];
  writes text[];
  policy app_private.hermes_org_policies;
  caps jsonb;
  item record;
  required_key text;
  required_keys text[];
  common_ids uuid[];
  scope_ids uuid[];
  offered uuid[]:='{}';
  extra jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR auth.uid() IS NULL
    OR auth.uid()::text IS DISTINCT FROM base->>'userId' OR org IS NULL THEN
    RAISE EXCEPTION 'hermes_not_permitted' USING ERRCODE='42501';
  END IF;
  IF kind='org' THEN
    -- An administrator may configure a disabled policy. Only list registered
    -- choices here, without changing the stored policy or the administrator's rights.
    PERFORM app_private.require_perm_v1(org,'users.edit','quản lý quyền trợ lý Hermes');
    path:=ARRAY['choices','action'];
  ELSIF kind IN ('connection','context') THEN
    IF kind='connection' AND base->'enabled' IS DISTINCT FROM 'true'::jsonb THEN RETURN base; END IF;
    caps:=public.hermes_action_capabilities_v1(org);
    policy:=app_private.hermes_effective_org_policy_v1(org,NULL,NULL,NULL);
    IF caps->>'membershipId' IS DISTINCT FROM base->>'membershipId'
      OR caps->>'authorizationVersion' IS DISTINCT FROM base->>'authorizationVersion'
      OR caps->>'policyVersion' IS DISTINCT FROM base->>'policyVersion'
      OR policy.version::text IS DISTINCT FROM base->>'policyVersion' THEN
      RAISE EXCEPTION 'hermes_context_changed' USING ERRCODE='PT409';
    END IF;
    IF policy.enabled IS NOT TRUE THEN RETURN base; END IF;
    path:=CASE WHEN kind='context' THEN ARRAY['effective','action'] ELSE ARRAY['action'] END;
  ELSE
    RAISE EXCEPTION 'hermes_action_invalid' USING ERRCODE='22023';
  END IF;

  read_path:=array_replace(path,'action','read');
  -- Organization-wide read options missing from v10. Do not reuse an offer
  -- for a different key whose authorization or connection ceiling is narrower.
  FOREACH required_key IN ARRAY ARRAY['areas.view','templates.view','settings.view','sale_phong.view','dashboard.view','dashboard.view_finance','thu_tien.report','auto_debt.view','users.view','sale_phong.view_analytics'] LOOP
    IF NOT EXISTS(SELECT FROM app_private.hermes_capabilities c WHERE c.capability=required_key AND c.mode='read' AND c.enabled)
      THEN CONTINUE; END IF;
    IF kind<>'org' THEN
      IF NOT coalesce(required_key=ANY(policy.read_capabilities),false)
        OR (kind='context' AND NOT coalesce((base#>'{restrictions,read}') ? required_key
            AND (base#>'{companyCeilings,read}') ? required_key,false))
        OR NOT EXISTS(SELECT FROM app_private.authorized_scope_v3(required_key,org) s WHERE s.org_wide)
        THEN CONTINUE; END IF;
      SELECT ARRAY(SELECT s.id FROM public.authorization_scopes s WHERE s.organization_id=org
        AND s.id=ANY(policy.scope_ids) AND (kind<>'context' OR (base->'scopeIds') ? s.id::text)
        AND s.scope_type='ORGANIZATION' AND s.cashbook_id IS NULL AND s.area_id IS NULL AND s.building_id IS NULL)
        INTO scope_ids;
      IF cardinality(scope_ids)=0 THEN CONTINUE; END IF;
      IF kind='connection' THEN offered:=offered||scope_ids; END IF;
    END IF;
    IF NOT ((base#>read_path) ? required_key) THEN
      base:=jsonb_set(base,read_path,(base#>read_path)||to_jsonb(required_key),false);
    END IF;
  END LOOP;

  <<actions>>
  FOR item IN
    SELECT p.capability AS id,p.crm_permission AS crm,w.value->>'scope' AS mode
    FROM jsonb_each(app_private.hermes_web_catalog_v1()) w
    JOIN app_private.hermes_action_policies p ON p.action=w.key AND p.crm_permission=w.value->>'id'
    JOIN app_private.hermes_capabilities c ON c.capability=p.capability AND c.mode='action' AND c.enabled
    WHERE p.capability=CASE p.crm_permission WHEN 'deposits.edit' THEN 'deposits.reschedule' ELSE p.crm_permission END
      AND w.value->>'scope' IN ('building','organization_scope','self')
    ORDER BY p.capability
  LOOP
    IF kind<>'org' THEN
      IF item.crm='tasks.approve' AND (app_private.ie_actor_is_company_owner_v1(org,auth.uid()) IS DISTINCT FROM true
        OR app_private.org_work_flag_v1(org,'postpone') IS DISTINCT FROM true) THEN CONTINUE; END IF;
      SELECT r.required_read,array_prepend(item.id,r.extra_action) INTO reads,writes
        FROM app_private.hermes_web_requirements_v1(item.crm) r;
      IF NOT coalesce((base#>read_path) ?& reads AND reads<@policy.read_capabilities AND writes<@policy.action_capabilities,false)
        OR EXISTS(SELECT FROM unnest(reads) k WHERE NOT EXISTS(
          SELECT FROM app_private.hermes_capabilities c WHERE c.capability=k AND c.mode='read' AND c.enabled))
        -- rooms.edit belongs to the Sale v10 projection, not the generic action registry.
        OR ('rooms.edit'=ANY(writes) AND (NOT coalesce((base#>path) ? 'rooms.edit',false)
          OR NOT EXISTS(SELECT FROM app_private.hermes_capabilities c WHERE c.capability='rooms.edit' AND c.mode='action' AND c.enabled)))
        OR EXISTS(SELECT FROM unnest(writes) k WHERE k<>'rooms.edit' AND caps->'permissions'->k->'allowed' IS DISTINCT FROM 'true'::jsonb)
        OR (kind='context' AND NOT coalesce((base#>'{restrictions,read}') ?& reads AND (base#>'{companyCeilings,read}') ?& reads
          AND (base#>'{restrictions,action}') ?& writes AND (base#>'{companyCeilings,action}') ?& writes,false)) THEN CONTINUE; END IF;

      -- The capability already intersects the main action with buildings.view.
      -- Intersect remaining CRM permissions on those same buildings.
      required_keys:=reads||array_remove(writes,item.id);
      IF item.mode='building' THEN
        SELECT ARRAY(SELECT b.id FROM public.buildings b WHERE b.organization_id=org AND b.deleted_at IS NULL
          AND (caps->'permissions'->item.id->'buildingIds') ? b.id::text) INTO common_ids;
        FOREACH required_key IN ARRAY required_keys LOOP
          IF required_key='categories.view' AND NOT EXISTS(
            SELECT FROM app_private.authorized_scope_v3(required_key,org) s WHERE s.org_wide) THEN CONTINUE actions; END IF;
          SELECT ARRAY(SELECT id FROM unnest(common_ids) id CROSS JOIN app_private.authorized_scope_v3(required_key,org) s
            WHERE s.org_wide OR id=ANY(s.building_ids)) INTO common_ids;
          IF cardinality(common_ids)=0 THEN CONTINUE actions; END IF;
        END LOOP;
      ELSIF item.mode='organization_scope' THEN
        IF EXISTS(SELECT FROM unnest(array_append(required_keys,item.crm)) k
          WHERE NOT EXISTS(SELECT FROM app_private.authorized_scope_v3(k,org) s WHERE s.org_wide)) THEN CONTINUE; END IF;
        common_ids:='{}';
      ELSE
        -- A notification belonging to the caller needs no building overlay.
        IF EXISTS(SELECT FROM unnest(array_append(required_keys,item.crm)) k
          WHERE NOT EXISTS(SELECT FROM app_private.authorize_tenant_action_v3(auth.uid(),org,k,NULL,NULL) a WHERE a.allowed)) THEN CONTINUE; END IF;
      END IF;

      IF item.mode<>'self' THEN
        SELECT ARRAY(SELECT s.id FROM public.authorization_scopes s
          WHERE s.organization_id=org AND s.id=ANY(policy.scope_ids) AND s.cashbook_id IS NULL
            AND (kind<>'context' OR (base->'scopeIds') ? s.id::text)
            AND (NOT ('categories.view'=ANY(reads)) OR s.scope_type='ORGANIZATION')
            AND ((s.scope_type='ORGANIZATION' AND s.area_id IS NULL AND s.building_id IS NULL)
              OR (item.mode='building' AND s.scope_type='BUILDING' AND s.area_id IS NULL AND s.building_id=ANY(common_ids))
              OR (item.mode='building' AND s.scope_type='AREA' AND s.building_id IS NULL AND EXISTS(
                SELECT FROM public.areas a JOIN public.area_buildings ab ON ab.organization_id=a.organization_id AND ab.area_id=a.id
                WHERE a.organization_id=org AND a.id=s.area_id AND a.deleted_at IS NULL AND ab.building_id=ANY(common_ids)))))
          INTO scope_ids;
        IF cardinality(scope_ids)=0 THEN CONTINUE; END IF;
        IF kind='connection' THEN offered:=offered||scope_ids; END IF;
      END IF;
    END IF;
    IF NOT ((base#>path) ? item.id) THEN base:=jsonb_set(base,path,(base#>path)||to_jsonb(item.id),false); END IF;
  END LOOP actions;

  IF kind='connection' AND cardinality(offered)>0 THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('scopeId',s.id,'scopeType',s.scope_type,
      'label',CASE s.scope_type WHEN 'ORGANIZATION' THEN 'Toàn tổ chức' WHEN 'BUILDING' THEN 'Toà: '||coalesce(b.name,'(chưa đặt tên)')
        ELSE 'Khu vực: '||coalesce(a.name,'(chưa đặt tên)') END,
      'buildingId',s.building_id,'areaId',s.area_id,'cashbookId',NULL) ORDER BY s.id),'[]'::jsonb) INTO extra
      FROM public.authorization_scopes s
      LEFT JOIN public.buildings b ON b.id=s.building_id AND b.organization_id=org AND b.deleted_at IS NULL
      LEFT JOIN public.areas a ON a.id=s.area_id AND a.organization_id=org AND a.deleted_at IS NULL
      WHERE s.organization_id=org AND s.id=ANY(offered)
        AND NOT EXISTS(SELECT FROM jsonb_array_elements(base->'scopes') old WHERE old->>'scopeId'=s.id::text);
    IF jsonb_array_length(base->'scopes')+jsonb_array_length(extra)>256 THEN
      RAISE EXCEPTION 'hermes_too_many_scopes' USING ERRCODE='22023';
    END IF;
    base:=jsonb_set(base,'{scopes}',(base->'scopes')||extra,false);
  END IF;
  RETURN base;
END $fn$;

CREATE OR REPLACE FUNCTION public.hermes_org_policy_options_v11(p_org uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN RETURN app_private.hermes_web_options_v1(public.hermes_org_policy_options_v10(p_org),'org'); END $fn$;
CREATE OR REPLACE FUNCTION public.hermes_connection_options_v11(p_org uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN RETURN app_private.hermes_web_options_v1(public.hermes_connection_options_v10(p_org),'connection'); END $fn$;
CREATE OR REPLACE FUNCTION public.hermes_connection_context_v11(p_connection_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN RETURN app_private.hermes_web_options_v1(public.hermes_connection_context_v10(p_connection_id),'context'); END $fn$;
ALTER FUNCTION app_private.hermes_web_options_v1(jsonb,text) OWNER TO postgres;
ALTER FUNCTION public.hermes_org_policy_options_v11(uuid) OWNER TO postgres;
ALTER FUNCTION public.hermes_connection_options_v11(uuid) OWNER TO postgres;
ALTER FUNCTION public.hermes_connection_context_v11(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_web_options_v1(jsonb,text) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
REVOKE ALL ON FUNCTION public.hermes_org_policy_options_v11(uuid),public.hermes_connection_options_v11(uuid),
  public.hermes_connection_context_v11(uuid) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION public.hermes_org_policy_options_v11(uuid),public.hermes_connection_options_v11(uuid),
  public.hermes_connection_context_v11(uuid) TO authenticated;

-- Chỉ connector đã có trang web dùng RPC này. Giữ nguyên trần tổ chức và
-- khóa CRM của v1. Không lặp lại danh sách tòa cho các quyền cá nhân hoặc toàn công ty.
CREATE OR REPLACE FUNCTION public.hermes_web_capabilities_v1(p_organization_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE
  result jsonb:=public.hermes_action_capabilities_v1(p_organization_id);
  org uuid:=p_organization_id;
  policy app_private.hermes_org_policies;
  item record;
  offers boolean;
  allowed boolean;
  scope_ok boolean;
  permissions jsonb:=result->'permissions';
  permitted_buildings uuid[];
  visible uuid[];
  checks text[];
  required_key text;
BEGIN
  IF org IS NULL OR result->>'organizationId' IS DISTINCT FROM org::text OR auth.uid() IS NULL
     OR result->>'userId' IS DISTINCT FROM auth.uid()::text THEN RAISE insufficient_privilege; END IF;
  policy:=app_private.hermes_effective_org_policy_v1(org,NULL,NULL,NULL);
  IF policy.version::text IS DISTINCT FROM result->>'policyVersion' THEN
    RAISE EXCEPTION 'hermes_context_changed' USING ERRCODE='PT409';
  END IF;
  scope_ok:=EXISTS(SELECT FROM public.authorization_scopes a WHERE a.organization_id=org AND a.id=ANY(policy.scope_ids)
    AND a.scope_type='ORGANIZATION' AND a.building_id IS NULL AND a.area_id IS NULL AND a.cashbook_id IS NULL);
  FOREACH required_key IN ARRAY ARRAY['areas.view','templates.view','settings.view','sale_phong.view','dashboard.view','dashboard.view_finance','thu_tien.report','auto_debt.view','users.view','sale_phong.view_analytics'] LOOP
    offers:=COALESCE(policy.enabled AND required_key=ANY(policy.read_capabilities),false) AND EXISTS(
      SELECT FROM app_private.hermes_capabilities h WHERE h.capability=required_key AND h.mode='read' AND h.enabled);
    allowed:=offers AND scope_ok AND EXISTS(SELECT FROM app_private.authorized_scope_v3(required_key,org) s WHERE s.org_wide);
    permissions:=permissions||jsonb_build_object(required_key,jsonb_build_object('companyEnabled',offers,'allowed',allowed,'buildingIds','[]'::jsonb));
  END LOOP;
  -- A whole-organization choice covers all buildings admitted by the original
  -- CRM capability. Otherwise intersect only valid company building/area scopes.
  IF NOT scope_ok THEN
    SELECT ARRAY(SELECT DISTINCT b.id FROM public.authorization_scopes s
      JOIN public.buildings b ON b.organization_id=s.organization_id AND b.deleted_at IS NULL
      WHERE s.organization_id=org AND s.id=ANY(policy.scope_ids) AND s.cashbook_id IS NULL AND
        ((s.scope_type='BUILDING' AND s.area_id IS NULL AND s.building_id=b.id)
         OR (s.scope_type='AREA' AND s.building_id IS NULL AND EXISTS(
           SELECT FROM public.areas a JOIN public.area_buildings ab ON ab.organization_id=a.organization_id AND ab.area_id=a.id
           WHERE a.organization_id=org AND a.id=s.area_id AND a.deleted_at IS NULL AND ab.building_id=b.id))))
      INTO permitted_buildings;
  END IF;

  FOR item IN
    SELECT p.capability AS cap,p.crm_permission AS crm,x.value->>'scope' AS resource,r.required_read,r.extra_action
    FROM jsonb_each(app_private.hermes_web_catalog_v1()) x
    JOIN app_private.hermes_action_policies p ON p.action=x.key AND p.crm_permission=x.value->>'id' AND p.capability=x.value->>'key'
    CROSS JOIN LATERAL app_private.hermes_web_requirements_v1(p.crm_permission) r
  LOOP
    -- Read the original snapshot when checking dependencies, irrespective of
    -- the order in which the catalog is projected. rooms.edit is a Sale key.
    allowed:=coalesce(result->'permissions'->item.cap->'allowed'='true'::jsonb
      AND policy.enabled AND item.required_read<@policy.read_capabilities AND item.extra_action<@policy.action_capabilities
      AND NOT EXISTS(SELECT FROM unnest(item.required_read) k WHERE NOT EXISTS(
        SELECT FROM app_private.hermes_capabilities h WHERE h.capability=k AND h.mode='read' AND h.enabled))
      AND NOT EXISTS(SELECT FROM unnest(item.extra_action) k WHERE
        (k<>'rooms.edit' AND result->'permissions'->k->'allowed' IS DISTINCT FROM 'true'::jsonb)
        OR NOT EXISTS(SELECT FROM app_private.hermes_capabilities h WHERE h.capability=k AND h.mode='action' AND h.enabled)),false);
    IF allowed AND item.crm='tasks.approve' THEN
      allowed:=app_private.ie_actor_is_company_owner_v1(org,auth.uid()) IS TRUE
        AND app_private.org_work_flag_v1(org,'postpone') IS TRUE;
    END IF;
    visible:='{}';
    checks:=item.required_read||item.extra_action;
    IF allowed AND item.resource='organization_scope' THEN
      allowed:=scope_ok AND NOT EXISTS(SELECT FROM unnest(array_append(checks,item.crm)) k
        WHERE NOT EXISTS(SELECT FROM app_private.authorized_scope_v3(k,org) s WHERE s.org_wide));
    ELSIF allowed AND item.resource='building' THEN
      SELECT ARRAY(SELECT b::uuid FROM jsonb_array_elements_text(result->'permissions'->item.cap->'buildingIds') b
        WHERE scope_ok OR b::uuid=ANY(permitted_buildings) ORDER BY b) INTO visible;
      FOREACH required_key IN ARRAY checks LOOP
        IF required_key='categories.view' AND (NOT scope_ok OR NOT EXISTS(
            SELECT FROM app_private.authorized_scope_v3(required_key,org) s WHERE s.org_wide)) THEN
          visible:='{}'; EXIT;
        END IF;
        SELECT ARRAY(SELECT b FROM unnest(visible) b CROSS JOIN app_private.authorized_scope_v3(required_key,org) s
          WHERE s.org_wide OR b=ANY(s.building_ids) ORDER BY b) INTO visible;
        EXIT WHEN cardinality(visible)=0;
      END LOOP;
      allowed:=cardinality(visible)>0;
    ELSIF allowed AND item.resource='self' THEN
      allowed:=NOT EXISTS(SELECT FROM unnest(array_append(checks,item.crm)) k
        WHERE NOT EXISTS(SELECT FROM app_private.authorize_tenant_action_v3(auth.uid(),org,k,NULL,NULL) a WHERE a.allowed));
    ELSE allowed:=false;
    END IF;
    permissions:=jsonb_set(permissions,ARRAY[item.cap],(permissions->item.cap)||jsonb_build_object('allowed',allowed,'buildingIds',visible));
  END LOOP;
  RETURN jsonb_set(result,'{permissions}',permissions);
END $fn$;
ALTER FUNCTION public.hermes_web_capabilities_v1(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.hermes_web_capabilities_v1(uuid) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION public.hermes_web_capabilities_v1(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
