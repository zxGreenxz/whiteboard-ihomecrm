import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Plus, Minus, FileText, Check } from "lucide-react";
import { formatVND } from "@/lib/utils";
import { clearHint, pendingHint, type statCardsForFilters } from "@/lib/incomeExpenseStatCards";

interface IncomeExpenseStatsProps {
  cards: ReturnType<typeof statCardsForFilters>;
  isLoading?: boolean;
}

export function IncomeExpenseStats({ cards, isLoading }: IncomeExpenseStatsProps) {
  const statCards = [
    {
      label: "Thu",
      card: cards.income,
      icon: Plus,
      iconBg: "bg-emerald-100",
      iconColor: "text-emerald-600",
      valueColor: "text-emerald-600",
      borderColor: "border-l-emerald-500",
    },
    {
      label: "Chi",
      card: cards.expense,
      icon: Minus,
      iconBg: "bg-red-100",
      iconColor: "text-red-600",
      valueColor: "text-red-600",
      borderColor: "border-l-red-500",
    },
    {
      label: "Thu - chi",
      card: cards.difference,
      icon: FileText,
      iconBg: "bg-blue-100",
      iconColor: "text-blue-600",
      valueColor: "text-blue-600",
      borderColor: "border-l-blue-500",
    },
  ];

  return (
    <div className="grid gap-4 grid-cols-1 md:grid-cols-3">
      {statCards.map(({ label, card, ...style }) => {
        const Icon = style.icon;
        return (
          <Card
            key={label}
            className={`border-l-4 ${style.borderColor} hover:shadow-md transition-shadow`}
          >
            <CardContent className="flex items-center gap-4 p-4">
              <div
                className={`h-12 w-12 rounded-full ${style.iconBg} flex items-center justify-center shrink-0`}
              >
                <Icon className={`h-6 w-6 ${style.iconColor}`} />
              </div>
              <div className="min-w-0">
                {isLoading ? (
                  <Skeleton className="h-7 w-32" />
                ) : (
                  <div className={`text-xl font-bold ${style.valueColor} truncate`}>
                    {formatVND(card.value)}
                  </div>
                )}
                {/* Ngoặc = tổng ĐÃ GỒM phiếu chưa chi; hết phiếu chờ thì ✓. Cả 3 thẻ đều có để tự kiểm chứng được bằng mắt:
                    ngoặc Thu − ngoặc Chi = ngoặc Thu-chi. */}
                <div className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
                  <span>{label}</span>
                  {!isLoading && cards.showPending &&
                    (card.hasPending ? (
                      <span
                        className="font-semibold tabular-nums text-amber-700"
                        title={pendingHint(label)}
                      >
                        ({formatVND(card.withPending)})
                      </span>
                    ) : (
                      <span
                        className="inline-flex items-center text-emerald-600"
                        title={clearHint(label)}
                      >
                        <Check className="h-4 w-4" aria-hidden="true" />
                        <span className="sr-only">{clearHint(label)}</span>
                      </span>
                    ))}
                </div>
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
