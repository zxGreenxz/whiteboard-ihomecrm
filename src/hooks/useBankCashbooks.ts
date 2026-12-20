import { useQuery } from "@tanstack/react-query";
import { useOrganization } from "@/contexts/OrganizationContext";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { fetchAllRows } from "@/lib/supabaseFetchAll";

type BankBook = Pick<Database["public"]["Tables"]["accounts"]["Row"], "id" | "name" | "code" | "bank_name" | "account_number" | "branch">;

export function bankSummary({ account_number, ...book }: BankBook) {
  const number = account_number?.replace(/\s+/g, "") ?? "";
  return { ...book, suffix: number.length > 4 ? number.slice(-4) : "" };
}

// Đọc trực tiếp các sổ theo RLS và công ty đang chọn. Không lấy số dư, người thụ hưởng hoặc sổ ảo.
export function useBankCashbooks() {
  const { selectedOrganizationId: org } = useOrganization();
  return useQuery({
    queryKey: ["bank-cashbooks", org],
    enabled: !!org,
    queryFn: async () => {
      if (!org) throw new Error("Cần chọn công ty");
      const rows = await fetchAllRows<BankBook>((from, to) => supabase.from("accounts")
        .select("id,name,code,bank_name,account_number,branch")
        .eq("organization_id", org).is("deleted_at", null).eq("is_virtual", false)
        .or("bank_name.not.is.null,account_number.not.is.null")
        .order("name").order("id").range(from, to), { label: "bank-cashbooks" });
      if (!rows) throw new Error("Chưa nhận được danh sách sổ ngân hàng");
      return rows.filter(row => row.bank_name?.trim() || row.account_number?.trim()).map(bankSummary);
    },
  });
}
