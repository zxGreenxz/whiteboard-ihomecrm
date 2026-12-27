import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  DndContext,
  DragOverlay,
  MeasuringStrategy,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Collision,
  type CollisionDetection,
  type Modifier,
} from '@dnd-kit/core';
import { getEventCoordinates } from '@dnd-kit/utilities';
import { ChevronDown, EyeOff, Folder, GripVertical, MoreHorizontal, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SheetOverlay } from '@/components/ui/sheet';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { actionErrorMessage, notifyActionError } from '@/lib/actionFeedback';
import { cn } from '@/lib/utils';
import {
  addSection,
  cleanSectionTitle,
  concealedContainers,
  locatePage,
  menuValueToSave,
  movePage,
  moveSection,
  newSectionId,
  projectMenu,
  removeSection,
  renameSection,
  resolveMenuLayout,
  restorePage,
  SECTION_TITLE_MAX,
  serializeMenu,
  stepPage,
  stepSection,
  type MenuGroupDef,
  type MenuLayout,
  type MenuPageDef,
  type MenuSectionDef,
  type PageContainer,
  type ViewSection,
} from './sidebarMenuLayout';
import {
  buildRows,
  pageKey,
  planDrop,
  sectionKey,
  withoutConcealed,
  type DropMark,
  type DropPlan,
  type MenuRow,
} from './sidebarMenuRows';

/* Chế độ «Sắp xếp menu». Kéo theo thư viện kéo thả và hộp thoại nên Sidebar chỉ
   nạp file này khi người dùng bấm nút: menu trái có mặt ở mọi trang, không gánh
   thêm mã cho một việc thỉnh thoảng mới làm. */

type Icon = ComponentType<{ className?: string }>;
export interface EditorPage extends MenuPageDef {
  icon: Icon;
}
export interface EditorSection extends MenuSectionDef<EditorPage> {
  icon: Icon;
}
type Row = MenuRow<EditorPage, EditorSection>;
type SectionView = ViewSection<EditorPage, EditorSection>;

export interface SidebarMenuEditorProps {
  defaults: readonly MenuGroupDef<EditorPage, EditorSection>[];
  /** Cách sắp xếp đang dùng, đã gộp với menu mặc định. */
  initial: MenuLayout;
  /** Quyền xem; trang trả `false` không được nhắc tới ở bất cứ đâu trong tấm này. */
  canShow: (page: EditorPage) => boolean;
  /** Mục chính đang mở trên menu lúc bấm nút. */
  initialOpen: readonly string[];
  saving: boolean;
  waitingForNetwork: boolean;
  /** Ném lỗi khi máy chủ không nhận; tấm giữ nguyên bản đang sửa. */
  onSave: (value: Record<string, unknown> | null) => Promise<void>;
  onClose: () => void;
  /** Tấm đã gỡ khỏi màn: nơi gọi đưa tiêu điểm về chỗ vừa mở tấm. */
  onReturnFocus: () => void;
}

const HOVER_OPEN_MS = 550;
/** Kéo lệch sang phải quá chừng này thì coi như muốn thôi, không thả vào hàng gần nhất. */
const OUTSIDE_PX = 80;

/** Thẻ đang kéo nằm bên phải con trỏ, không che tên mục và vạch báo chỗ thả bên dưới. */
const besidePointer: Modifier = ({ activatorEvent, activeNodeRect, transform }) => {
  const from = activatorEvent && getEventCoordinates(activatorEvent);
  if (!from || !activeNodeRect) return transform;
  return { ...transform, x: transform.x + from.x - activeNodeRect.left + 16 };
};
const PREVIEW_MODIFIERS = [besidePointer];

const snapshot = (layout: MenuLayout) => JSON.stringify(serializeMenu(layout));

/** Khoá của hàng kéo được; các hàng còn lại chỉ nhận thả. */
const isMovable = (row: Row): row is Extract<Row, { kind: 'page' | 'section' }> =>
  row.kind === 'page' || row.kind === 'section';
const rowTitle = (row: Extract<Row, { kind: 'page' | 'section' }>) =>
  row.kind === 'page' ? row.page.title : row.section.title;
/** Tên cho trình đọc màn hình: mục chính «Khách hàng» có cả trang con «Khách hàng». */
const spokenTitle = (row: Extract<Row, { kind: 'page' | 'section' }>) =>
  row.kind === 'section' ? `mục chính ${row.section.title}` : row.page.title;
const rowIcon = (row: Extract<Row, { kind: 'page' | 'section' }>): Icon =>
  row.kind === 'page' ? row.page.icon : row.section.def?.icon ?? Folder;

const SidebarMenuEditor = (props: SidebarMenuEditorProps) => {
  const { onClose, onReturnFocus } = props;
  const closeGuard = useRef<(event: Event) => void>(() => undefined);
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <SheetOverlay className="bg-black/40" />
        <Dialog.Content
          className="fixed inset-y-0 left-0 z-50 flex h-[100dvh] w-full flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground shadow-xl outline-none sm:w-[22rem]"
          onEscapeKeyDown={(event) => closeGuard.current(event)}
          onPointerDownOutside={(event) => closeGuard.current(event)}
          onCloseAutoFocus={(event) => {
            // Tấm không có Dialog.Trigger nên thư viện sẽ thả tiêu điểm về đầu trang.
            event.preventDefault();
            onReturnFocus();
          }}
        >
          <EditorBody {...props} closeGuard={closeGuard} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

type BodyProps = SidebarMenuEditorProps & { closeGuard: { current: (event: Event) => void } };

/** Chỉ mount khi tấm mở nên mỗi lần mở là một bản nháp mới. */
const EditorBody = ({
  defaults,
  initial,
  canShow,
  initialOpen,
  saving,
  waitingForNetwork,
  onSave,
  onClose,
  closeGuard,
}: BodyProps) => {
  const [draft, setDraft] = useState(initial);
  const [original] = useState(() => snapshot(initial));
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(initialOpen));
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  const [form, setForm] = useState<{ kind: 'add' } | { kind: 'rename' | 'remove'; id: string } | null>(null);
  const [error, setError] = useState('');
  const [askDiscard, setAskDiscard] = useState(false);
  const [message, setMessage] = useState('');
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [mark, setMark] = useState<DropMark | null>(null);
  const [focusKey, setFocusKey] = useState<{ key: string } | null>(null);
  const hintId = useId();
  const formFieldId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  // Tấm đóng được cả khi đang lưu (mạng treo thì không kẹt người dùng), nên kết quả
  // lưu có thể về sau khi tấm này đã gỡ khỏi màn.
  const mounted = useRef(true);
  // `saving` đến chậm một nhịp vẽ; cờ này chặn bấm «Lưu» hai lần liền nhau.
  const submitting = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // Mục chính chỉ gồm trang ngoài quyền xem thì không nhắc tới. Mục nào đã hiện một lần
  // thì ở lại tới khi đóng tấm: kéo hết trang đang thấy ra ngoài mà nó biến mất ngay
  // dưới tay thì không thả lại vào được nữa.
  const viewOf = (layout: MenuLayout) => {
    const barred = concealedContainers(layout, defaults, canShow);
    return withoutConcealed(
      projectMenu(layout, defaults, canShow),
      new Set([...barred].filter((id) => !seen.has(id))),
    );
  };
  const view = viewOf(draft);
  const justSeen = view.groups
    .flatMap((group) => [
      `group:${group.id}`,
      ...group.entries.flatMap((entry) => (entry.kind === 'section' ? [entry.id] : [])),
    ])
    .filter((id) => !seen.has(id));
  if (justSeen.length > 0) setSeen(new Set([...seen, ...justSeen]));
  // Mục chính đang được kéo thì gập lại: kéo cả khối dài thì không thấy chỗ thả.
  const rows = buildRows(view, (id) => open.has(id) && dragKey !== sectionKey(id));
  const sections = view.groups.flatMap((group) =>
    group.entries.filter((entry): entry is SectionView => entry.kind === 'section'),
  );
  const visibleHrefs = new Set([
    ...view.hidden.map((page) => page.href),
    ...view.groups.flatMap((group) =>
      group.entries.flatMap((entry) => (entry.kind === 'page' ? [entry.page.href] : entry.pages.map((page) => page.href))),
    ),
  ]);
  const dirty = snapshot(draft) !== original;
  const isDefault = menuValueToSave(draft, defaults) === null;
  const dragged = dragKey ? rows.filter(isMovable).find((row) => row.key === dragKey) : undefined;

  const openSection = useCallback((id: string) => setOpen((prev) => (prev.has(id) ? prev : new Set(prev).add(id))), []);
  const toggleSection = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  /** Đọc lên chỗ mới của một mục, cho người dùng trình đọc màn hình. */
  const describe = (layout: MenuLayout, key: string): string => {
    const next = viewOf(layout);
    for (const group of next.groups) {
      const label = group.label.toLocaleLowerCase('vi');
      for (const [index, entry] of group.entries.entries()) {
        if (entry.kind === 'page') {
          if (pageKey(entry.page.href) === key) return `${entry.page.title}: thứ ${index + 1} trong nhóm ${label}`;
          continue;
        }
        if (sectionKey(entry.id) === key) return `${entry.title}: thứ ${index + 1} trong nhóm ${label}`;
        const at = entry.pages.findIndex((page) => pageKey(page.href) === key);
        const page = entry.pages[at];
        if (page) return `${page.title}: thứ ${at + 1} trong ${entry.title}`;
      }
    }
    const page = next.hidden.find((item) => pageKey(item.href) === key);
    return page ? `${page.title}: đang ẩn khỏi menu` : '';
  };

  const change = (next: MenuLayout, key?: string) => {
    setError('');
    setAskDiscard(false);
    if (next === draft) return;
    setDraft(next);
    if (key) setMessage(describe(next, key));
  };

  const step = (row: Extract<Row, { kind: 'page' | 'section' }>, by: -1 | 1): MenuLayout | null => {
    if (row.kind === 'section') {
      const slot = stepSection(view, row.section.id, by);
      return slot && moveSection(draft, row.section.id, slot.groupId, slot.place);
    }
    if (row.at.in === 'hidden') return null;
    const slot = stepPage(view, row.page.href, by);
    if (!slot) return null;
    return movePage(draft, row.page.href, slot.to, slot.place);
  };
  const move = (row: Extract<Row, { kind: 'page' | 'section' }>, by: -1 | 1) => {
    const next = step(row, by);
    if (!next) return;
    if (row.kind === 'page') {
      const at = locatePage(next, row.page.href);
      if (at?.in === 'section') openSection(at.id);
    }
    change(next, row.key);
    setFocusKey({ key: row.key });
  };

  // Hàng vừa đổi chỗ phải còn tiêu điểm, nếu không bấm mũi tên lần hai là mất tay.
  useLayoutEffect(() => {
    if (!focusKey) return;
    const grip = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-menu-grip]') ?? [])]
      .find((node) => node.dataset.menuGrip === focusKey.key);
    grip?.focus();
    grip?.scrollIntoView?.({ block: 'nearest' });
  }, [focusKey]);

  // ---- kéo thả ----
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    // Giữ một nhịp rồi mới kéo: vuốt nhanh trên điện thoại vẫn là cuộn danh sách.
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
  );
  const detect: CollisionDetection = useCallback(({ pointerCoordinates, droppableContainers, droppableRects }) => {
    const frame = listRef.current?.getBoundingClientRect();
    if (!pointerCoordinates || !frame || pointerCoordinates.x > frame.right + OUTSIDE_PX) return [];
    // Hàng bị cuộn khuất dưới đầu/chân tấm thì không nhận thả.
    const y = Math.min(Math.max(pointerCoordinates.y, frame.top), frame.bottom);
    let best: { collision: Collision; distance: number } | null = null;
    for (const container of droppableContainers) {
      const rect = droppableRects.get(container.id);
      if (!rect || rect.height === 0) continue;
      const distance = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
      if (best && best.distance <= distance) continue;
      const ratio = Math.min(Math.max((y - rect.top) / rect.height, 0), 1);
      best = { distance, collision: { id: container.id, data: { droppableContainer: container, value: distance, ratio } } };
    }
    return best ? [best.collision] : [];
  }, []);
  const planFor = (active: string, collisions: Collision[] | null): DropPlan | null => {
    const hit = collisions?.[0];
    if (!hit) return null;
    const ratio: unknown = hit.data?.ratio;
    return planDrop(rows, active, String(hit.id), typeof ratio === 'number' ? ratio : 0);
  };
  const track = (active: string, collisions: Collision[] | null) => {
    const next = planFor(active, collisions)?.mark ?? null;
    setMark((prev) =>
      prev?.key === next?.key && prev?.mode === next?.mode && prev?.child === next?.child ? prev : next,
    );
  };
  const endDrag = () => {
    setDragKey(null);
    setMark(null);
  };
  const drop = (active: string, collisions: Collision[] | null) => {
    const plan = planFor(active, collisions);
    endDrag();
    if (!plan) return;
    if (plan.move === 'section') change(moveSection(draft, active.slice(2), plan.groupId, plan.place), active);
    else {
      if (plan.to.in === 'section') openSection(plan.to.id);
      change(movePage(draft, active.slice(2), plan.to, plan.place), active);
    }
  };
  // Dừng tay trên một mục chính đang gập thì nó tự mở, để thả đúng thứ tự bên trong.
  const hovered = mark?.mode === 'into' ? rows.find((row) => row.key === mark.key) : undefined;
  const hoveredId = hovered?.kind === 'section' && !hovered.open ? hovered.section.id : null;
  useEffect(() => {
    if (!hoveredId) return;
    const timer = setTimeout(() => openSection(hoveredId), HOVER_OPEN_MS);
    return () => clearTimeout(timer);
  }, [hoveredId, openSection]);

  // ---- thêm / đổi tên / bớt ----
  const titleTaken = (title: string, exceptId?: string) =>
    sections.some(
      (section) => section.id !== exceptId && section.title.toLocaleLowerCase('vi') === title.toLocaleLowerCase('vi'),
    );
  const submitAdd = (title: string) => {
    const group = view.groups.find((item) => item.entries.some((entry) => entry.kind === 'section')) ?? view.groups[0];
    if (!group) return;
    const id = newSectionId();
    openSection(id);
    setForm(null);
    change(addSection(draft, group.id, id, title));
    setMessage(`Đã thêm mục chính ${title}`);
    setFocusKey({ key: sectionKey(id) });
  };
  const submitRename = (section: SectionView, title: string) => {
    setForm(null);
    change(renameSection(draft, section.id, title, section.def?.title));
    setMessage(`Đã đổi tên thành ${title}`);
    setFocusKey({ key: sectionKey(section.id) });
  };
  const applyRemove = (section: SectionView, to: PageContainer) => {
    setForm(null);
    change(removeSection(draft, section.id, to, (href) => visibleHrefs.has(href)));
    if (to.in === 'section') openSection(to.id);
    setMessage(`Đã bớt mục chính ${section.title}`);
  };

  // ---- đóng / lưu ----
  const requestClose = () => {
    if (dirty && !saving) setAskDiscard(true);
    else onClose();
  };
  closeGuard.current = (event) => {
    // Esc lúc đang kéo là thôi kéo; lúc đang gõ tên là thôi đổi tên. Chưa đóng tấm.
    if (dragKey) return event.preventDefault();
    if (form) {
      setForm(null);
      return event.preventDefault();
    }
    if (dirty && !saving) {
      setAskDiscard(true);
      event.preventDefault();
    }
  };
  const submit = async () => {
    if (submitting.current) return;
    if (!dirty) return onClose();
    submitting.current = true;
    setError('');
    setAskDiscard(false);
    try {
      await onSave(menuValueToSave(draft, defaults));
      if (mounted.current) onClose();
    } catch (cause) {
      if (mounted.current) {
        setError(actionErrorMessage(cause, 'Chưa lưu được cách sắp xếp menu. Bản đang sửa vẫn còn, thử lưu lại.'));
      } else {
        // Đã đóng tấm thì không còn chỗ báo tại chỗ; menu đã tự trả về bản cũ.
        notifyActionError(cause, 'Chưa lưu được cách sắp xếp menu');
      }
    } finally {
      submitting.current = false;
    }
  };
  const resetToDefault = () => {
    const next = resolveMenuLayout(defaults, null);
    setForm(null);
    setSeen(new Set());
    change(next);
    setMessage('Đã xếp lại theo menu mặc định. Bấm Lưu để giữ.');
  };

  return (
    <>
      <div className="flex-none border-b border-sidebar-border px-4 pb-3 pt-[calc(env(safe-area-inset-top)+0.75rem)]">
        <div className="flex items-center justify-between gap-2">
          <Dialog.Title className="text-base font-semibold">Sắp xếp menu</Dialog.Title>
          <button
            type="button"
            onClick={requestClose}
            aria-label="Đóng"
            className="-mr-2 grid h-11 w-11 place-items-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:h-9 lg:w-9"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <Dialog.Description className="text-xs text-muted-foreground">
          Giữ và kéo một mục để đổi chỗ. Bấm dấu ba chấm để đổi tên, chuyển hoặc ẩn. Chỉ đổi menu của tài khoản bạn.
        </Dialog.Description>
        <p id={hintId} className="sr-only">Dùng phím mũi tên lên hoặc xuống để đổi chỗ.</p>
        {form?.kind === 'add' ? (
          <TitleForm
            fieldId={formFieldId}
            label="Tên mục chính mới"
            submitLabel="Thêm"
            initialValue=""
            taken={titleTaken}
            onSubmit={submitAdd}
            onCancel={() => setForm(null)}
          />
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-2 h-11 w-full justify-start gap-2 lg:h-9"
            disabled={saving}
            onClick={() => setForm({ kind: 'add' })}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Thêm mục chính
          </Button>
        )}
      </div>

      <DndContext
        sensors={sensors}
        collisionDetection={detect}
        measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
        accessibility={{
          // Lời đọc của thư viện là tiếng Anh và nói về cách nhấc bằng phím cách mà
          // tấm này không dùng; vùng role="status" bên dưới đọc kết quả thay nó.
          screenReaderInstructions: { draggable: '' },
          announcements: {
            onDragStart: () => undefined,
            onDragOver: () => undefined,
            onDragEnd: () => undefined,
            onDragCancel: () => undefined,
          },
        }}
        onDragStart={({ active }) => {
          setForm(null);
          setDragKey(String(active.id));
        }}
        onDragMove={({ active, collisions }) => track(String(active.id), collisions)}
        onDragOver={({ active, collisions }) => track(String(active.id), collisions)}
        onDragEnd={({ active, collisions }) => drop(String(active.id), collisions)}
        onDragCancel={endDrag}
      >
        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-2">
          <ul aria-label="Các mục của menu">
            {rows.map((row) => (
              <DropRow key={row.key} row={row} mark={mark?.key === row.key ? mark : null}>
                {isMovable(row) ? (
                  <MovableRow
                    row={row}
                    disabled={saving}
                    dragging={dragKey === row.key}
                    hintId={hintId}
                    onStep={(by) => move(row, by)}
                    onToggle={toggleSection}
                    form={
                      row.kind === 'section' && form && form.kind !== 'add' && form.id === row.section.id
                        ? form.kind === 'rename' ? (
                          <TitleForm
                            fieldId={formFieldId}
                            label={`Tên mới cho ${row.section.title}`}
                            submitLabel="Đổi tên"
                            initialValue={row.section.title}
                            taken={(title) => titleTaken(title, row.section.id)}
                            onSubmit={(title) => submitRename(row.section, title)}
                            onCancel={() => setForm(null)}
                          />
                        ) : (
                          <RemoveForm
                            fieldId={formFieldId}
                            section={row.section}
                            groupId={row.groupId}
                            others={sections.filter((section) => section.id !== row.section.id)}
                            onSubmit={(to) => applyRemove(row.section, to)}
                            onCancel={() => setForm(null)}
                          />
                        )
                        : null
                    }
                    menu={
                      row.kind === 'page' && row.at.in === 'hidden' ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-11 flex-none px-2 text-xs text-primary lg:h-8"
                          disabled={saving}
                          aria-label={`Đưa ${row.page.title} lại menu`}
                          onClick={() => {
                            const next = restorePage(draft, row.page.href, defaults);
                            const at = locatePage(next, row.page.href);
                            if (at?.in === 'section') openSection(at.id);
                            change(next, row.key);
                            setFocusKey({ key: row.key });
                          }}
                        >
                          Đưa lại
                        </Button>
                      ) : (
                        <RowMenu
                          row={row}
                          disabled={saving}
                          canUp={step(row, -1) !== null}
                          canDown={step(row, 1) !== null}
                          sections={sections}
                          formFieldId={formFieldId}
                          onStep={(by) => move(row, by)}
                          onMoveInto={(id) => {
                            if (row.kind !== 'page') return;
                            openSection(id);
                            change(movePage(draft, row.page.href, { in: 'section', id }), row.key);
                          }}
                          onMoveOut={(sectionId) => {
                            if (row.kind !== 'page') return;
                            const owner = rows.find((item) => item.key === sectionKey(sectionId));
                            if (owner?.kind !== 'section') return;
                            change(
                              movePage(draft, row.page.href, { in: 'group', id: owner.groupId }, { anchor: owner.key, side: 'after' }),
                              row.key,
                            );
                          }}
                          onHide={() => {
                            if (row.kind === 'page') change(movePage(draft, row.page.href, { in: 'hidden' }), row.key);
                          }}
                          onRename={() => { if (row.kind === 'section') setForm({ kind: 'rename', id: row.section.id }); }}
                          onRemove={() => {
                            if (row.kind !== 'section') return;
                            if (row.section.pages.length === 0) applyRemove(row.section, { in: 'hidden' });
                            else setForm({ kind: 'remove', id: row.section.id });
                          }}
                        />
                      )
                    }
                  />
                ) : (
                  <FixedRow row={row} active={mark?.key === row.key} />
                )}
              </DropRow>
            ))}
          </ul>
        </div>
        <DragOverlay dropAnimation={null} modifiers={PREVIEW_MODIFIERS}>
          {dragged ? <DragPreview row={dragged} /> : null}
        </DragOverlay>
      </DndContext>

      <div className="flex-none border-t border-sidebar-border px-4 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-3">
        {error ? <p role="alert" className="mb-2 text-sm text-destructive">{error}</p> : null}
        <div role="status">
          {waitingForNetwork ? (
            <p className="mb-2 text-sm text-muted-foreground">
              Đang mất mạng nên chưa lưu được. Giữ trang này mở, cách sắp xếp sẽ tự lưu khi có mạng lại.
            </p>
          ) : null}
          <span className="sr-only">{message}</span>
        </div>
        {askDiscard ? (
          <div role="alertdialog" aria-label="Bỏ thay đổi chưa lưu" className="space-y-2">
            <p className="text-sm">Bạn chưa lưu. Bỏ các thay đổi vừa làm?</p>
            <div className="flex gap-2">
              <Button type="button" variant="outline" className="h-11 flex-1 lg:h-9" autoFocus onClick={() => setAskDiscard(false)}>
                Sửa tiếp
              </Button>
              <Button type="button" variant="destructive" className="h-11 flex-1 lg:h-9" onClick={onClose}>
                Bỏ thay đổi
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              className="mr-auto h-11 px-2 text-xs lg:h-9"
              disabled={saving || isDefault}
              onClick={resetToDefault}
            >
              Về mặc định
            </Button>
            <Button type="button" variant="outline" className="h-11 lg:h-9" onClick={onClose}>
              {saving ? 'Đóng' : 'Huỷ'}
            </Button>
            <Button type="button" className="h-11 min-w-20 lg:h-9" disabled={saving} onClick={() => void submit()}>
              {saving ? 'Đang lưu…' : 'Lưu'}
            </Button>
          </div>
        )}
      </div>
    </>
  );
};

// ------------------------------------------------------------------ các hàng

const DropRow = ({ row, mark, children }: { row: Row; mark: DropMark | null; children: React.ReactNode }) => {
  const { setNodeRef } = useDroppable({ id: row.key });
  return (
    <li ref={setNodeRef} data-menu-row={row.key} className="relative">
      {mark && mark.mode !== 'into' ? (
        <span
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute right-1 z-10 h-0.5 rounded-full bg-primary',
            mark.child ? 'left-8' : 'left-1',
            mark.mode === 'before' ? '-top-px' : '-bottom-px',
          )}
        />
      ) : null}
      <div className={cn('rounded-md', mark?.mode === 'into' && isMovable(row) && 'bg-primary/10 ring-2 ring-inset ring-primary')}>
        {children}
      </div>
    </li>
  );
};

const FixedRow = ({ row, active }: { row: Exclude<Row, { kind: 'page' | 'section' }>; active: boolean }) => {
  const hint = (text: string, indent = false) => (
    <p
      className={cn(
        'my-1 rounded-md border border-dashed border-sidebar-border px-3 py-2.5 text-xs text-muted-foreground',
        indent && 'ml-7',
        active && 'border-primary bg-primary/10 text-foreground',
      )}
    >
      {text}
    </p>
  );
  switch (row.kind) {
    case 'group':
      return (
        <p className="truncate px-1 pb-1 pt-2 text-xs font-semibold uppercase tracking-wider text-sidebar-foreground/60">
          {row.group.label}
        </p>
      );
    case 'group-end':
      return row.group.entries.length === 0
        ? hint('Nhóm trống nên không hiện trên menu. Kéo mục vào đây.')
        : <div className={cn('h-2.5 rounded', active && 'bg-primary/30')} />;
    case 'section-empty':
      return hint('Mục trống sẽ không hiện trên menu. Kéo mục vào đây.', true);
    case 'hidden':
      return (
        <p
          className={cn(
            'mt-2 flex items-center gap-2 border-t border-sidebar-border px-1 pb-1 pt-3 text-xs font-semibold uppercase tracking-wider text-sidebar-foreground/60',
            active && 'text-primary',
          )}
        >
          <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
          Đang ẩn{row.count > 0 ? ` (${row.count})` : ''}
        </p>
      );
    case 'hidden-empty':
      return hint('Kéo mục không dùng vào đây. Lúc nào cũng đưa lại được.');
  }
};

interface MovableRowProps {
  row: Extract<Row, { kind: 'page' | 'section' }>;
  disabled: boolean;
  dragging: boolean;
  hintId: string;
  onStep: (by: -1 | 1) => void;
  onToggle: (sectionId: string) => void;
  form: React.ReactNode;
  menu: React.ReactNode;
}

const MovableRow = ({ row, disabled, dragging, hintId, onStep, onToggle, form, menu }: MovableRowProps) => {
  const { setNodeRef, listeners } = useDraggable({ id: row.key, disabled });
  const RowIcon = rowIcon(row);
  const title = rowTitle(row);
  const hidden = row.kind === 'page' && row.at.in === 'hidden';
  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    if (!disabled) onStep(event.key === 'ArrowUp' ? -1 : 1);
  };
  return (
    <div className={cn('rounded-md', row.kind === 'page' && row.at.in === 'section' && 'ml-6', dragging && 'opacity-40')}>
      <div className="flex min-h-11 items-center rounded-md hover:bg-sidebar-accent/60 lg:min-h-9">
        <div
          ref={setNodeRef}
          {...listeners}
          className={cn(
            'flex min-w-0 flex-1 touch-manipulation select-none items-center self-stretch [-webkit-touch-callout:none]',
            !disabled && 'cursor-grab active:cursor-grabbing',
          )}
        >
          <button
            type="button"
            data-menu-grip={row.key}
            aria-label={hidden ? `${title}, đang ẩn` : `Đổi chỗ ${spokenTitle(row)}`}
            aria-describedby={hidden ? undefined : hintId}
            disabled={disabled}
            onKeyDown={onKeyDown}
            className="grid w-7 flex-none cursor-[inherit] place-items-center self-stretch rounded text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <GripVertical className="h-4 w-4" aria-hidden="true" />
          </button>
          <RowIcon className={cn('mr-2 h-4 w-4 flex-none', hidden && 'opacity-50')} />
          {row.kind === 'section' ? (
            <button
              type="button"
              aria-expanded={row.open}
              onClick={() => onToggle(row.section.id)}
              className="flex min-w-0 flex-1 cursor-[inherit] items-center gap-1 self-stretch rounded text-left text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="truncate">{title}</span>
              <span className="flex-none text-xs font-normal text-muted-foreground">({row.section.pages.length})</span>
              <ChevronDown
                aria-hidden="true"
                className={cn('ml-auto h-4 w-4 flex-none text-muted-foreground transition-transform', row.open && 'rotate-180')}
              />
            </button>
          ) : (
            <span className={cn('truncate text-sm', hidden && 'text-muted-foreground')}>{title}</span>
          )}
        </div>
        {menu}
      </div>
      {form ? <div className="px-1 pb-2">{form}</div> : null}
    </div>
  );
};

const DragPreview = ({ row }: { row: Extract<Row, { kind: 'page' | 'section' }> }) => {
  const RowIcon = rowIcon(row);
  return (
    <div className="flex h-9 w-fit max-w-52 cursor-grabbing items-center gap-2 rounded-md border border-primary/40 bg-background px-2.5 text-sm shadow-lg">
      <RowIcon className="h-4 w-4 flex-none" />
      <span className="truncate font-medium">{rowTitle(row)}</span>
    </div>
  );
};

interface RowMenuProps {
  row: Extract<Row, { kind: 'page' | 'section' }>;
  disabled: boolean;
  canUp: boolean;
  canDown: boolean;
  sections: readonly SectionView[];
  /** Ô nhập của biểu mẫu mà mục «Đổi tên» / «Bớt» vừa mở ra. */
  formFieldId: string;
  onStep: (by: -1 | 1) => void;
  onMoveInto: (sectionId: string) => void;
  onMoveOut: (sectionId: string) => void;
  onHide: () => void;
  onRename: () => void;
  onRemove: () => void;
}

const RowMenu = ({
  row, disabled, canUp, canDown, sections, formFieldId,
  onStep, onMoveInto, onMoveOut, onHide, onRename, onRemove,
}: RowMenuProps) => {
  const inSection = row.kind === 'page' && row.at.in === 'section' ? row.at.id : null;
  const targets = sections.filter((section) => section.id !== inSection);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={`Tuỳ chọn cho ${spokenTitle(row)}`}
          className="grid h-11 w-11 flex-none place-items-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:h-8 lg:w-8"
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="max-w-64"
        onCloseAutoFocus={(event) => {
          // «Đổi tên» và «Bớt» mở một biểu mẫu: tiêu điểm vào đó, không về nút ba chấm.
          const field = document.getElementById(formFieldId);
          if (!field) return;
          event.preventDefault();
          field.focus();
        }}
      >
        <DropdownMenuItem disabled={!canUp} onSelect={() => onStep(-1)}>Lên trên</DropdownMenuItem>
        <DropdownMenuItem disabled={!canDown} onSelect={() => onStep(1)}>Xuống dưới</DropdownMenuItem>
        <DropdownMenuSeparator />
        {row.kind === 'section' ? (
          <>
            <DropdownMenuItem onSelect={onRename}>Đổi tên</DropdownMenuItem>
            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={onRemove}>
              Bớt mục chính này
            </DropdownMenuItem>
          </>
        ) : (
          <>
            {targets.length > 0 ? (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>Chuyển vào</DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="max-h-[60vh] max-w-60 overflow-y-auto">
                  {targets.map((section) => (
                    <DropdownMenuItem key={section.id} onSelect={() => onMoveInto(section.id)}>
                      <span className="truncate">{section.title}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ) : null}
            {inSection ? (
              <DropdownMenuItem onSelect={() => onMoveOut(inSection)}>Để riêng bên ngoài</DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onSelect={onHide}>Ẩn khỏi menu</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

// ------------------------------------------------------------------ biểu mẫu

interface TitleFormProps {
  fieldId: string;
  label: string;
  submitLabel: string;
  initialValue: string;
  taken: (title: string) => boolean;
  onSubmit: (title: string) => void;
  onCancel: () => void;
}

const TitleForm = ({ fieldId, label, submitLabel, initialValue, taken, onSubmit, onCancel }: TitleFormProps) => {
  const [value, setValue] = useState(initialValue);
  const [problem, setProblem] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const title = cleanSectionTitle(value);
    if (!title) return setProblem('Nhập tên cho mục chính.');
    if (taken(title)) return setProblem('Đã có mục chính tên này. Chọn tên khác.');
    onSubmit(title);
  };
  return (
    <form className="mt-2 space-y-2" onSubmit={submit}>
      <label htmlFor={fieldId} className="text-xs font-medium">{label}</label>
      <Input
        ref={input}
        id={fieldId}
        value={value}
        maxLength={SECTION_TITLE_MAX}
        autoComplete="off"
        aria-invalid={problem !== ''}
        aria-describedby={problem ? `${fieldId}-loi` : undefined}
        onChange={(event) => { setValue(event.target.value); setProblem(''); }}
      />
      {problem ? <p id={`${fieldId}-loi`} role="alert" className="text-xs text-destructive">{problem}</p> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" className="h-11 lg:h-8" onClick={onCancel}>Thôi</Button>
        <Button type="submit" size="sm" className="h-11 lg:h-8">{submitLabel}</Button>
      </div>
    </form>
  );
};

interface RemoveFormProps {
  fieldId: string;
  section: SectionView;
  groupId: string;
  others: readonly SectionView[];
  onSubmit: (to: PageContainer) => void;
  onCancel: () => void;
}

const RemoveForm = ({ fieldId, section, groupId, others, onSubmit, onCancel }: RemoveFormProps) => {
  const options: { value: string; label: string; to: PageContainer }[] = [
    { value: 'hidden', label: 'Đang ẩn (đưa lại được)', to: { in: 'hidden' } },
    { value: 'alone', label: 'Để riêng bên ngoài', to: { in: 'group', id: groupId } },
    ...others.map((other) => ({ value: sectionKey(other.id), label: other.title, to: { in: 'section' as const, id: other.id } })),
  ];
  const [value, setValue] = useState('hidden');
  return (
    <form
      className="mt-1 space-y-2 rounded-md border border-sidebar-border bg-background p-3"
      onSubmit={(event) => {
        event.preventDefault();
        const chosen = options.find((option) => option.value === value);
        if (chosen) onSubmit(chosen.to);
      }}
    >
      <label htmlFor={fieldId} className="block text-sm">
        Bớt «{section.title}». Chuyển {section.pages.length} mục bên trong vào:
      </label>
      <select
        id={fieldId}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        className="h-11 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:h-9"
      >
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" className="h-11 lg:h-8" onClick={onCancel}>Thôi</Button>
        <Button type="submit" variant="destructive" size="sm" className="h-11 lg:h-8">Bớt mục</Button>
      </div>
    </form>
  );
};

export default SidebarMenuEditor;
