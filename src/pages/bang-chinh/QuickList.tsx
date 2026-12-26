import { Fragment, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { PermsLike } from '@/lib/permissionCheck';
import { formatCount, fullMoney, shortMoney } from './format';
import { roomLabel } from './metrics';
import { UnpaidDetails } from './UnpaidDetails';
import {
  feeOf, NOTHING, rowAction, rowOpen, rowText, SEARCH_HINT, searchRows, SHORT_DEPOSITS, usableFilters, type OpenRequest,
} from './quickView';
import { TILE_CATALOG } from './tileCatalog';
import type { TileId, TileModel, TileRow } from './types';

const ROWS_FIRST = 10;

function meaningOf(tileId: TileId, model: TileModel) {
  const spec = TILE_CATALOG[tileId];
  return model.landlord && spec.meaningWhenSeparated ? spec.meaningWhenSeparated : spec.meaning;
}

interface QuickRowProps {
  tileId: TileId;
  row: TileRow;
  model: TileModel;
  today: string;
  perms: PermsLike;
  page: string;
  /** Phần lớn nhất trong danh sách, để thanh của dòng đầu dài hết bề ngang. */
  most: number;
  onOpen: (request: OpenRequest) => void;
}

/** Bấm tên mở hồ sơ, bấm nút bên phải vào thẳng việc. */
function QuickRow({ tileId, row, model, today, perms, page, most, onOpen }: QuickRowProps) {
  const text = rowText(tileId, row, model, today);
  const action = rowAction(tileId, row, perms, page);
  return (
    <li>
      <button type="button" className="bc-q-row" onClick={() => onOpen(rowOpen(tileId, row, perms, page))}>
        <span>
          <b>{row.label}</b>
          {text.sub && <small>{text.sub}</small>}
          {text.share !== undefined && <i style={{ width: `${(text.share / most) * 100}%` }} aria-hidden="true" />}
        </span>
        <span data-late={row.late || undefined}>
          {text.figure && <b>{text.figure}</b>}
          {text.hint && <small>{text.hint}</small>}
        </span>
      </button>
      <button type="button" className="bc-q-do" aria-label={`${action.label} ${row.label}`} onClick={() => onOpen(action.open)}>{action.label}</button>
    </li>
  );
}

export interface QuickListProps {
  tileId: TileId;
  model: TileModel;
  today: string;
  perms: PermsLike;
  /** Trang chính mở ra từ ô này. */
  page: string;
  pageTitle: string;
  /** Loại phí đang chọn ở hình phía trên. */
  fee: string | null;
  /** Đang bật ô tìm. */
  searching: boolean;
  onOpen: (request: OpenRequest) => void;
}

export function QuickList({ tileId, model, today, perms, page, pageTitle, fee, searching, onOpen }: QuickListProps) {
  const [wantedFilter, setWantedFilter] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [all, setAll] = useState(false);
  // Ô đếm phòng, còn tìm và lọc theo từng hoá đơn của đúng khách.
  const everything = useMemo(() => model.unpaid?.invoices.map((invoice): TileRow => ({
    id: invoice.id, label: roomLabel(invoice.buildingName, invoice.roomName),
    detail: invoice.customer, code: [invoice.invoiceNumber, invoice.contractNumber].join(' '),
    group: invoice.status === 'partial' ? 'dong-thieu' : 'chua-dong',
  })) ?? [...model.rows, ...(model.soon ?? [])], [model]);
  const rows = useMemo(() => (fee ? everything.filter((row) => feeOf(row) === fee) : everything), [everything, fee]);
  // Danh sách chỉ là phần đầu thì số đếm của từng nhóm sẽ thiếu, nên không ghi số.
  const beyond = Math.max(0, (model.rowsTotal ?? model.rows.length) - model.rows.length);
  const filters = usableFilters(tileId, rows);
  const filter = filters.find((item) => item.id === wantedFilter) ?? filters[0];
  const matched = searchRows(filter ? rows.filter(filter.match) : rows, searching ? search : '');
  const invoiceIds = model.unpaid && new Set(matched.map((row) => row.id));
  const shown = all ? matched : matched.slice(0, ROWS_FIRST);
  const most = Math.max(1, ...model.rows.map((row) => (model.value > 0 ? ((row.amount ?? 0) / model.value) * 100 : 0)));
  const short = tileId === 'cho-coc' ? model.side : undefined;
  return (
    <>
      {(filters.length > 0 || searching) && (
        <div className="bc-q-narrow">
          {filters.length > 0 && (
            <div className="bc-q-filters" role="group" aria-label="Lọc nhanh">
              {filters.map((item) => (
                <button
                  type="button" key={item.id} aria-pressed={item === filter}
                  onClick={() => { setWantedFilter(item.id); setAll(false); }}
                >
                  {model.unpaid && item.id === 'dong-thieu' ? 'Một phần' : item.label}
                  {beyond === 0 && <span>{formatCount(rows.filter(item.match).length)}</span>}
                </button>
              ))}
            </div>
          )}
          {searching && (
            <label className="bc-q-search">
              <Search aria-hidden="true" />
              <input
                type="search" autoFocus value={search} onChange={(event) => { setSearch(event.target.value); setAll(false); }}
                onKeyDown={(event) => { if (event.key === 'Escape' && search) event.stopPropagation(); }}
                aria-label="Tìm trong danh sách" placeholder={SEARCH_HINT[tileId] ?? 'Tìm phòng, toà hoặc tên'}
              />
            </label>
          )}
        </div>
      )}
      <div className="bc-q-body">
        {invoiceIds && matched.length > 0 && model.unpaid && (
          <UnpaidDetails invoices={model.unpaid.invoices} visibleIds={invoiceIds}
            perms={perms} onOpenPath={(path) => onOpen({ path })} />
        )}
        {!model.unpaid && shown.length > 0 && (
          <ul className="bc-q-rows" aria-label={TILE_CATALOG[tileId].title}>
            {shown.map((row, index) => (
              <Fragment key={row.id}>
                {tileId === 'tien-quy' && model.landlord && shown[index - 1]?.group !== row.group && (
                  <li className="bc-cash-group">{row.group === 'landlord' ? 'Giữ hộ chủ nhà' : 'Tiền công ty'}</li>
                )}
                <QuickRow tileId={tileId} row={row} model={model} today={today} perms={perms} page={page} most={most} onOpen={onOpen} />
              </Fragment>
            ))}
          </ul>
        )}
        {!model.unpaid && matched.length > shown.length && (
          <button type="button" className="bc-more" onClick={() => setAll(true)}>Xem thêm {formatCount(matched.length - shown.length)} dòng</button>
        )}
        {matched.length === shown.length && shown.length > 0 && beyond > 0 && (
          <p className="bc-empty">Còn {formatCount(beyond)} dòng nữa, mở trang {pageTitle} để xem hết.</p>
        )}
        {everything.length > 0 && matched.length === 0 && (
          <p className="bc-empty">{searching && search.trim() ? 'Không có dòng nào khớp. Thử xoá chữ tìm hoặc chọn nhóm khác.' : `${NOTHING[tileId]}.`}</p>
        )}
        {everything.length === 0 && (
          <div className="bc-q-nothing">
            <b>{NOTHING[tileId]}</b>
            <p>{meaningOf(tileId, model)}</p>
          </div>
        )}
        {short && (
          <div className="bc-q-beside">
            <span>
              <b>{formatCount(short.value)} hợp đồng còn thiếu cọc</b>
              <small>Đã ký rồi, bấm để xem ai còn thiếu bao nhiêu</small>
            </span>
            <button type="button" className="bc-q-do" aria-label="Xem hợp đồng còn thiếu cọc" onClick={() => onOpen(SHORT_DEPOSITS)}>Xem</button>
          </div>
        )}
      </div>
    </>
  );
}

/** Những số chưa thấy ở đầu ngăn, rồi từng toà (hoặc từng người giữ sổ) một thanh. */
export function QuickNumbers({ tileId, model }: { tileId: TileId; model: TileModel }) {
  const groups = model.groups ?? [];
  const most = Math.max(1, ...groups.map((group) => group.value));
  const by = `Theo ${model.groupsBy?.toLocaleLowerCase('vi') ?? 'toà nhà'}`;
  return (
    <div className="bc-q-body">
      {model.facts.length > 0 && (
        <dl className="bc-q-facts">
          {model.facts.map((fact) => <div key={fact.label}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}
        </dl>
      )}
      {groups.length > 1 && (
        <section className="bc-q-buildings" aria-label={by}>
          <h3>{by}</h3>
          {groups.map((group) => (
            <p key={group.id} title={model.groupsKind === 'money' ? fullMoney(group.value) : undefined}>
              <span>{group.label}</span>
              <i aria-hidden="true"><i style={{ width: `${Math.max(0, group.value / most) * 100}%` }} /></i>
              <b>{model.groupsKind === 'money' ? shortMoney(group.value) : `${formatCount(group.value)} ${model.unit}`}</b>
            </p>
          ))}
        </section>
      )}
      <p className="bc-q-meaning">{meaningOf(tileId, model)}</p>
    </div>
  );
}
