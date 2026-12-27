-- Bước C, chỉ áp sau khi tất cả máy chủ đã phục vụ web mới.
-- Khi lùi, chạy scripts/tests/noi-chot-dien-chuyen-phong.sql TRƯỚC khi hạ web.
UPDATE app_private.room_transfer_electric_enforcement SET required=true,require_charges=true WHERE singleton;
