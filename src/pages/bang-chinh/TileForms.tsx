import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { formatCount, formatValue, shortMoney } from './format';
import { roomStateWord } from './metrics';
import { isTall } from './tileCatalog';
import type { MapBuilding, RoomState, SiteState, TileForm, TileId, TileMeter, TileModel, TileRow, TileSize } from './types';
import { fixedRoom, useFit, useRoomResize } from './useFit';

interface FormProps {
  model: TileModel;
  size: TileSize;
}

const isWide = (size: TileSize) => size === 'lon' || size === 'rong';
/** Ô rộng mà danh sách đủ dài thì chia hai cột, khi phần dành cho hình cũng đủ rộng (xem bang-chinh.css). */
const twoColumns = (size: TileSize, total: number) => (isWide(size) && total > 3 ? 2 : 1);
const percent = (part: number, whole: number) => (whole > 0 ? Math.min(100, Math.max(0, (part / whole) * 100)) : 0);

// ── Sơ đồ phòng ─────────────────────────────────────────────────────────────

const LEGEND: readonly RoomState[] = ['trong', 'sap-trong', 'cho-coc', 'cho-ky', 'dang-o'];
const cap = (text: string) => text.charAt(0).toLocaleUpperCase('vi') + text.slice(1);

/** Thử từ lớn tới nhỏ, lấy cỡ đầu tiên mà mọi phòng đều nằm gọn trong ô. */
const CELL_SIZES = [13, 12, 11, 10, 9, 8, 7];

type MapProps = { map: readonly MapBuilding[] };

function useStateCounts(map: readonly MapBuilding[]) {
  return useMemo(() => {
    const total: Partial<Record<RoomState, number>> = {};
    for (const building of map) for (const room of building.rooms) total[room.state] = (total[room.state] ?? 0) + 1;
    return LEGEND.flatMap((state) => (total[state] ? [{ state, count: total[state] }] : []));
  }, [map]);
}

/** Chú thích màu kèm số phòng của từng tình trạng. */
export function MapLegend({ map }: MapProps) {
  return (
    <ul className="bc-legend">
      {useStateCounts(map).map(({ state, count }) => (
        <li key={state}><i className="bc-cell" data-state={state} />{cap(roomStateWord(state))} {formatCount(count)}</li>
      ))}
    </ul>
  );
}

/** Mỗi phòng một ô màu, gom theo toà. Rê chuột vào ô thì hiện tên phòng và tình trạng. */
export function RoomMap({ map }: MapProps) {
  const box = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const fitCells = useCallback(() => {
    const node = grid.current;
    if (!node) return;
    node.style.removeProperty('--bc-cell');
    if (!fixedRoom(node)) return;
    for (const pixels of CELL_SIZES) {
      node.style.setProperty('--bc-cell', `${pixels}px`);
      if (node.scrollHeight <= node.clientHeight && node.scrollWidth <= node.clientWidth) return;
    }
  }, []);
  useLayoutEffect(fitCells, [fitCells, map]);
  useRoomResize(grid, map.length > 0, fitCells);
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const summary = useStateCounts(map).map(({ state, count }) => `${formatCount(count)} ${roomStateWord(state)}`).join(', ');
  const show = (event: PointerEvent<HTMLDivElement>) => {
    const cell = (event.target as Element).closest<HTMLElement>('[data-tip]');
    const frame = box.current?.getBoundingClientRect();
    if (!cell || !frame) { setTip(null); return; }
    const at = cell.getBoundingClientRect();
    const x = Math.min(Math.max(at.left - frame.left + at.width / 2, 96), Math.max(96, frame.width - 96));
    setTip({ text: cell.dataset.tip ?? '', x, y: at.top - frame.top });
  };
  return (
    <div className="bc-map" ref={box} onPointerOver={show} onPointerLeave={() => setTip(null)}>
      <div className="bc-map-grid" ref={grid} role="img" aria-label={`Sơ đồ phòng theo toà: ${summary}`}>
        {map.map((building) => (
          <div className="bc-map-building" key={building.id}>
            <span className="bc-map-name" title={building.name}>{building.name}</span>
            <span className="bc-map-rooms">
              {building.rooms.map((room) => (
                <i
                  key={room.id}
                  className="bc-cell"
                  data-state={room.state}
                  data-tip={`${room.label}: ${roomStateWord(room.state)}${room.note ? `. ${room.note}` : ''}`}
                />
              ))}
            </span>
          </div>
        ))}
      </div>
      {tip && <span className="bc-tip" style={{ left: tip.x, top: tip.y }} aria-hidden="true">{tip.text}</span>}
    </div>
  );
}

// ── Thanh theo toà ──────────────────────────────────────────────────────────

function BuildingBars({ model, size, tone }: FormProps & { tone: 'loss' | 'work' }) {
  const groups = model.groups ?? [];
  const { ref, count } = useFit<HTMLDivElement>(groups.length, { nho: 3, rong: 6, cao: 8, lon: 14 }[size]);
  const shown = groups.slice(0, count);
  const hidden = groups.slice(count);
  const most = Math.max(1, ...groups.map((group) => group.value));
  const kind = model.groupsKind ?? 'count';
  if (!groups.length) return null;
  return (
    <div className="bc-bars" ref={ref} data-columns={twoColumns(size, groups.length)} data-tone={tone}>
      {shown.map((group) => (
        <div className="bc-bar" key={group.id}>
          <span className="bc-bar-name" title={group.label}>{group.label}</span>
          <span className="bc-bar-track"><i style={{ width: `${percent(group.value, most)}%` }} /></span>
          <span className="bc-bar-value">{kind === 'money' ? shortMoney(group.value) : formatCount(group.value)}</span>
        </div>
      ))}
      {hidden.length > 0 && (
        <p className="bc-rest" data-rest>
          và {formatCount(hidden.length)} toà nữa<span>, {formatValue(kind, hidden.reduce((sum, group) => sum + group.value, 0), model.unit)}</span>
        </p>
      )}
    </div>
  );
}

/** Sáu cột đứng cạnh nhau thì phải cùng một đơn vị: luôn là triệu, kể cả khi một cột lên tới tỷ. */
const inMillions = (value: number): string =>
  (value / 1_000_000).toLocaleString('vi-VN', { maximumFractionDigits: Math.abs(value) >= 100_000_000 ? 0 : 1 });

// ── Cột sáu tháng ───────────────────────────────────────────────────────────

function MonthColumns({ model }: FormProps) {
  const trend = model.trend ?? [];
  const most = Math.max(1, ...trend.map((point) => point.value));
  const kind = model.trendKind ?? 'count';
  return (
    <div className="bc-columns" data-kind={kind} role="img" aria-label={trend.map((point) => `${point.label} ${formatValue(kind, point.value)}`).join(', ')}>
      {trend.map((point, index) => (
        <span className="bc-column" key={point.month} data-now={index === trend.length - 1 || undefined} title={formatValue(kind, point.value)}>
          <b>{kind === 'money' ? inMillions(point.value) : formatCount(point.value)}</b>
          <span className="bc-column-track"><i style={{ height: `${percent(point.value, most)}%` }} /></span>
          <span>{point.label}</span>
        </span>
      ))}
    </div>
  );
}

/** Tên toà dài thì rút tên toà, số phòng luôn còn nguyên. */
function RowLabel({ row }: { row: TileRow }) {
  const building = row.buildingName;
  if (!building || !row.label.startsWith(`${building} `)) return <>{row.label}</>;
  return <span className="bc-room"><span>{building}</span><span>{row.label.slice(building.length + 1)}</span></span>;
}

// ── Thẻ phòng ───────────────────────────────────────────────────────────────

function RoomChips({ model, size }: FormProps) {
  const total = model.rowsTotal ?? model.rows.length;
  const { ref, count } = useFit<HTMLUListElement>(total, { nho: 5, rong: 14, cao: 17, lon: 38 }[size], true);
  const shown = model.rows.slice(0, count);
  if (!shown.length) return null;
  return (
    <ul className="bc-chips" ref={ref}>
      {shown.map((row) => (
        <li key={row.id} data-late={row.late || undefined} title={[row.label, row.detail, row.hint].filter(Boolean).join(', ')}><RowLabel row={row} /></li>
      ))}
      {total > shown.length && <li className="bc-chip-rest" data-rest>+{formatCount(total - shown.length)}</li>}
    </ul>
  );
}

// ── Danh sách ───────────────────────────────────────────────────────────────

function RowFigure({ row }: { row: TileRow }) {
  if (row.amount !== undefined) return <>{shortMoney(row.amount)}</>;
  // Ô hẹp bỏ chữ «giữ», «hạn», «chờ», «trễ» cho đủ chỗ; «còn», «quá» thì phải giữ vì đổi hẳn nghĩa.
  const [, verb, rest] = /^(giữ |hạn |chờ |trễ )(.+)$/.exec(row.hint ?? '') ?? [];
  return rest ? <><i>{verb}</i>{rest}</> : <>{row.hint}</>;
}

function RowList({ model, size }: FormProps) {
  const total = model.rowsTotal ?? model.rows.length;
  const { ref, count } = useFit<HTMLDivElement>(total, { nho: 3, rong: 6, cao: 6, lon: 12 }[size], false, !!model.landlord);
  const shown = model.rows.slice(0, count);
  if (!shown.length) return null;
  return (
    <div className="bc-list" ref={ref} data-columns={twoColumns(size, total)}>
      {shown.map((row) => (
        <div className="bc-row" key={row.id} data-late={row.late || undefined}>
          <span className="bc-row-name">
            <b title={row.label}><RowLabel row={row} /></b>
            {row.detail && isTall(size) && <small>{row.detail}</small>}
          </span>
          <span className="bc-row-figure" data-kind={row.amount === undefined ? 'chu' : 'tien'}><RowFigure row={row} /></span>
        </div>
      ))}
      {total > shown.length && <p className="bc-rest" data-rest>và {formatCount(total - shown.length)} nữa</p>}
    </div>
  );
}

// ── Tiến độ ─────────────────────────────────────────────────────────────────

/** Vài chục mục trở xuống thì mỗi mục một khối, nhìn là đếm được còn bao nhiêu; nhiều hơn thì một thanh liền. */
const BLOCKS_AT_MOST = 40;

function ProgressBar({ model }: FormProps) {
  const progress = model.progress;
  if (!progress) return null;
  const blocks = model.blocks && model.blocks.length <= BLOCKS_AT_MOST ? model.blocks : null;
  return (
    <div className="bc-progress">
      {blocks ? (
        <span className="bc-blocks">
          {blocks.map((block) => <i key={block.id} data-done={block.done || undefined} title={`${block.label}: ${block.done ? 'đã trả' : 'chưa trả'}`} />)}
        </span>
      ) : (
        <span className="bc-track"><i style={{ width: `${percent(progress.done, progress.total)}%` }} /></span>
      )}
      <span>{formatCount(progress.done)} trên {formatCount(progress.total)} {progress.label}</span>
    </div>
  );
}

function ProgressRing({ model, size }: FormProps) {
  const progress = model.progress;
  if (!progress) return null;
  const part = percent(progress.done, progress.total);
  const radius = 42;
  const round = 2 * Math.PI * radius;
  return (
    <div className="bc-ring" data-large={isTall(size) || undefined}>
      <svg viewBox="0 0 100 100" role="img" aria-label={`${formatCount(progress.done)} trên ${formatCount(progress.total)} ${progress.label}`}>
        <circle className="bc-ring-track" cx="50" cy="50" r={radius} />
        {part > 0 && (
          <circle
            className="bc-ring-fill" cx="50" cy="50" r={radius}
            strokeDasharray={`${(part / 100) * round} ${round}`} transform="rotate(-90 50 50)"
          />
        )}
        <text x="50" y="57" textAnchor="middle">{Math.floor(part)}%</text>
      </svg>
      <span>{formatCount(progress.done)}/{formatCount(progress.total)} {progress.label}</span>
    </div>
  );
}

// ── Từng loại phí ───────────────────────────────────────────────────────────

function FeeMeters({ model, size }: FormProps) {
  const all = model.meters ?? [];
  const { ref, count } = useFit<HTMLDivElement>(all.length, { nho: 4, rong: 8, cao: 12, lon: 12 }[size]);
  // Không đủ chỗ cho mọi loại phí thì loại còn nợ nhiều nhất đứng trước, loại đã trả xong đứng cuối.
  const isDone = (meter: TileMeter) => Number(meter.done >= meter.total);
  const meters = count >= all.length ? all : [...all].sort((a, b) => isDone(a) - isDone(b) || b.due - a.due).slice(0, count);
  if (!all.length) return null;
  return (
    <div className="bc-meters" ref={ref} data-columns={twoColumns(size, all.length)}>
      {meters.map((meter) => (
        <div className="bc-meter" key={meter.id} data-done={meter.done >= meter.total || undefined}>
          <span className="bc-meter-name">{meter.label}</span>
          <span className="bc-track"><i style={{ width: `${percent(meter.done, meter.total)}%` }} /></span>
          <span className="bc-meter-count">{formatCount(meter.done)}/{formatCount(meter.total)}</span>
          {size === 'lon' && (
            <span className="bc-meter-due">
              {meter.done >= meter.total ? 'Xong' : meter.due > 0 ? shortMoney(meter.due) : 'Chưa có số'}
            </span>
          )}
        </div>
      ))}
      {all.length > meters.length && <p className="bc-rest" data-rest>và {formatCount(all.length - meters.length)} loại nữa</p>}
    </div>
  );
}

// ── Trục ngày ───────────────────────────────────────────────────────────────

const HORIZON = 30;

function DayAxis({ model }: FormProps) {
  const upcoming = model.rows.filter((row) => row.days !== undefined && row.days >= 0 && row.days <= HORIZON);
  const byDay = new Map<number, TileRow[]>();
  for (const row of upcoming) byDay.set(row.days ?? 0, [...(byDay.get(row.days ?? 0) ?? []), row]);
  const most = Math.max(1, ...[...byDay.values()].map((rows) => rows.length));
  return (
    <div className="bc-axis">
      {!!model.overdue && <span className="bc-axis-late"><b>{formatCount(model.overdue)}</b> đã quá hạn</span>}
      <div className="bc-axis-body">
        <div className="bc-axis-days" role="img" aria-label={`${formatCount(upcoming.length)} hợp đồng hết hạn trong ${HORIZON} ngày tới`}>
          {[...byDay].map(([day, rows]) => (
            <i
              key={day}
              style={{ left: `${(day / HORIZON) * 100}%`, height: `${40 + (rows.length / most) * 60}%` } as CSSProperties}
              title={`${day === 0 ? 'Hôm nay' : `Còn ${day} ngày`}: ${rows.map((row) => row.label).join(', ')}`}
            />
          ))}
        </div>
        <div className="bc-axis-marks" aria-hidden="true"><span>Hôm nay</span><span>10</span><span>20</span><span>30 ngày</span></div>
      </div>
    </div>
  );
}

// ── Tiền trong quỹ ──────────────────────────────────────────────────────────

/** Đủ chỗ cho chừng này người giữ tiền, còn lại gộp vào một dòng. */
const HOLDERS_SHOWN = 4;

function LandlordFigure({ model }: Pick<FormProps, 'model'>) {
  return model.landlord && (
    <p className="bc-landlord">{model.landlord.label} <b>{shortMoney(model.landlord.value)}</b></p>
  );
}

/** Ai đang giữ bao nhiêu, và trả hết khoản của tháng này thì quỹ còn lại gì. */
function FundPicture({ model }: FormProps) {
  const groups = model.groups ?? [];
  const limit = model.landlord ? HOLDERS_SHOWN - 1 : HOLDERS_SHOWN;
  const shown = groups.length <= limit + 1 ? groups : groups.slice(0, limit);
  const hidden = groups.slice(shown.length);
  const most = Math.max(1, ...groups.map((group) => group.value));
  const { owed } = model;
  const left = owed ? model.value - owed.rent - owed.fees : 0;
  const parts = owed && owed.rent + owed.fees > 0 ? [
    { id: 'nha', label: 'Tiền nhà cho chủ', value: owed.rent },
    { id: 'phi', label: 'Chi phí', value: owed.fees },
    { id: 'du', label: 'Dư', value: left },
  ].filter((part) => part.value > 0) : [];
  return (
    <>
      <div className="bc-fund">
        <LandlordFigure model={model} />
        {shown.map((group) => (
          <div className="bc-fund-row" key={group.id}>
            <span title={group.label}>{group.label}</span>
            <span><i style={{ width: `${percent(group.value, most)}%` }} /></span>
            <b data-late={group.value < 0 || undefined}>{shortMoney(group.value)}</b>
          </div>
        ))}
        {hidden.length > 0 && (
          <p className="bc-rest">và {formatCount(hidden.length)} người nữa, {shortMoney(hidden.reduce((all, group) => all + group.value, 0))}</p>
        )}
      </div>
      {owed && (
        <div className="bc-owed">
          {owed.rent + owed.fees > 0 ? (
            <p>
              Còn phải trả tháng này <b>{shortMoney(owed.rent + owed.fees)}</b>, trả hết thì quỹ{' '}
              {left >= 0 ? 'dư' : 'thiếu'} <b data-state={left >= 0 ? 'du' : 'thieu'}>{shortMoney(Math.abs(left))}</b>
              {owed.unknown > 0 && `, chưa kể ${formatCount(owed.unknown)} khoản chưa có số tiền`}
            </p>
          ) : <p>{owed.unknown > 0 ? `Còn ${formatCount(owed.unknown)} khoản tháng này chưa có số tiền` : 'Tiền nhà và chi phí tháng này đã trả hết'}</p>}
          {parts.length > 0 && <>
            <span className="bc-owed-bar" aria-hidden="true">
              {parts.map((part) => <i key={part.id} data-part={part.id} style={{ flexGrow: part.value }} />)}
            </span>
            <ul>
              {parts.map((part) => <li key={part.id}><i data-part={part.id} />{part.label} {shortMoney(part.value)}</li>)}
            </ul>
          </>}
        </div>
      )}
    </>
  );
}

// ── Hai thanh thu và chi ────────────────────────────────────────────────────

function PairBars({ model }: FormProps) {
  const pair = model.pair ?? [];
  const most = Math.max(1, ...pair.map((item) => item.value));
  return (
    <>
    <LandlordFigure model={model} />
    <div className="bc-pair">
      {pair.map((item) => (
        <div key={item.id} data-part={item.id}>
          <span>{item.label}</span>
          <span className="bc-pair-track"><i style={{ width: `${percent(item.value, most)}%` }} /></span>
          <b>{shortMoney(item.value)}</b>
        </div>
      ))}
    </div>
    </>
  );
}

// ── Mỗi toà một khối ────────────────────────────────────────────────────────

const SITE_WORDS: Record<SiteState, string> = { off: 'mất mạng', weak: 'chập chờn', on: 'có mạng' };
const SITES_AT_MOST = 30;

function SiteBlocks({ model }: FormProps) {
  const sites = model.sites ?? [];
  const spoken = (['off', 'weak', 'on'] as const).flatMap((state) => {
    const count = sites.filter((site) => site.state === state).length;
    return count ? [`${formatCount(count)} toà ${SITE_WORDS[state]}`] : [];
  }).join(', ');
  return (
    <div className="bc-sites" role="img" aria-label={spoken} data-many={sites.length > SITES_AT_MOST || undefined}>
      {sites.map((site) => <i key={site.id} data-state={site.state} title={`${site.label}: ${SITE_WORDS[site.state]}`} />)}
    </div>
  );
}

/** Con số phụ bên phải, vd tiền cọc giữ lại của các phòng bỏ cọc. */
function SideFigure({ model }: FormProps) {
  const side = model.side;
  if (!side) return null;
  return (
    <div className="bc-side">
      <b>{formatValue(side.kind, side.value)}</b>
      <span>{side.label}</span>
    </div>
  );
}

function drawing({ id, form, model, size }: { id: TileId; form: TileForm; model: TileModel; size: TileSize }): ReactNode {
  const props = { model, size };
  switch (form) {
    case 'so-do': return <RoomMap map={model.map ?? []} />;
    case 'thanh-toa': return <BuildingBars {...props} tone={id === 'phong-trong' || id === 'tien-mat' ? 'loss' : 'work'} />;
    case 'cot-thang': return <MonthColumns {...props} />;
    case 'the-phong': return <RoomChips {...props} />;
    case 'danh-sach': return <RowList {...props} />;
    case 'tien-do': return <ProgressBar {...props} />;
    case 'vong': return <ProgressRing {...props} />;
    case 'tung-loai': return <FeeMeters {...props} />;
    case 'truc-ngay': return <DayAxis {...props} />;
    case 'so-quy': return <FundPicture {...props} />;
    case 'thu-chi': return <PairBars {...props} />;
    case 'khoi-toa': return <SiteBlocks {...props} />;
    case 'con-so': return <SideFigure {...props} />;
  }
}

export function TileFormView(props: { id: TileId; form: TileForm; model: TileModel; size: TileSize }) {
  // Không có dòng nào để vẽ thì nhường chỗ cho con số phụ, vd «41 hợp đồng thiếu cọc» khi chưa phòng nào chờ cọc.
  const listed = props.form === 'the-phong' || props.form === 'danh-sach' || props.form === 'thanh-toa';
  const form = listed && props.model.rows.length === 0 ? 'con-so' : props.form;
  if (form === 'con-so' && !props.model.side && !props.model.landlord) return null;
  return <div className="bc-form">
    {form !== 'so-quy' && form !== 'thu-chi' && <LandlordFigure model={props.model} />}
    {drawing({ ...props, form })}
  </div>;
}
