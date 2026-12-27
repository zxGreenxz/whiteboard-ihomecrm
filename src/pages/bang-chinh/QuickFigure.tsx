import type { CSSProperties } from 'react';
import { addDaysISO, formatISODayMonth } from '@/lib/vnDate';
import { formatCount } from './format';
import { TileFormView } from './TileForms';
import type { TileId, TileMeter, TileModel, TileRow } from './types';

const percent = (part: number, whole: number) => (whole > 0 ? Math.min(100, Math.max(0, (part / whole) * 100)) : 0);

/** Mỗi loại phí một nút: còn mấy khoản, đã trả tới đâu. Bấm thì danh sách bên dưới chỉ còn loại đó, bấm lại thì thôi. */
function FeeButtons({ meters, chosen, onChoose }: { meters: readonly TileMeter[]; chosen: string | null; onChoose: (id: string | null) => void }) {
  return (
    <div className="bc-q-fees" role="group" aria-label="Lọc theo loại phí">
      {meters.map((meter) => {
        const left = meter.total - meter.done;
        return (
          <button
            type="button" key={meter.id} aria-pressed={chosen === meter.id} disabled={left <= 0}
            onClick={() => onChoose(chosen === meter.id ? null : meter.id)}
          >
            <b title={meter.label}>{meter.label}</b>
            <span>{left > 0 ? `còn ${formatCount(left)}` : 'đã xong'}</span>
            <span className="bc-track" aria-hidden="true"><i style={{ width: `${percent(meter.done, meter.total)}%` }} /></span>
          </button>
        );
      })}
    </div>
  );
}

const HORIZON = 30;
const SOON = 7;
const STACK = 3;

/** Hợp đồng quá hạn đứng riêng bên trái, phần còn lại chấm lên trục 30 ngày tới; bảy ngày đầu tô vàng. */
function Horizon({ model, today }: { model: TileModel; today: string }) {
  const byDay = new Map<number, TileRow[]>();
  for (const row of model.rows) {
    if (row.days === undefined || row.days < 0 || row.days > HORIZON) continue;
    byDay.set(row.days, [...(byDay.get(row.days) ?? []), row]);
  }
  const ahead = [...byDay.values()].reduce((total, rows) => total + rows.length, 0);
  const dateIn = (days: number) => formatISODayMonth(addDaysISO(today, days));
  // Chấm rộng 10px và cách hai mép 5px: ngày thứ ba mươi vẫn nằm trọn trong khung.
  const at = (days: number): CSSProperties => ({ left: `calc(5px + (100% - 20px) * ${days / HORIZON})` });
  return (
    <div className="bc-q-horizon">
      {!!model.overdue && <p className="bc-q-late"><b>{formatCount(model.overdue)}</b> quá hạn</p>}
      <div>
        <div className="bc-q-days" role="img" aria-label={`${formatCount(ahead)} hợp đồng hết hạn trong ${HORIZON} ngày tới`}>
          {[...byDay].map(([day, rows]) => (
            <span key={day} style={at(day)} data-soon={day <= SOON || undefined} title={`${dateIn(day)}: ${rows.map((row) => row.label).join(', ')}`}>
              {rows.slice(0, STACK).map((row) => <i key={row.id} />)}
            </span>
          ))}
        </div>
        <div className="bc-q-dates" aria-hidden="true">
          <span>Hôm nay</span><span style={at(SOON)}>{dateIn(SOON)}</span><span>{dateIn(HORIZON)}</span>
        </div>
      </div>
    </div>
  );
}

function Collected({ progress }: { progress: NonNullable<TileModel['progress']> }) {
  const part = percent(progress.done, progress.total);
  return (
    <div className="bc-progress">
      <span className="bc-track" aria-hidden="true"><i style={{ width: `${part}%` }} /></span>
      <span className="bc-q-between">
        <span><b>{formatCount(progress.done)} trên {formatCount(progress.total)}</b> {progress.label}</span>
        <b>{Math.floor(part)}%</b>
      </span>
    </div>
  );
}

/** Hình riêng của từng ô, ngay dưới con số lớn. Ô nào danh sách đã nói đủ thì không có hình. */
export function QuickFigure({ tileId, model, today, fee, onFee }: {
  tileId: TileId;
  model: TileModel;
  today: string;
  /** Loại phí đang lọc. */
  fee: string | null;
  onFee: (id: string | null) => void;
}) {
  const draw = () => {
    switch (tileId) {
      case 'cho-thue':
      case 'no-cu': return !!model.trend?.length && <TileFormView id={tileId} form="cot-thang" model={model} size="rong" />;
      case 'tien-quy': return (!!model.groups?.length || !!model.landlord) && <TileFormView id={tileId} form="so-quy" model={model} size="lon" />;
      case 'loi-nhuan': return model.rows.length > 0 && <TileFormView id={tileId} form="thu-chi" model={model} size="rong" />;
      case 'mat-mang': return !!model.sites?.length && <TileFormView id={tileId} form="khoi-toa" model={model} size="rong" />;
      case 'luong':
      case 'chu-nha': return model.progress && <TileFormView id={tileId} form="tien-do" model={model} size="rong" />;
      case 'chua-thu':
      case 'chua-ghi-so':
      case 'chua-lap-hd':
      case 'diem-danh': return model.progress && <Collected progress={model.progress} />;
      case 'het-han': return model.value > 0 && <Horizon model={model} today={today} />;
      case 'chi-phi': return !!model.meters?.length && <FeeButtons meters={model.meters} chosen={fee} onChoose={onFee} />;
      default: return null;
    }
  };
  const figure = draw();
  return figure ? <div className="bc-q-figure">{figure}</div> : null;
}
