import { QueryRegion } from "@/components/errors/QueryRegion";
import { useMemo } from "react";
import { Link } from "react-router-dom";
import MainLayout from "@/components/layout/MainLayout";
import { ChevronRight } from "lucide-react";
import { useCashFlowByDay, useCashBookSummary } from "@/hooks/useCashBook";
import { useBuildings } from "@/hooks/useBuildings";
import { useAccounts } from "@/hooks/useAccounts";
import { usePersistedState, usePersistedDateRange } from "@/hooks/usePersistedState";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { DateRangePicker } from "@/components/reports/DateRangePicker";
import { addDays, format, startOfMonth } from "date-fns";
import { vi } from "date-fns/locale";
import { formatCurrency } from "@/lib/utils";

const toLocalDateStr = (d: Date) => format(d, "yyyy-MM-dd");

const enumerateDays = (start: string, end: string): string[] => {
  const out: string[] = [];
  let cur = new Date(start + "T00:00:00");
  const to = new Date(end + "T00:00:00");
  while (cur <= to) {
    out.push(toLocalDateStr(cur));
    cur = addDays(cur, 1);
  }
  return out;
};

export default function DailyCashbookReport() {
  // hermes-parity:begin cashbook-daily-cash-flow — Hermes chép vùng này, xem infra/hermes-broker/web-parity.json
  const [dateRange, setDateRange] = usePersistedDateRange("flt:rpt-daily-cashbook:dateRange", {
    from: startOfMonth(new Date()),
    to: new Date(),
  });
  // hermes-parity:end cashbook-daily-cash-flow
  // Toà nhà giữ ĐƠN-chọn: useCashFlowByDay/useCashBookSummary chỉ nhận
  // building_id đơn (chưa hỗ trợ building_ids — không sửa hooks ở đây).
  const [buildingId, setBuildingId] = usePersistedState<string>("flt:rpt-daily-cashbook:buildingId", "all");
  const [accountId, setAccountId] = usePersistedState<string>("flt:rpt-daily-cashbook:accountId", "all");

  const startDate = dateRange?.from ? toLocalDateStr(dateRange.from) : undefined;
  const endDate = dateRange?.to ? toLocalDateStr(dateRange.to) : undefined;

  const buildingsQuery = useBuildings({ includeVirtual: true });
  const { data: buildings = [] } = buildingsQuery;
  const accountsQuery = useAccounts();
  const { data: accounts = [] } = accountsQuery;
  const filterOpts = {
    building_id: buildingId === "all" ? undefined : buildingId,
    account_id: accountId === "all" ? undefined : accountId,
  };

  const cashFlowByDayQuery = useCashFlowByDay(
    startDate || "",
    endDate || "",
    filterOpts
  );
  const { data: byDay = [], isLoading } = cashFlowByDayQuery;
  const cashBookSummaryQuery = useCashBookSummary(startDate, endDate, filterOpts);
  const { data: summary } = cashBookSummaryQuery;

  const accountName = accountId === "all"
    ? "Tất cả"
    : (accounts as any[]).find((a) => a.id === accountId)?.name || "—";

  // hermes-parity:begin cashbook-daily-cash-flow
  const rows = useMemo(() => {
    if (!startDate || !endDate) return [];
    const dayMap = new Map<string, { income: number; expense: number }>();
    (byDay as any[]).forEach((d) => {
      dayMap.set(d.date, { income: d.income || 0, expense: d.expense || 0 });
    });
    let opening = summary?.openingBalance || 0;
    return enumerateDays(startDate, endDate).map((date) => {
      const entry = dayMap.get(date) || { income: 0, expense: 0 };
      const startBal = opening;
      const closing = startBal + entry.income - entry.expense;
      opening = closing;
      return {
        date,
        startBalance: startBal,
        income: entry.income,
        expense: entry.expense,
        endBalance: closing,
      };
    });
  }, [byDay, summary, startDate, endDate]);
  // hermes-parity:end cashbook-daily-cash-flow

  return (
    <MainLayout>
      <div className="space-y-4">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Link to="/reports/finance" className="hover:text-primary">
            Báo cáo tài chính
          </Link>
          <ChevronRight className="h-4 w-4" />
          <span className="text-foreground font-medium">Tài khoản theo ngày</span>
        </div>

        <div className="crm-filters flex flex-wrap items-end gap-3">
          <SearchableSelect
            value={buildingId}
            onValueChange={setBuildingId}
            className="w-[200px]"
            placeholder="Chọn tòa nhà"
            options={[
              { value: "all", label: "Tất cả tòa nhà" },
              ...buildings.map((b) => ({ value: b.id, label: b.name })),
            ]}
          />

          <SearchableSelect
            value={accountId}
            onValueChange={setAccountId}
            className="w-[220px]"
            placeholder="Tài khoản"
            options={[
              { value: "all", label: "Tất cả tài khoản" },
              ...(accounts as any[]).map((a) => ({ value: a.id, label: a.name })),
            ]}
          />

          <DateRangePicker value={dateRange} onChange={setDateRange} />
        </div>

        <QueryRegion label="sổ quỹ theo ngày" queries={[cashFlowByDayQuery, cashBookSummaryQuery, buildingsQuery, accountsQuery]} skeleton="table" rows={8}>
        <div className="rounded-md border bg-card">
          <Table phoneCards>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead className="border-r font-semibold">Ngày</TableHead>
                <TableHead className="border-r font-semibold">Tài khoản</TableHead>
                <TableHead className="border-r text-right font-semibold">Số dư đầu ngày</TableHead>
                <TableHead className="border-r text-right font-semibold">Tổng thu</TableHead>
                <TableHead className="border-r text-right font-semibold">Tổng chi</TableHead>
                <TableHead className="text-right font-semibold">Tồn cuối ngày</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={6}>
                      <Skeleton className="h-6 w-full" />
                    </TableCell>
                  </TableRow>
                ))
              ) : rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center py-8 text-muted-foreground">
                    Không có dữ liệu nào để hiển thị
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((r, idx) => (
                  <TableRow key={r.date} className={idx % 2 === 1 ? "bg-muted/20" : ""}>
                    <TableCell className="border-r">
                      {format(new Date(r.date), "dd-MM-yyyy", { locale: vi })}
                    </TableCell>
                    <TableCell className="border-r">{accountName}</TableCell>
                    <TableCell className="border-r text-right tabular-nums">
                      {formatCurrency(r.startBalance)}
                    </TableCell>
                    <TableCell className="border-r text-right tabular-nums text-emerald-700">
                      {r.income ? formatCurrency(r.income) : "0 ₫"}
                    </TableCell>
                    <TableCell className="border-r text-right tabular-nums text-red-700">
                      {r.expense ? formatCurrency(r.expense) : "0 ₫"}
                    </TableCell>
                    <TableCell className="text-right tabular-nums font-medium">
                      {formatCurrency(r.endBalance)}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>

        {!isLoading && rows.length > 0 && (
          <div className="text-right text-sm text-muted-foreground">
            {rows.length === 0 ? "0 bản ghi" : `1 - ${rows.length} trên tổng số ${rows.length} bản ghi`}
          </div>
        )}
      </QueryRegion>
      </div>
    </MainLayout>
  );
}
