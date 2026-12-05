// Dữ liệu cho ô «Tìm phòng, khách, hoá đơn…» ở trang chủ di động.
//
// KHÔNG có đường đọc mới: ba nhóm dùng lại đúng hook/hàm của ba trang đích, nên
//   - phạm vi dữ liệu (công ty, toà được giao, quyền) do máy chủ quyết như ở các trang đó:
//     rooms qua RLS, khách qua customer_list_v1, hoá đơn qua invoice_list_v1;
//   - cache dùng chung khoá với trang đích (["rooms"], ["customers", …], ["invoices", …]) nên hub
//     realtime và các mutation hiện có tự làm mới kết quả tìm.
// `canUse` ở đây chỉ quyết định HIỆN nhóm nào — cùng điều kiện với route guard của trang đích,
// để không đưa ra kết quả mà bấm vào lại bị đá về trang chủ.

import { useMemo } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useCustomers } from "@/hooks/useCustomers";
import { invoicesListQuery } from "@/hooks/useInvoices";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { useRooms } from "@/hooks/useRooms";
import { useRoomsWithActiveContracts } from "@/hooks/useRoomsWithContracts";
import {
  HOME_SEARCH_CUSTOMER_LIMIT,
  HOME_SEARCH_INVOICE_LIMIT,
  HOME_SEARCH_ROOM_LIMIT,
  buildRoomSearchIndex,
  customerSearchText,
  matchRooms,
  planInvoiceSearch,
  shouldSearchCustomers,
  type RoomMatchTier,
} from "@/lib/homeSearch";
import { canUse } from "@/lib/permissionCheck";
import { resolveRoomPrice } from "@/lib/roomPrice";
import { getRoomDisplayStatus, type RoomDisplayStatus } from "@/lib/roomStatus";
import type { Customer } from "@/types/customer";
import type { InvoiceWithRelations } from "@/types/invoice";
import type { RoomWithRelations } from "@/types/room";

/** idle = chuỗi đang gõ chưa đủ để tìm nhóm này; loading = chưa có kết quả nào để hiện. */
export type HomeSearchStatus = "idle" | "loading" | "ready" | "error";

export interface HomeSearchGroup<Row> {
  /** Người dùng vào được trang đích của nhóm (cùng điều kiện với route guard). */
  allowed: boolean;
  status: HomeSearchStatus;
  rows: Row[];
  /** Tổng số kết quả khớp, có thể lớn hơn `rows.length`. */
  total: number;
  /** Đang hiện kết quả của chuỗi trước trong lúc chờ kết quả của chuỗi mới. */
  refreshing: boolean;
  retry: () => void;
}

export interface HomeSearchRoomRow {
  room: RoomWithRelations;
  tier: RoomMatchTier;
  /** `null` khi chưa biết hợp đồng đang hiệu lực — không đoán «Trống» cho phòng có thể đang thuê. */
  status: RoomDisplayStatus | null;
  tenantName: string | null;
  /**
   * Giá thuê theo luật của trang Căn hộ (giá trong hợp đồng đang hiệu lực, không phải giá niêm
   * yết của phòng — hai số lệch nhau ở gần nửa số phòng đang thuê). `null` khi chưa biết hợp đồng.
   */
  rentPrice: number | null;
}

/** customer_list_v1 trả kèm chỗ ở hiện tại; kiểu Customer viết tay chưa khai ba trường này. */
export type HomeSearchCustomerRow = Customer & {
  current_building_id?: string | null;
  current_building_name?: string | null;
  current_room_name?: string | null;
};

export interface HomeSearchResult {
  /** Bảng quyền chưa về: chưa biết được nhóm nào hiện. */
  permissionsLoading: boolean;
  /** Bảng quyền hỏng (khác với «không có quyền»): phải báo lỗi, không báo «không tìm thấy». */
  permissionsError: boolean;
  retryPermissions: () => void;
  rooms: HomeSearchGroup<HomeSearchRoomRow>;
  customers: HomeSearchGroup<HomeSearchCustomerRow>;
  invoices: HomeSearchGroup<InvoiceWithRelations>;
  /** Một phòng thật để làm ví dụ trong lời gợi ý («44TL 101»); `null` khi chưa có danh sách phòng. */
  sampleRoom: { roomName: string; buildingName: string } | null;
}

const CUSTOMER_PAGE = { page: 1, pageSize: HOME_SEARCH_CUSTOMER_LIMIT } as const;
const INVOICE_PAGE = { page: 1, pageSize: HOME_SEARCH_INVOICE_LIMIT } as const;
const NO_ROOMS: RoomWithRelations[] = [];

/**
 * @param text  Chuỗi đang gõ — phòng khớp ngay theo chuỗi này.
 * @param query Chuỗi đã ngừng gõ (debounce) — khách và hoá đơn hỏi máy chủ theo chuỗi này.
 */
export function useHomeSearch(text: string, query: string): HomeSearchResult {
  const permissionsQuery = useMyPermissions();
  const perms = permissionsQuery.data;
  const permissionsLoading = permissionsQuery.isLoading;
  const canRooms = canUse(perms, "rooms", "view");
  const canCustomers = canUse(perms, "customers", "view");
  const canInvoices = canUse(perms, "invoices", "view");

  const typed = text.trim();
  const settled = query.trim();
  const typing = typed !== settled;

  // Danh sách phòng: nguồn của nhóm Phòng VÀ của «hoá đơn theo phòng» (trang Hoá đơn cũng đọc
  // useRooms cho ô chọn phòng, không phụ thuộc quyền xem trang Căn hộ).
  const roomsQuery = useRooms(undefined, { enabled: canRooms || canInvoices });
  const rooms = roomsQuery.data ?? NO_ROOMS;
  const roomsSettled = roomsQuery.data !== undefined || roomsQuery.isError;
  const index = useMemo(() => buildRoomSearchIndex(rooms), [rooms]);

  // Trạng thái + khách đang thuê của phòng: cùng nguồn với trang Căn hộ. Chỉ là phần phụ của dòng
  // phòng — chưa về hay hỏng thì dòng phòng vẫn hiện, chỉ thiếu nhãn.
  const contractsQuery = useRoomsWithActiveContracts(undefined, { enabled: canRooms });
  const contractByRoom = useMemo(() => {
    const map = new Map<string, { end: string | null; tenant: string | null; rent: number | null }>();
    for (const row of contractsQuery.data ?? []) {
      map.set(row.id, {
        end: row.activeContract?.end_date ?? null,
        tenant: row.activeContract?.tenant?.full_name ?? null,
        rent: row.activeContract?.rent_price ?? null,
      });
    }
    return map;
  }, [contractsQuery.data]);
  const contractsReady = contractsQuery.data !== undefined;

  const matchNow = useMemo(() => matchRooms(index, typed, HOME_SEARCH_ROOM_LIMIT), [index, typed]);
  const matchSettled = useMemo(
    () => (typing ? matchRooms(index, settled, 0) : matchNow),
    [index, settled, typing, matchNow],
  );

  // ---------- Phòng ----------
  const roomRows = useMemo<HomeSearchRoomRow[]>(
    () =>
      matchNow.matches.map(({ room, tier }) => {
        const contract = contractByRoom.get(room.id);
        return {
          room,
          tier,
          status: contractsReady ? getRoomDisplayStatus(room.status, contract?.end) : null,
          tenantName: contract?.tenant ?? null,
          rentPrice: contractsReady
            ? resolveRoomPrice({ roomRentPrice: room.rent_price, contractRentPrice: contract?.rent }).primary
            : null,
        };
      }),
    [matchNow, contractByRoom, contractsReady],
  );
  const roomStatus: HomeSearchStatus =
    typed === "" ? "idle" : roomsQuery.data !== undefined ? "ready" : roomsQuery.isError ? "error" : "loading";

  // ---------- Khách ----------
  const customerWanted = canCustomers && shouldSearchCustomers(typed);
  const customerAsked = canCustomers && shouldSearchCustomers(settled);
  const customersQuery = useCustomers(
    customerAsked ? { search: customerSearchText(settled) } : undefined,
    CUSTOMER_PAGE,
    { enabled: customerAsked },
  );
  // Hook giữ kết quả cũ làm placeholder; chuỗi chưa tới lượt hỏi thì không được hiện kết quả đó.
  const customerData = customerAsked ? customersQuery.data : undefined;
  const customerStatus: HomeSearchStatus = !customerWanted
    ? "idle"
    : customerData !== undefined
      ? "ready"
      : customerAsked && customersQuery.isError
        ? "error"
        : "loading";

  // ---------- Hoá đơn ----------
  // Chờ danh sách phòng xong mới chốt cách tìm: «44TL 101» là phòng, không phải chữ trong số hoá đơn.
  const invoicePlan = canInvoices && roomsSettled ? planInvoiceSearch(settled, matchSettled.bestTierRoomIds) : null;
  const invoiceWanted =
    canInvoices && (roomsSettled ? planInvoiceSearch(typed, matchNow.bestTierRoomIds) !== null : typed !== "");
  const invoicesQuery = useQuery({
    ...invoicesListQuery(invoicePlan ?? undefined, INVOICE_PAGE),
    enabled: invoicePlan !== null,
    placeholderData: keepPreviousData,
  });
  const invoiceData = invoicePlan !== null ? invoicesQuery.data : undefined;
  const invoiceStatus: HomeSearchStatus = !invoiceWanted
    ? "idle"
    : invoiceData !== undefined
      ? "ready"
      : invoicePlan !== null && invoicesQuery.isError
        ? "error"
        : "loading";

  // Ví dụ trong lời gợi ý lấy từ dữ liệu thật của chính công ty đang chọn; tên toà dài hoặc có
  // khoảng trắng («Kho Văn Phòng») không hợp làm ví dụ gõ nhanh nên bỏ qua.
  const sampleRoom = useMemo(() => {
    const pick = rooms.find((room) => {
      const roomName = room.name?.trim() ?? "";
      const buildingName = room.building?.name?.trim() ?? "";
      return roomName !== "" && buildingName !== "" && buildingName.length <= 10 && !/\s/.test(buildingName);
    });
    if (!pick) return null;
    return { roomName: pick.name.trim(), buildingName: (pick.building?.name ?? "").trim() };
  }, [rooms]);

  return {
    permissionsLoading,
    permissionsError: permissionsQuery.isError && perms === undefined,
    retryPermissions: () => void permissionsQuery.refetch(),
    rooms: {
      allowed: canRooms,
      status: canRooms ? roomStatus : "idle",
      rows: canRooms && roomStatus === "ready" ? roomRows : [],
      total: canRooms && roomStatus === "ready" ? matchNow.total : 0,
      refreshing: false,
      retry: () => void roomsQuery.refetch(),
    },
    customers: {
      allowed: canCustomers,
      status: customerStatus,
      rows: customerStatus === "ready" ? (customerData?.data ?? []) : [],
      total: customerStatus === "ready" ? (customerData?.count ?? 0) : 0,
      refreshing: customerStatus === "ready" && (typing || customersQuery.isPlaceholderData),
      retry: () => void customersQuery.refetch(),
    },
    invoices: {
      allowed: canInvoices,
      status: invoiceStatus,
      rows: invoiceStatus === "ready" ? (invoiceData?.data ?? []) : [],
      total: invoiceStatus === "ready" ? (invoiceData?.count ?? 0) : 0,
      refreshing: invoiceStatus === "ready" && (typing || invoicesQuery.isPlaceholderData),
      retry: () => void invoicesQuery.refetch(),
    },
    sampleRoom,
  };
}
