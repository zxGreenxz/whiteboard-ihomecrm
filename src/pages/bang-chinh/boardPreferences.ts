import { z } from 'zod';
import { fitSize, TILE_CATALOG } from './tileCatalog';
import {
  BOARD_FACES, TILE_FORMS, TILE_IDS, TILE_SIZES,
  type Board, type BoardColumns, type BoardFace, type BoardLayout, type TileForm, type TileId, type TileLayout, type TileSize,
} from './types';

export const BOARD_PREF_KEY = 'bang-chinh.v1';

const savedTile = z.object({
  id: z.string(),
  form: z.string().optional(),
  size: z.string().optional(),
  hidden: z.boolean().optional(),
}).passthrough();
/** `columns` là của mặt phòng: bản lưu từ hồi bảng mới có một mặt vẫn đọc được nguyên. */
const savedBoard = z.object({
  columns: z.number().optional(), fundColumns: z.number().optional(), tiles: z.array(savedTile),
}).passthrough();
type SavedTile = z.infer<typeof savedTile>;
export interface SavedBoard {
  columns: number;
  fundColumns: number;
  tiles: SavedTile[];
}

const isTileId = (id: string): id is TileId => (TILE_IDS as readonly string[]).includes(id);
const isForm = (form: string | undefined): form is TileForm => !!form && (TILE_FORMS as readonly string[]).includes(form);
const isSize = (size: string | undefined): size is TileSize => !!size && (TILE_SIZES as readonly string[]).includes(size);

type Placed = readonly [TileId, TileForm, TileSize];

/**
 * Bảng gốc. Mặt phòng: ba hàng ba cột bằng nhau, hàng một là phòng, hàng hai là cọc, hàng ba là tiền.
 * Mặt quỹ: tiền lên đầu, việc vận hành ở hàng cuối. Ô không nằm trong `shown` thì có sẵn ở «Có thể thêm».
 */
const FIRST_LOOK: Record<BoardFace, { columns: BoardColumns; shown: readonly Placed[] }> = {
  phong: {
    columns: 3,
    shown: [
      ['phong-trong', 'the-phong', 'nho'], ['tien-mat', 'thanh-toa', 'nho'], ['cho-thue', 'cot-thang', 'nho'],
      ['cho-coc', 'the-phong', 'nho'], ['cho-ky', 'danh-sach', 'nho'], ['bo-coc', 'con-so', 'nho'],
      ['chua-thu', 'vong', 'nho'], ['chi-phi', 'tung-loai', 'nho'], ['chu-nha', 'tien-do', 'nho'],
    ],
  },
  quy: {
    columns: 4,
    shown: [
      ['tien-quy', 'so-quy', 'lon'], ['dang-cam', 'danh-sach', 'cao'], ['luong', 'tien-do', 'nho'], ['cho-quyet-toan', 'danh-sach', 'nho'],
      ['no-cu', 'cot-thang', 'rong'], ['loi-nhuan', 'thu-chi', 'rong'],
      ['chua-ghi-so', 'vong', 'nho'], ['chua-lap-hd', 'thanh-toa', 'nho'], ['qua-han', 'danh-sach', 'nho'], ['mat-mang', 'khoi-toa', 'nho'],
    ],
  },
};
const tilesOf = (face: BoardFace): readonly TileId[] => TILE_IDS.filter((id) => TILE_CATALOG[id].face === face);

function defaultTile(id: TileId): TileLayout {
  const placed = FIRST_LOOK[TILE_CATALOG[id].face].shown.find(([shown]) => shown === id);
  const form = placed?.[1] ?? TILE_CATALOG[id].forms[0] ?? 'con-so';
  return { id, form, size: fitSize(form, placed?.[2] ?? 'nho'), hidden: !placed };
}

function normalise(tile: TileLayout): TileLayout {
  const forms = TILE_CATALOG[tile.id].forms;
  const form = forms.includes(tile.form) ? tile.form : forms[0] ?? 'con-so';
  return { ...tile, form, size: fitSize(form, tile.size) };
}

function arrange(face: BoardFace, columns: BoardColumns, placed: readonly Placed[]): BoardLayout {
  const shown = placed.map(([id, form, size]) => normalise({ id, form, size, hidden: false }));
  const used = new Set(shown.map((tile) => tile.id));
  const rest = tilesOf(face).filter((id) => !used.has(id)).map((id) => ({ ...defaultTile(id), hidden: true }));
  return { columns, tiles: [...shown, ...rest] };
}

export const defaultLayout = (face: BoardFace): BoardLayout => arrange(face, FIRST_LOOK[face].columns, FIRST_LOOK[face].shown);

/** Dựng cả bảng từ từng mặt. */
export const eachFace = (layoutOf: (face: BoardFace) => BoardLayout): Board => ({ phong: layoutOf('phong'), quy: layoutOf('quy') });

/** Đọc bố cục đã lưu. Hỏng hoặc chưa lưu thì dùng bố cục gốc; ô mới ra sau này nối vào cuối mặt của nó. */
export function readBoard(value: unknown): Board {
  const parsed = savedBoard.safeParse(value);
  if (!parsed.success) return eachFace(defaultLayout);
  const seen = new Set<TileId>();
  const saved: TileLayout[] = [];
  for (const tile of parsed.data.tiles) {
    if (!isTileId(tile.id) || seen.has(tile.id)) continue;
    seen.add(tile.id);
    const base = defaultTile(tile.id);
    saved.push(normalise({
      id: tile.id,
      form: isForm(tile.form) ? tile.form : base.form,
      size: isSize(tile.size) ? tile.size : base.size,
      hidden: tile.hidden === true,
    }));
  }
  const columns: Record<BoardFace, number | undefined> = { phong: parsed.data.columns, quy: parsed.data.fundColumns };
  return eachFace((face) => {
    const first = defaultLayout(face);
    const wanted = columns[face];
    return {
      columns: wanted === 3 || wanted === 4 ? wanted : first.columns,
      tiles: [...saved.filter((tile) => TILE_CATALOG[tile.id].face === face), ...first.tiles.filter((tile) => !seen.has(tile.id))],
    };
  });
}

/** Giữ nguyên các ô mà bản đang chạy không biết (lưu từ bản mới hơn), để hạ bản không mất cài đặt. */
export function writeBoard(board: Board, previous: unknown): SavedBoard {
  const parsed = savedBoard.safeParse(previous);
  const unknown = parsed.success ? parsed.data.tiles.filter((tile) => !isTileId(tile.id)) : [];
  return {
    columns: board.phong.columns, fundColumns: board.quy.columns,
    tiles: [...BOARD_FACES.flatMap((face) => board[face].tiles.map((tile) => ({ ...tile }))), ...unknown],
  };
}

export const sameBoard = (a: Board, b: Board): boolean => BOARD_FACES.every((face) => sameLayout(a[face], b[face]));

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

/** Đưa một ô đang ẩn ra cuối mặt của nó, là chỗ dễ thấy nhất với người vừa bấm Thêm. */
export function showTile(layout: BoardLayout, id: TileId): BoardLayout {
  const tile = layout.tiles.find((item) => item.id === id);
  return tile ? { ...layout, tiles: [...layout.tiles.filter((item) => item.id !== id), { ...tile, hidden: false }] } : layout;
}

/** Chỉ giữ các ô người xem được phép thấy. */
export function onlyTiles(layout: BoardLayout, allowed: ReadonlySet<TileId>): BoardLayout {
  return { ...layout, tiles: layout.tiles.filter((tile) => allowed.has(tile.id)) };
}

// ── Bộ khung sẵn ────────────────────────────────────────────────────────────

export interface BoardPreset {
  id: string;
  face: BoardFace;
  title: string;
  hint: string;
  layout: BoardLayout;
}

export const BOARD_PRESETS: readonly BoardPreset[] = [
  { id: 'ba-ba', face: 'phong', title: 'Ba hàng ba cột', hint: 'Chín ô bằng nhau', layout: defaultLayout('phong') },
  {
    id: 'nhieu-co', face: 'phong', title: 'Nhiều cỡ', hint: 'Đủ 11 ô, có sơ đồ từng phòng',
    layout: arrange('phong', 4, [
      ['phong-trong', 'so-do', 'lon'], ['tien-mat', 'thanh-toa', 'cao'], ['cho-thue', 'cot-thang', 'cao'],
      ['cho-coc', 'the-phong', 'nho'], ['cho-ky', 'danh-sach', 'nho'], ['bo-coc', 'con-so', 'nho'], ['het-han', 'truc-ngay', 'nho'],
      ['chua-thu', 'vong', 'nho'], ['chi-phi', 'tung-loai', 'lon'], ['chu-nha', 'danh-sach', 'cao'], ['phieu-duyet', 'con-so', 'nho'],
    ]),
  },
  {
    id: 'uu-tien-tien', face: 'phong', title: 'Ưu tiên tiền', hint: 'Chi phí, chủ nhà, tiền chưa thu lên đầu',
    layout: arrange('phong', 4, [
      ['chi-phi', 'tung-loai', 'lon'], ['chu-nha', 'danh-sach', 'cao'], ['tien-mat', 'thanh-toa', 'cao'],
      ['chua-thu', 'vong', 'rong'], ['phieu-duyet', 'con-so', 'nho'], ['bo-coc', 'con-so', 'nho'],
      ['phong-trong', 'so-do', 'lon'], ['cho-thue', 'cot-thang', 'cao'], ['cho-ky', 'danh-sach', 'cao'],
      ['cho-coc', 'the-phong', 'rong'], ['het-han', 'truc-ngay', 'rong'],
    ]),
  },
  {
    id: 'uu-tien-phong', face: 'phong', title: 'Ưu tiên phòng', hint: 'Phòng trống, giữ chỗ, hợp đồng lên đầu',
    layout: arrange('phong', 4, [
      ['phong-trong', 'so-do', 'lon'], ['cho-ky', 'danh-sach', 'cao'], ['cho-thue', 'cot-thang', 'cao'],
      ['cho-coc', 'the-phong', 'nho'], ['het-han', 'truc-ngay', 'rong'], ['bo-coc', 'con-so', 'nho'],
      ['tien-mat', 'thanh-toa', 'cao'], ['chua-thu', 'thanh-toa', 'cao'], ['chi-phi', 'tung-loai', 'lon'],
      ['chu-nha', 'tien-do', 'rong'], ['phieu-duyet', 'danh-sach', 'rong'],
    ]),
  },
  { id: 'quy-nhieu-co', face: 'quy', title: 'Nhiều cỡ', hint: 'Tiền trong quỹ lớn nhất', layout: defaultLayout('quy') },
  {
    id: 'quy-mot-man', face: 'quy', title: 'Gọn ba hàng', hint: 'Thấy hết trong một màn',
    layout: arrange('quy', 4, [
      ['tien-quy', 'danh-sach', 'rong'], ['dang-cam', 'danh-sach', 'nho'], ['luong', 'tien-do', 'nho'],
      ['no-cu', 'cot-thang', 'nho'], ['loi-nhuan', 'thu-chi', 'rong'], ['cho-quyet-toan', 'danh-sach', 'nho'],
      ['chua-ghi-so', 'vong', 'nho'], ['chua-lap-hd', 'thanh-toa', 'nho'], ['qua-han', 'danh-sach', 'nho'], ['mat-mang', 'khoi-toa', 'nho'],
    ]),
  },
  {
    id: 'quy-van-hanh', face: 'quy', title: 'Ưu tiên vận hành', hint: 'Việc trong ngày lên đầu',
    layout: arrange('quy', 4, [
      ['diem-danh', 'danh-sach', 'cao'], ['qua-han', 'danh-sach', 'cao'], ['mat-mang', 'khoi-toa', 'nho'], ['chua-ghi-so', 'vong', 'nho'],
      ['chua-lap-hd', 'thanh-toa', 'nho'], ['cho-quyet-toan', 'danh-sach', 'nho'],
      ['tien-quy', 'danh-sach', 'rong'], ['dang-cam', 'danh-sach', 'nho'], ['vat-tu', 'danh-sach', 'nho'],
      ['no-cu', 'cot-thang', 'nho'], ['loi-nhuan', 'thu-chi', 'rong'], ['luong', 'tien-do', 'nho'],
    ]),
  },
];
