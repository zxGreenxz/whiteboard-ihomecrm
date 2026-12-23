import type { CSSProperties } from 'react';
import {
  closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowUp, GripVertical, RotateCcw } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { BOARD_PRESETS, changeTile, defaultLayout, moveTile, onlyTiles, sameLayout } from './boardPreferences';
import { FORM_LABELS, FORM_SIZES, SIZE_LABELS, SIZE_SPAN, TILE_CATALOG } from './tileCatalog';
import type { BoardColumns, BoardLayout, TileForm, TileLayout, TileSize } from './types';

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
  index: number;
  count: number;
  onMove: (from: number, to: number) => void;
  onChange: (patch: Partial<Omit<TileLayout, 'id'>>) => void;
}

function SettingRow({ tile, index, count, onMove, onChange }: RowProps) {
  const spec = TILE_CATALOG[tile.id];
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: tile.id });
  return (
    <li
      ref={setNodeRef} className="bc-set" data-dragging={isDragging || undefined} data-hidden={tile.hidden || undefined}
      style={{ transform: CSS.Transform.toString(transform), transition }}
    >
      <button type="button" className="bc-grip" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Kéo để đổi chỗ ô ${spec.title}`}>
        <GripVertical aria-hidden="true" />
      </button>
      <div className="bc-set-main">
        <div className="bc-set-title">
          <label htmlFor={`bc-hien-${tile.id}`}>{spec.title}</label>
          <Switch id={`bc-hien-${tile.id}`} checked={!tile.hidden} onCheckedChange={(shown) => onChange({ hidden: !shown })} aria-label={`Hiện ô ${spec.title}`} />
        </div>
        {!tile.hidden && (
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
            <span className="bc-set-moves">
              <button type="button" disabled={index === 0} onClick={() => onMove(index, index - 1)} aria-label={`Đưa ô ${spec.title} lên trước`}>
                <ArrowUp aria-hidden="true" />
              </button>
              <button type="button" disabled={index === count - 1} onClick={() => onMove(index, index + 1)} aria-label={`Đưa ô ${spec.title} ra sau`}>
                <ArrowDown aria-hidden="true" />
              </button>
            </span>
          </div>
        )}
      </div>
    </li>
  );
}

const COLUMNS: readonly BoardColumns[] = [3, 4];

export interface BoardSettingsProps {
  /** Bố cục đang chỉnh, chỉ gồm ô người dùng được xem. */
  layout: BoardLayout;
  saved: BoardLayout;
  saving: boolean;
  error: string | null;
  onChange: (layout: BoardLayout) => void;
  onSave: () => void;
  onCancel: () => void;
}

export function BoardSettings({ layout, saved, saving, error, onChange, onSave, onCancel }: BoardSettingsProps) {
  const { tiles } = layout;
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const allowed = new Set(tiles.map((tile) => tile.id));
  const drop = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    onChange(moveTile(layout, tiles.findIndex((tile) => tile.id === active.id), tiles.findIndex((tile) => tile.id === over.id)));
  };
  const dirty = !sameLayout(layout, saved);
  return (
    <aside className="bc-settings" aria-label="Sắp xếp ô">
      <header>
        <h2>Sắp xếp ô</h2>
        <p>Đổi ở đây, bảng bên cạnh đổi theo ngay. Bấm Lưu để giữ lại.</p>
      </header>
      <div className="bc-settings-scroll">
        <h3>Bộ khung có sẵn</h3>
        <div className="bc-presets">
          {BOARD_PRESETS.map((preset) => {
            const shown = onlyTiles(preset.layout, allowed);
            return (
              <button key={preset.id} type="button" aria-pressed={sameLayout(layout, shown)} onClick={() => onChange(shown)}>
                <LayoutThumb layout={shown} />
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
        <h3>Từng ô</h3>
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={drop}>
          <SortableContext items={tiles.map((tile) => tile.id)} strategy={verticalListSortingStrategy}>
            <ol className="bc-sets">
              {tiles.map((tile, index) => (
                <SettingRow
                  key={tile.id} tile={tile} index={index} count={tiles.length}
                  onMove={(from, to) => onChange(moveTile(layout, from, to))}
                  onChange={(patch) => onChange(changeTile(layout, tile.id, patch))}
                />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
        <button type="button" className="bc-reset" onClick={() => onChange(onlyTiles(defaultLayout(), allowed))}>
          <RotateCcw aria-hidden="true" /> Về bố cục ban đầu
        </button>
      </div>
      <footer>
        {error && <p role="alert">{error}</p>}
        <button type="button" className="bc-secondary" onClick={onCancel}>Huỷ</button>
        <button type="button" className="bc-primary" onClick={onSave} disabled={saving || !dirty}>{saving ? 'Đang lưu' : 'Lưu'}</button>
      </footer>
    </aside>
  );
}
