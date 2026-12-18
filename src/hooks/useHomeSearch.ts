import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useCustomers } from "@/hooks/useCustomers";
import { invoicesListQuery } from "@/hooks/useInvoices";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { useRooms } from "@/hooks/useRooms";
import {
  HOME_SEARCH_CUSTOMER_LIMIT,
  HOME_SEARCH_INVOICE_LIMIT,
  buildRoomSearchIndex,
  customerSearchText,
  matchRooms,
  planInvoiceSearch,
  shouldSearchCustomers,
} from "@/lib/homeSearch";
import { canUse } from "@/lib/permissionCheck";
import type { Customer } from "@/types/customer";
import type { InvoiceWithRelations } from "@/types/invoice";
import type { RoomWithRelations } from "@/types/room";

export interface HomeSearchGroup<Row> {
  allowed: boolean;
  status: "idle" | "loading" | "ready" | "error";
  rows: Row[];
  total: number;
  retry: () => void;
}

// customer_list_v1 trả thêm chỗ ở hiện tại khi tìm khách.
export type HomeSearchCustomerRow = Customer & {
  current_building_name?: string | null;
  current_room_name?: string | null;
};

const CUSTOMER_PAGE = { page: 1, pageSize: HOME_SEARCH_CUSTOMER_LIMIT };
const INVOICE_PAGE = { page: 1, pageSize: HOME_SEARCH_INVOICE_LIMIT };

function group<Row>(
  allowed: boolean,
  wanted: boolean,
  result: { data: Row[]; count: number } | undefined,
  source: { isError: boolean; refetch: () => unknown },
): HomeSearchGroup<Row> {
  const status = !allowed || !wanted ? "idle" : result ? "ready" : source.isError ? "error" : "loading";
  return {
    allowed,
    status,
    rows: status === "ready" && result ? result.data : [],
    total: status === "ready" && result ? result.count : 0,
    retry: () => void source.refetch(),
  };
}

/** Dùng các nguồn và khóa cache của ba trang đích. Phòng khớp tại chỗ, khách và hoá đơn chờ ngừng gõ. */
export function useHomeSearch(text: string, query: string) {
  const permissions = useMyPermissions();
  const canRooms = canUse(permissions.data, "rooms", "view");
  const canCustomers = canUse(permissions.data, "customers", "view");
  const canInvoices = canUse(permissions.data, "invoices", "view");
  const typed = text.trim();
  const settled = typed === query.trim();

  // Trang Hoá đơn cũng dùng danh sách phòng làm bộ lọc, kể cả khi không hiện nhóm Phòng.
  const rooms = useRooms(undefined, { enabled: !!typed && (canRooms || canInvoices) });
  const index = useMemo(() => buildRoomSearchIndex(rooms.data ?? []), [rooms.data]);
  const matched = useMemo(() => matchRooms(index, typed), [index, typed]);
  const roomPage = rooms.data && {
    data: matched.matches.map(({ room }) => room),
    count: matched.total,
  };

  const wantCustomers = canCustomers && shouldSearchCustomers(typed);
  const askCustomers = wantCustomers && settled;
  const customers = useCustomers(
    askCustomers ? { search: customerSearchText(typed) } : undefined,
    CUSTOMER_PAGE,
    { enabled: askCustomers },
  );

  // Chờ phòng về để phân biệt số phòng và số hoá đơn. Nếu danh sách phòng lỗi,
  // vẫn tìm được theo chữ. Lỗi tra phòng cần hiện cả với tài khoản chỉ xem hoá đơn.
  const waitingRooms = !rooms.data && !rooms.isError;
  const plan = canInvoices && !waitingRooms ? planInvoiceSearch(typed, matched.bestTierRoomIds) : null;
  const askInvoices = settled && plan !== null;
  const invoices = useQuery({
    ...invoicesListQuery(askInvoices ? plan : undefined, INVOICE_PAGE),
    enabled: askInvoices,
  });
  const roomFilterFailed = !canRooms && rooms.isError && !rooms.data && !plan;

  return {
    permissionsLoading: permissions.isLoading,
    permissionsError: permissions.isError && !permissions.data,
    retryPermissions: () => void permissions.refetch(),
    rooms: group<RoomWithRelations>(canRooms, !!typed, roomPage, rooms),
    // useCustomers giữ trang cũ cho bảng phân trang. Không cho bấm khách của từ khoá trước.
    customers: group<HomeSearchCustomerRow>(
      canCustomers, wantCustomers, askCustomers && !customers.isPlaceholderData ? customers.data : undefined, customers,
    ),
    invoices: group<InvoiceWithRelations>(
      canInvoices, !!typed && (waitingRooms || !!plan || roomFilterFailed),
      askInvoices ? invoices.data : undefined, roomFilterFailed ? rooms : invoices,
    ),
  };
}
