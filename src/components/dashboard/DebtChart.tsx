import { QueryRegion } from "@/components/errors/QueryRegion";
import { ChartSkeleton } from "@/components/dashboard/ChartSkeleton";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from "recharts";
import { useDebtChart } from "@/hooks/useDebtChart";
import { formatCurrency } from "@/lib/utils";

export function DebtChart({ buildingId }: { buildingId?: string | null }) {
  const query = useDebtChart(buildingId);

  const { data: debtData = [], isLoading } = query;
  if (isLoading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Công nợ theo tháng</CardTitle>
          <CardDescription>6 tháng gần nhất</CardDescription>
        </CardHeader>
        <CardContent>
          <ChartSkeleton label="công nợ theo tháng" bars={6} onRetry={() => void query.refetch()} />
        </CardContent>
      </Card>
    );
  }

  // Color based on debt level
  const getBarColor = (debt: number) => {
    if (debt > 50000000) return "#ef4444"; // red - high debt
    if (debt > 20000000) return "#f59e0b"; // orange - medium debt
    if (debt > 0) return "#fbbf24"; // yellow - low debt
    return "#10b981"; // green - no debt
  };

  return (
    <QueryRegion label="công nợ theo tháng" queries={[query]} loading={<ChartSkeleton label="công nợ theo tháng" bars={6} onRetry={() => void query.refetch()} />}>
    <Card>
      <CardHeader>
        <CardTitle>Công nợ theo tháng</CardTitle>
        <CardDescription>Theo hạn thanh toán, cộng lại bằng Công nợ tổng</CardDescription>
      </CardHeader>
      <CardContent>
        {debtData.length === 0 ? (
          <div className="h-[300px] flex items-center justify-center">
            <p className="text-muted-foreground">Chưa có dữ liệu</p>
          </div>
        ) : (
          <ResponsiveContainer width="100%" height={300}>
            <BarChart data={debtData}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis
                dataKey="month"
                tick={{ fontSize: 12 }}
                interval={0}
                angle={-45}
                textAnchor="end"
                height={56}
              />
              <YAxis
                tick={{ fontSize: 12 }}
                tickFormatter={(value) => `${(value / 1000000).toFixed(0)}M`}
              />
              <Tooltip
                formatter={(value: number) => formatCurrency(value)}
                labelFormatter={(label) => /^\d/.test(String(label)) ? `Tháng ${label}` : String(label)}
              />
              <Bar dataKey="debt" name="Công nợ" radius={[8, 8, 0, 0]}>
                {debtData.map((entry, index) => (
                  <Cell key={`cell-${index}`} fill={getBarColor(entry.debt)} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        )}
      </CardContent>
    </Card>
    </QueryRegion>
  );
}
