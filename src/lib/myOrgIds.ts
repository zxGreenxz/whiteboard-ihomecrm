import type { QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/**
 * `my_org_ids()` — các công ty người đang đăng nhập có membership ACTIVE, nguyên trạng server trả.
 *
 * Mở Thu chi trước đây gọi hàm này ba lần cùng lúc (loại thu, loại chi, quy tắc duyệt chi). Nay dùng chung một câu trả
 * lời trong 5 phút, cùng mốc với danh bạ công ty và danh mục loại thu chi. Nơi gọi tự kiểm hình dữ liệu.
 */
export const readMyOrgIds = (client: QueryClient): Promise<unknown> =>
  client.fetchQuery({
    queryKey: ["my-org-ids"],
    staleTime: 5 * 60_000,
    retry: false, // nơi gọi tự có nhịp thử lại của nó
    queryFn: async (): Promise<unknown> => {
      const { data, error } = await supabase.rpc("my_org_ids");
      if (error) throw error;
      return data;
    },
  });
