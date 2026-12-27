-- Migration lùi riêng, KHÔNG chạy khi cài bước A hoặc C. Chạy trước khi hạ web.
UPDATE app_private.room_transfer_electric_enforcement SET required=false,require_charges=false WHERE singleton;

-- Xuất riêng nội bộ để quản lý đối chiếu và thu tay các khoản còn chờ.
SELECT c.organization_id,c.contract_id,c.room_name,c.transfer_date,c.id,c.previous_reading,c.current_reading,c.unit_price,c.amount
FROM app_private.room_transfer_electric_charges c
WHERE c.amount>0 AND NOT EXISTS (
  SELECT FROM public.invoices i WHERE i.id=c.invoice_id AND app_private.room_transfer_electric_done_v1(i))
ORDER BY c.organization_id,c.contract_id,c.transfer_date,c.id;
