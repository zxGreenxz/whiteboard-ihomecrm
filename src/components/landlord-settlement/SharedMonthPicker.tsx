import { CalendarDays } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useSetLandlordMonthVisible } from '@/hooks/useLandlordSettlement';
import { landlordErrorMessage, monthLabel, type SettlementOverview } from '@/lib/landlordSettlement';
import { HeroButton } from './SettlementHero';

export function SharedMonthPicker({ buildingId, buildingName, overview }: {
  buildingId: string;
  buildingName: string;
  overview: SettlementOverview | undefined;
}) {
  const save = useSetLandlordMonthVisible();
  const months = [...(overview?.months ?? [])].sort((a, b) => b.period_month.localeCompare(a.period_month));
  return (
    <Popover>
      <PopoverTrigger asChild>
        <HeroButton disabled={!months.length}>
          <CalendarDays className="h-3.5 w-3.5 text-white/55" aria-hidden />Tháng cho chủ nhà
        </HeroButton>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-3" aria-label={`Tháng hiển thị cho chủ nhà · ${buildingName}`}>
        <p className="font-semibold">{buildingName}</p>
        <p className="mb-2 text-xs text-muted-foreground">Tích tháng để hiển thị trên các link của chủ nhà.</p>
        <div className="max-h-[min(18rem,48vh)] overflow-y-auto">
          {months.map((m) => (
            <label key={m.period_month} className="flex min-h-9 cursor-pointer items-center gap-2 rounded px-1 text-sm hover:bg-muted">
              <input type="checkbox" className="h-4 w-4 accent-emerald-700"
                checked={save.isPending && save.variables.month === m.period_month ? save.variables.visible : m.visible_to_landlord === true}
                disabled={save.isPending || m.visible_to_landlord === undefined}
                onChange={(e) => save.mutate({ buildingId, month: m.period_month, visible: e.target.checked })} />
              {monthLabel(m.period_month)}
            </label>
          ))}
        </div>
        {save.isPending && <p role="status" className="mt-2 text-xs text-muted-foreground">Đang lưu…</p>}
        {save.isError && <p role="alert" className="mt-2 text-sm text-destructive">{landlordErrorMessage(save.error, 'Chưa lưu được tháng hiển thị')}</p>}
      </PopoverContent>
    </Popover>
  );
}
