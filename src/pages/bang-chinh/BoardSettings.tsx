import { useEffect, useRef, type CSSProperties } from 'react';
import {
  closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowUp, GripVertical, RotateCcw } from 'lucide-react';
import { FaceSwitch } from './BoardHeader';
import { BOARD_PRESETS, changeTile, defaultLayout, moveTile, onlyTiles, sameBoard, sameLayout, showTile } from './boardPreferences';
import { FORM_LABELS, FORM_SIZES, SIZE_LABELS, SIZE_SPAN, TILE_CATALOG } from './tileCatalog';
import type { Board, BoardColumns, BoardFace, BoardLayout, TileForm, TileId, TileLayout, TileSize } from './types';

/** Hình thu nhỏ của một bộ khung, vẽ từ chính dữ liệu của bộ khung đó. */
function LayoutThumb({ layout }: { layout: BoardLayout }) {
  return (
    <span className="bc-thumb" aria-hidden="true" style={{ '--bc-columns': layout.columns } as CSSProperties}>
      {layout.tiles.filter((tile) => !tile.hidden).map((tile) => (
        <i
          key={tile.id}
          data-tone={TILE_CATALOG[tile.id].tone}
          style={{ '--bc-w': SIZE_SPAN[tile.size].cols, '--bc-h': SIZE_SPAN[tile.size].rows } as CSSProperties}
        />
      ))}
    </span>
  );
}

interface RowProps {
  tile: TileLayout;
  /** Ô đang hiện đứng ngay trước và ngay sau. */
  before: TileId | undefined;
  after: TileId | undefined;
  onMove: (id: TileId, to: TileId) => void;
  onChange: (patch: Partial<Omit<TileLayout, 'id'>>) => void;
}

function ShownRow({ tile, before, after, onMove, onChange }: RowProps) {
  const spec = TILE_CATALOG[tile.id];
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: tile.id });
  return (
    <li
      ref={setNodeRef} className="bc-set" data-dragging={isDragging || undefined}
      style={{ transform: CSS.Transform.toString(transform), transition }}
    >
      <div className="bc-set-title">
        <button type="button" className="bc-grip" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Kéo để đổi chỗ ô ${spec.title}`}>
          <GripVertical aria-hidden="true" />
        </button>
        <b>{spec.title}</b>
        <button type="button" className="bc-step" disabled={!before} onClick={() => before && onMove(tile.id, before)} aria-label={`Đưa ô ${spec.title} lên trước`}>
          <ArrowUp aria-hidden="true" />
        </button>
        <button type="button" className="bc-step" disabled={!after} onClick={() => after && onMove(tile.id, after)} aria-label={`Đưa ô ${spec.title} ra sau`}>
          <ArrowDown aria-hidden="true" />
        </button>
        <button type="button" className="bc-hide" onClick={() => onChange({ hidden: true })} aria-label={`Ẩn ô ${spec.title}`}>Ẩn</button>
      </div>
      <div className="bc-set-fields">
        <label>
          <span>Dạng</span>
          <select value={tile.form} onChange={(event) => onChange({ form: event.target.value as TileForm })}>
            {spec.forms.map((form) => <option key={form} value={form}>{FORM_LABELS[form]}</option>)}
          </select>
        </label>
        <label>
          <span>Cỡ</span>
          <select value={tile.size} onChange={(event) => onChange({ size: event.target.value as TileSize })}>
            {FORM_SIZES[tile.form].map((size) => <option key={size} value={size}>{SIZE_LABELS[size]}</option>)}
          </select>
        </label>
      </div>
    </li>
  );
}

const COLUMNS: readonly BoardColumns[] = [3, 4];

export interface BoardSettingsProps {
  /** Các mặt người này được xem. */
  faces: readonly BoardFace[];
  face: BoardFace;
  onFace: (face: BoardFace) => void;
  /** Bố cục đang chỉnh, chỉ gồm ô người dùng được xem. */
  draft: Board;
  saved: Board;
  saving: boolean;
  error: string | null;
  onChange: (layout: BoardLayout) => void;
  onSave: () => void;
  onCancel: () => void;
}

export function BoardSettings({ faces, face, onFace, draft, saved, saving, error, onChange, onSave, onCancel }: BoardSettingsProps) {
  const layout = draft[face];
  const { tiles } = layout;
  const shown = tiles.filter((tile) => !tile.hidden);
  const spare = tiles.filter((tile) => tile.hidden);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const allowed = new Set(tiles.map((tile) => tile.id));
  const place = (id: unknown) => tiles.findIndex((tile) => tile.id === id);
  const drop = ({ active, over }: DragEndEvent) => {
    if (over && active.id !== over.id) onChange(moveTile(layout, place(active.id), place(over.id)));
  };
  const dirty = !sameBoard(draft, saved);

  // Bấm Ẩn hay Thêm thì chính nút vừa bấm biến mất; người dùng bàn phím phải còn đứng trong khung này.
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) panel.current?.focus({ preventScroll: true });
  }, [layout]);

  return (
    <aside className="bc-settings" aria-label="Thêm bớt ô" ref={panel} tabIndex={-1}>
      <header>
        <h2>Thêm bớt ô</h2>
        <p>Đổi xong bấm Lưu để giữ lại.</p>
        {faces.length > 1 && <FaceSwitch faces={faces} face={face} onFace={onFace} label="Chọn mặt bảng để sửa" short />}
      </header>
      <div className="bc-settings-scroll">
        <h3>Có thể thêm</h3>
        {spare.length === 0 ? <p className="bc-empty">Mọi ô của mặt này đang hiện.</p> : (
          <ul className="bc-spares">
            {spare.map((tile) => {
              const spec = TILE_CATALOG[tile.id];
              return (
                <li key={tile.id}>
                  <span><b>{spec.title}</b><small>{spec.brief}</small></span>
                  <button type="button" className="bc-primary" onClick={() => onChange(showTile(layout, tile.id))} aria-label={`Thêm ô ${spec.title}`}>Thêm</button>
                </li>
              );
            })}
          </ul>
        )}
        <h3 role="status">Đang hiện {shown.length} ô</h3>
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={drop}>
          <SortableContext items={shown.map((tile) => tile.id)} strategy={verticalListSortingStrategy}>
            <ol className="bc-sets">
              {shown.map((tile, index) => (
                <ShownRow
                  key={tile.id} tile={tile} before={shown[index - 1]?.id} after={shown[index + 1]?.id}
                  onMove={(id, to) => onChange(moveTile(layout, place(id), place(to)))}
                  onChange={(patch) => onChange(changeTile(layout, tile.id, patch))}
                />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
        <h3>Bộ khung có sẵn</h3>
        <div className="bc-presets">
          {BOARD_PRESETS.filter((preset) => preset.face === face).map((preset) => {
            const mine = onlyTiles(preset.layout, allowed);
            return (
              <button key={preset.id} type="button" aria-pressed={sameLayout(layout, mine)} onClick={() => onChange(mine)}>
                <LayoutThumb layout={mine} />
                <b>{preset.title}</b>
                <span>{preset.hint}</span>
              </button>
            );
          })}
        </div>
        <h3 id="bc-so-cot">Mỗi hàng có</h3>
        <div className="bc-columns-pick" role="group" aria-labelledby="bc-so-cot">
          {COLUMNS.map((columns) => (
            <button key={columns} type="button" aria-pressed={layout.columns === columns} onClick={() => onChange({ ...layout, columns })}>
              {columns} ô
            </button>
          ))}
        </div>
        <button type="button" className="bc-reset" onClick={() => onChange(onlyTiles(defaultLayout(face), allowed))}>
          <RotateCcw aria-hidden="true" /> Về bố cục ban đầu
        </button>
      </div>
      <footer>
        {error && <p role="alert">{error}</p>}
        <button type="button" className="bc-primary" onClick={onSave} disabled={saving || !dirty}>{saving ? 'Đang lưu' : 'Lưu'}</button>
        <button type="button" className="bc-secondary" onClick={onCancel}>Huỷ</button>
      </footer>
    </aside>
  );
}
