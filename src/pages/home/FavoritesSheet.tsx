import { useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ChevronDown, ChevronUp, Minus, Plus, X } from 'lucide-react';
import { actionErrorMessage, notifyActionError } from '@/lib/actionFeedback';
import type { LauncherSection } from './launcherTiles';
import { HOME_FAVORITES_MAX, addFavorite, moveFavorite, removeFavorite } from './favoriteTiles';

/* Tấm chọn «Mục hay dùng». File này kéo theo thư viện hộp thoại nên
   LauncherFavorites chỉ nạp nó khi người dùng bấm «Sửa»: Trang chủ di động là
   màn mở đầu, không gánh thêm mã cho một việc thỉnh thoảng mới làm. */

export interface FavoritesSheetProps {
  /** Khung `.hl-app`: tấm vẽ trong đó để phủ đúng vùng app và giữ token màu của launcher. */
  host: HTMLElement | null;
  /** Các phân mục ĐÃ lọc theo quyền. */
  sections: LauncherSection[];
  initialIds: string[];
  defaultIds: string[];
  saving: boolean;
  /** Lệnh lưu đang nằm chờ vì mất mạng; có mạng lại thì tự gửi. */
  waitingForNetwork: boolean;
  /** Ném lỗi khi máy chủ không nhận; tấm giữ nguyên để người dùng thử lại. */
  onSave: (ids: string[]) => Promise<void>;
  onClose: () => void;
  /** Tấm đã gỡ khỏi màn: nơi gọi đưa tiêu điểm về nút vừa mở tấm. */
  onReturnFocus: () => void;
}

type EditorProps = Omit<FavoritesSheetProps, 'host' | 'onReturnFocus'>;

const sameOrder = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/** Nội dung tấm chọn. Chỉ mount khi tấm mở nên mỗi lần mở là một bản nháp mới. */
const FavoritesEditor = ({
  sections,
  initialIds,
  defaultIds,
  saving,
  waitingForNetwork,
  onSave,
  onClose,
}: EditorProps) => {
  const [draft, setDraft] = useState<string[]>(initialIds);
  const [error, setError] = useState('');
  // Tấm đóng được cả khi đang lưu (mạng treo thì không kẹt người dùng), nên kết
  // quả lưu có thể về sau khi tấm này đã gỡ khỏi màn.
  const mounted = useRef(true);
  // `saving` đến chậm một nhịp vẽ; cờ này chặn bấm «Lưu» hai lần liền nhau.
  const submitting = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const byId = useMemo(
    () => new Map(sections.flatMap((s) => s.items).map((t) => [t.id, t] as const)),
    [sections],
  );
  const picked = draft.flatMap((id) => {
    const tile = byId.get(id);
    return tile ? [tile] : [];
  });
  const full = draft.length >= HOME_FAVORITES_MAX;
  const groups = sections
    .map((s) => ({ label: s.label, items: s.items.filter((t) => !draft.includes(t.id)) }))
    .filter((g) => g.items.length > 0);

  const change = (next: string[]) => {
    setError('');
    setDraft(next);
  };

  const submit = async () => {
    if (submitting.current) return;
    if (sameOrder(draft, initialIds)) {
      onClose();
      return;
    }
    submitting.current = true;
    setError('');
    try {
      await onSave(draft);
      // Tấm này đã đóng thì thôi: gọi onClose lúc đó sẽ đóng nhầm tấm vừa mở lại.
      if (mounted.current) onClose();
    } catch (e) {
      if (mounted.current) {
        setError(actionErrorMessage(e, 'Chưa lưu được mục hay dùng. Kiểm tra mạng rồi thử lại.'));
      } else {
        // Đã đóng tấm thì không còn chỗ báo tại chỗ; dải đã tự trả về lựa chọn cũ.
        notifyActionError(e, 'Chưa lưu được mục hay dùng');
      }
    } finally {
      submitting.current = false;
    }
  };

  return (
    <>
      <div className="fav-sheet-hd">
        <span className="fav-grip" aria-hidden="true" />
        <div className="fav-sheet-top">
          <Dialog.Title className="fav-sheet-title">Mục hay dùng</Dialog.Title>
          <Dialog.Close className="fav-x" aria-label={saving ? 'Đóng' : 'Đóng, không lưu'}>
            <X aria-hidden="true" />
          </Dialog.Close>
        </div>
        <Dialog.Description className="fav-sheet-desc">
          Chọn tối đa {HOME_FAVORITES_MAX} mục để vào nhanh từ đầu trang chủ. Mục xếp trên đứng trước.
        </Dialog.Description>
      </div>

      <div className="fav-sheet-body">
        <section aria-label="Đang chọn">
          <div className="fav-sec-hd">
            <p className="fav-sec-lbl">Đang chọn</p>
            <span className="fav-count">
              <span aria-hidden="true">{draft.length}/{HOME_FAVORITES_MAX}</span>
              <span className="fav-sr">Đã chọn {draft.length} trên {HOME_FAVORITES_MAX} mục</span>
            </span>
          </div>
          {picked.length === 0 ? (
            <p className="fav-note none">Chưa chọn mục nào. Bấm «Thêm» ở danh sách bên dưới.</p>
          ) : (
            <ol className="fav-list">
              {picked.map((tile, i) => {
                const Icon = tile.icon;
                return (
                  <li className="fav-row" key={tile.id}>
                    <span className="fav-row-pos" aria-hidden="true">{i + 1}</span>
                    <span className="fav-row-ic" style={{ background: tile.accent }} aria-hidden="true"><Icon /></span>
                    <span className="fav-row-t">{tile.title}</span>
                    <button
                      type="button"
                      className="fav-ib"
                      aria-label={`Đưa ${tile.title} lên trước`}
                      disabled={saving || i === 0}
                      onClick={() => change(moveFavorite(draft, tile.id, -1))}
                    >
                      <ChevronUp aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="fav-ib"
                      aria-label={`Đưa ${tile.title} xuống sau`}
                      disabled={saving || i === picked.length - 1}
                      onClick={() => change(moveFavorite(draft, tile.id, 1))}
                    >
                      <ChevronDown aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="fav-ib rm"
                      aria-label={`Bỏ ${tile.title} khỏi mục hay dùng`}
                      disabled={saving}
                      onClick={() => change(removeFavorite(draft, tile.id))}
                    >
                      <span><Minus aria-hidden="true" /></span>
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
          {/* Vùng báo có sẵn từ đầu, chỉ đổi chữ: trình đọc màn hình mới đọc lên. */}
          <div role="status">
            {full ? (
              <p className="fav-note warn">
                Đã đủ {HOME_FAVORITES_MAX} mục. Bỏ bớt một mục để thêm mục khác.
              </p>
            ) : null}
          </div>
        </section>

        {groups.map((group) => (
          <section key={group.label} aria-label={`Thêm từ ${group.label}`}>
            <div className="fav-sec-hd"><p className="fav-sec-lbl">{group.label}</p></div>
            <ul className="fav-list">
              {group.items.map((tile) => {
                const Icon = tile.icon;
                return (
                  <li className="fav-row" key={tile.id}>
                    <span className="fav-row-ic" style={{ background: tile.accent }} aria-hidden="true"><Icon /></span>
                    <span className="fav-row-t">{tile.title}</span>
                    <button
                      type="button"
                      className="fav-addbtn"
                      aria-label={`Thêm ${tile.title} vào mục hay dùng`}
                      disabled={saving || full}
                      onClick={() => change(addFavorite(draft, tile.id))}
                    >
                      <span><Plus aria-hidden="true" />Thêm</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>

      <div className="fav-sheet-ft">
        {error ? <p className="fav-note err" role="alert">{error}</p> : null}
        <div className="fav-live" role="status">
          {waitingForNetwork ? (
            <p className="fav-note wait">
              Đang mất mạng nên chưa lưu được. Giữ ứng dụng mở, lựa chọn sẽ tự lưu khi có mạng lại.
            </p>
          ) : null}
        </div>
        <div className="fav-btns">
          <button type="button" className="fav-btn" disabled={saving} onClick={() => change(defaultIds)}>
            Về mặc định
          </button>
          <button type="button" className="fav-btn primary" disabled={saving} onClick={() => void submit()}>
            {saving ? 'Đang lưu…' : 'Lưu'}
          </button>
        </div>
      </div>
    </>
  );
};

/** Tấm trượt từ đáy khung app. Mount = mở; nơi gọi gỡ component là đóng. */
const FavoritesSheet = ({ host, onReturnFocus, ...editor }: FavoritesSheetProps) => (
  <Dialog.Root
    open
    onOpenChange={(open) => {
      // Luôn đóng được, kể cả đang lưu: mất mạng thì lệnh lưu nằm chờ vô hạn,
      // khoá nút đóng là nhốt người dùng trong tấm.
      if (!open) editor.onClose();
    }}
  >
    <Dialog.Portal container={host}>
      <Dialog.Overlay className="fav-backdrop" />
      <Dialog.Content
        className="fav-sheet"
        onCloseAutoFocus={(event) => {
          // Tấm không có Dialog.Trigger nên thư viện không biết trả tiêu điểm về
          // đâu và sẽ thả về đầu trang; nơi gọi biết nút nào vừa mở tấm.
          event.preventDefault();
          onReturnFocus();
        }}
      >
        <FavoritesEditor {...editor} />
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
);

export default FavoritesSheet;
