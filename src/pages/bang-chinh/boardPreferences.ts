import { z } from 'zod';
import { fitSize, TILE_CATALOG } from './tileCatalog';
import {
  TILE_FORMS, TILE_IDS, TILE_SIZES,
  type BoardColumns, type BoardLayout, type TileForm, type TileId, type TileLayout, type TileSize,
} from './types';

export const BOARD_PREF_KEY = 'bang-chinh.v1';

const savedTile = z.object({
  id: z.string(),
  form: z.string().optional(),
  size: z.string().optional(),
  hidden: z.boolean().optional(),
}).passthrough();
const savedBoard = z.object({ columns: z.number().optional(), tiles: z.array(savedTile) }).passthrough();
type SavedTile = z.infer<typeof savedTile>;
export interface SavedBoard {
  columns: number;
  tiles: SavedTile[];
}

const isTileId = (id: string): id is TileId => (TILE_IDS as readonly string[]).includes(id);
const isForm = (form: string | undefined): form is TileForm => !!form && (TILE_FORMS as readonly string[]).includes(form);
const isSize = (size: string | undefined): size is TileSize => !!size && (TILE_SIZES as readonly string[]).includes(size);

/**
 * Bảng gốc: ba hàng ba cột, chín ô bằng nhau. Hàng một là phòng, hàng hai là cọc, hàng ba là tiền.
 * Hai ô sau cùng không có trong chín ô nên mặc định ẩn, bật lên ở «Sắp xếp ô».
 */
const FIRST_NINE: readonly TileId[] = [
  'phong-trong', 'tien-mat', 'cho-thue',
  'cho-coc', 'cho-ky', 'bo-coc',
  'chua-thu', 'chi-phi', 'chu-nha',
];
const DEFAULT_ORDER: readonly TileId[] = [...FIRST_NINE, 'phieu-duyet', 'het-han'];

function defaultTile(id: TileId): TileLayout {
  const form = TILE_CATALOG[id].forms[0] ?? 'con-so';
  return { id, form, size: fitSize(form, 'nho'), hidden: !FIRST_NINE.includes(id) };
}

function normalise(tile: TileLayout): TileLayout {
  const forms = TILE_CATALOG[tile.id].forms;
  const form = forms.includes(tile.form) ? tile.form : forms[0] ?? 'con-so';
  return { ...tile, form, size: fitSize(form, tile.size) };
}

export const defaultLayout = (): BoardLayout => ({ columns: 3, tiles: DEFAULT_ORDER.map(defaultTile) });

/** Đọc bố cục đã lưu. Hỏng hoặc chưa lưu thì dùng bố cục gốc; ô mới ra sau này nối vào cuối. */
export function readLayout(value: unknown): BoardLayout {
  const parsed = savedBoard.safeParse(value);
  if (!parsed.success) return defaultLayout();
  const seen = new Set<TileId>();
  const tiles: TileLayout[] = [];
  for (const tile of parsed.data.tiles) {
    if (!isTileId(tile.id) || seen.has(tile.id)) continue;
    seen.add(tile.id);
    const base = defaultTile(tile.id);
    tiles.push(normalise({
      id: tile.id,
      form: isForm(tile.form) ? tile.form : base.form,
      size: isSize(tile.size) ? tile.size : base.size,
      hidden: tile.hidden === true,
    }));
  }
  for (const id of DEFAULT_ORDER) if (!seen.has(id)) tiles.push(defaultTile(id));
  return { columns: parsed.data.columns === 4 ? 4 : 3, tiles };
}

/** Giữ nguyên các ô mà bản đang chạy không biết (lưu từ bản mới hơn), để hạ bản không mất cài đặt. */
export function writeLayout(layout: BoardLayout, previous: unknown): SavedBoard {
  const parsed = savedBoard.safeParse(previous);
  const unknown = parsed.success ? parsed.data.tiles.filter((tile) => !isTileId(tile.id)) : [];
  return { columns: layout.columns, tiles: [...layout.tiles.map((tile) => ({ ...tile })), ...unknown] };
}

export function sameLayout(a: BoardLayout, b: BoardLayout): boolean {
  return a.columns === b.columns && a.tiles.length === b.tiles.length && a.tiles.every((tile, index) => {
    const other = b.tiles[index];
    return !!other && tile.id === other.id && tile.form === other.form && tile.size === other.size && tile.hidden === other.hidden;
  });
}

export function moveTile(layout: BoardLayout, from: number, to: number): BoardLayout {
  const tiles = [...layout.tiles];
  if (from === to || from < 0 || to < 0 || from >= tiles.length || to >= tiles.length) return layout;
  const [moved] = tiles.splice(from, 1);
  if (moved) tiles.splice(to, 0, moved);
  return { ...layout, tiles };
}

export function changeTile(layout: BoardLayout, id: TileId, patch: Partial<Omit<TileLayout, 'id'>>): BoardLayout {
  return { ...layout, tiles: layout.tiles.map((tile) => (tile.id === id ? normalise({ ...tile, ...patch }) : tile)) };
}

/** Chỉ giữ các ô người xem được phép thấy. */
export function onlyTiles(layout: BoardLayout, allowed: ReadonlySet<TileId>): BoardLayout {
  return { ...layout, tiles: layout.tiles.filter((tile) => allowed.has(tile.id)) };
}

// ── Bộ khung sẵn ────────────────────────────────────────────────────────────

export interface BoardPreset {
  id: string;
  title: string;
  hint: string;
  layout: BoardLayout;
}

function preset(columns: BoardColumns, rows: readonly [TileId, TileForm, TileSize][]): BoardLayout {
  const shown = rows.map(([id, form, size]) => normalise({ id, form, size, hidden: false }));
  const used = new Set(shown.map((tile) => tile.id));
  return { columns, tiles: [...shown, ...DEFAULT_ORDER.filter((id) => !used.has(id)).map((id) => ({ ...defaultTile(id), hidden: true }))] };
}

export const BOARD_PRESETS: readonly BoardPreset[] = [
  { id: 'ba-ba', title: 'Ba hàng ba cột', hint: 'Chín ô bằng nhau', layout: defaultLayout() },
  {
    id: 'nhieu-co', title: 'Nhiều cỡ', hint: 'Đủ 11 ô, có sơ đồ từng phòng',
    layout: preset(4, [
      ['phong-trong', 'so-do', 'lon'], ['tien-mat', 'thanh-toa', 'cao'], ['cho-thue', 'cot-thang', 'cao'],
      ['cho-coc', 'the-phong', 'nho'], ['cho-ky', 'danh-sach', 'nho'], ['bo-coc', 'con-so', 'nho'], ['het-han', 'truc-ngay', 'nho'],
      ['chua-thu', 'vong', 'nho'], ['chi-phi', 'tung-loai', 'lon'], ['chu-nha', 'danh-sach', 'cao'], ['phieu-duyet', 'con-so', 'nho'],
    ]),
  },
  {
    id: 'uu-tien-tien', title: 'Ưu tiên tiền', hint: 'Chi phí, chủ nhà, tiền chưa thu lên đầu',
    layout: preset(4, [
      ['chi-phi', 'tung-loai', 'lon'], ['chu-nha', 'danh-sach', 'cao'], ['tien-mat', 'thanh-toa', 'cao'],
      ['chua-thu', 'vong', 'rong'], ['phieu-duyet', 'con-so', 'nho'], ['bo-coc', 'con-so', 'nho'],
      ['phong-trong', 'so-do', 'lon'], ['cho-thue', 'cot-thang', 'cao'], ['cho-ky', 'danh-sach', 'cao'],
      ['cho-coc', 'the-phong', 'rong'], ['het-han', 'truc-ngay', 'rong'],
    ]),
  },
  {
    id: 'uu-tien-phong', title: 'Ưu tiên phòng', hint: 'Phòng trống, giữ chỗ, hợp đồng lên đầu',
    layout: preset(4, [
      ['phong-trong', 'so-do', 'lon'], ['cho-ky', 'danh-sach', 'cao'], ['cho-thue', 'cot-thang', 'cao'],
      ['cho-coc', 'the-phong', 'nho'], ['het-han', 'truc-ngay', 'rong'], ['bo-coc', 'con-so', 'nho'],
      ['tien-mat', 'thanh-toa', 'cao'], ['chua-thu', 'thanh-toa', 'cao'], ['chi-phi', 'tung-loai', 'lon'],
      ['chu-nha', 'tien-do', 'rong'], ['phieu-duyet', 'danh-sach', 'rong'],
    ]),
  },
];
