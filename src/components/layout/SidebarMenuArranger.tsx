import { useRef, useState, type ComponentType } from 'react';
import { ListTree } from 'lucide-react';
import { reloadBustingChunkCache } from '@/lib/chunkReload';
import { retryImport } from '@/lib/lazyWithRetry';
import { cn } from '@/lib/utils';
import type { SidebarMenuEditorProps } from './SidebarMenuEditor';
import type { SidebarMenuPreference } from './useSidebarMenu';

type EditorComponent = ComponentType<SidebarMenuEditorProps>;

// Tấm sắp xếp kéo theo thư viện kéo thả. Giữ ở mức module để lần mở sau có ngay,
// kể cả khi chuyển trang làm khung layout dựng lại từ đầu.
let editorReady: EditorComponent | null = null;
let editorLoading: Promise<EditorComponent> | null = null;
const loadEditor = (): Promise<EditorComponent> => {
  editorLoading ??= retryImport(() => import('./SidebarMenuEditor')).then(
    (module) => {
      editorReady = module.default;
      return module.default;
    },
    (error: unknown) => {
      // Không giữ lời hứa đã hỏng: lần bấm sau phải được tải lại.
      editorLoading = null;
      throw error;
    },
  );
  return editorLoading;
};
const warmEditor = () => {
  loadEditor().catch(() => {
    /* Tải trước chỉ để nhanh hơn; hỏng thì lúc bấm mở, openEditor tải lại và báo lỗi. */
  });
};

interface SidebarMenuArrangerProps
  extends Pick<SidebarMenuEditorProps, 'defaults' | 'initial' | 'canShow' | 'initialOpen'> {
  menu: SidebarMenuPreference;
  /** Menu đang thu về dải biểu tượng: chỉ còn biểu tượng của nút. */
  collapsed: boolean;
  /** Lớp làm mờ chữ dùng chung của Sidebar khi thu gọn. */
  fadeLabel: string;
  onEditingChange: (editing: boolean) => void;
}

/** Nút «Sắp xếp menu» ở chân menu trái, kèm tấm sắp xếp nó mở ra. */
const SidebarMenuArranger = ({ menu, collapsed, fadeLabel, onEditingChange, ...editor }: SidebarMenuArrangerProps) => {
  const [editing, setEditingState] = useState(false);
  const setEditing = (next: boolean) => {
    setEditingState(next);
    onEditingChange(next);
  };
  const [Editor, setEditor] = useState<EditorComponent | null>(() => editorReady);
  // Trình duyệt nhớ lần tải hỏng của một module cho tới khi tải lại trang, nên bấm
  // mở lần nữa cũng vô ích: lối ra duy nhất là tải lại.
  const [loadError, setLoadError] = useState<{ cause: unknown } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  // Đóng tấm khi lệnh lưu còn đang chạy: menu đang hiện bản CHƯA chắc được nhận. Mở lại
  // lúc này thì tấm lấy nhầm bản đó làm gốc, máy chủ từ chối xong bấm «Lưu» lại không
  // thấy gì để lưu. Đợi có kết quả rồi mới cho mở.
  const savingInBackground = menu.saving && !editing;

  const openEditor = () => {
    if (savingInBackground) return;
    setLoadError(null);
    setEditing(true);
    if (Editor) return;
    loadEditor().then(
      (Loaded) => setEditor(() => Loaded),
      (cause: unknown) => {
        setEditing(false);
        setLoadError({ cause });
      },
    );
  };

  const notice = (text: string, action: string, onAction: () => void) => (
    <div role="alert" className={cn('px-4 pb-1 text-xs text-sidebar-foreground/80', fadeLabel)}>
      {text}{' '}
      <button
        type="button"
        onClick={onAction}
        tabIndex={collapsed ? -1 : undefined}
        className="font-medium text-primary underline underline-offset-2"
      >
        {action}
      </button>
    </div>
  );

  return (
    <>
      {menu.readFailed
        ? notice('Chưa tải được cách sắp xếp menu, đang hiện menu mặc định.', 'Thử lại', menu.retryRead)
        : null}
      {loadError
        ? notice('Chưa mở được phần sắp xếp menu. Kiểm tra mạng rồi tải lại trang.', 'Tải lại', () =>
            reloadBustingChunkCache(loadError.cause))
        : null}
      {menu.waitingForNetwork && !editing ? (
        <p role="status" className={cn('px-4 pb-1 text-xs text-sidebar-foreground/80', fadeLabel)}>
          Menu mới chưa lưu được vì đang mất mạng. Giữ trang này mở, sẽ tự lưu khi có mạng lại.
        </p>
      ) : null}
      {menu.canEdit ? (
        <div className="px-3 pb-1">
          <button
            ref={button}
            type="button"
            onPointerDown={warmEditor}
            onClick={openEditor}
            aria-haspopup="dialog"
            aria-busy={(editing && !Editor) || undefined}
            aria-disabled={savingInBackground || undefined}
            title={collapsed ? 'Sắp xếp menu' : undefined}
            className="flex h-11 w-full items-center gap-2 rounded-md px-4 text-xs text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-default aria-disabled:opacity-60 lg:h-8"
          >
            <ListTree className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className={cn('truncate', fadeLabel)}>{savingInBackground ? 'Đang lưu menu…' : 'Sắp xếp menu'}</span>
          </button>
        </div>
      ) : null}
      {editing && Editor ? (
        <Editor
          {...editor}
          saving={menu.saving}
          waitingForNetwork={menu.waitingForNetwork}
          onSave={menu.save}
          onClose={() => setEditing(false)}
          onReturnFocus={() => button.current?.focus()}
        />
      ) : null}
    </>
  );
};

export default SidebarMenuArranger;
