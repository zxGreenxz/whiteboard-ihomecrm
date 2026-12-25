import { Card, CardContent } from '@/components/ui/card';
import { formatHandoverAmount } from '@/lib/amountDisplay';

interface Props {
  label: string;
  value: number | undefined;
  tone?: string;
}

export function HandoverStat({ label, value, tone }: Props) {
  return (
    <Card>
      <CardContent className="pt-5">
        <div className="text-xs font-medium text-muted-foreground">{label}</div>
        <div className={`mt-1 text-xl font-bold tabular-nums ${tone ?? ''}`}>{formatHandoverAmount(value)}</div>
      </CardContent>
    </Card>
  );
}
