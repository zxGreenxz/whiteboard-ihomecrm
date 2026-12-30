// =============================================================================
// /luu-tru — lưu trữ riêng trên nick, dạng đoạn chat: gõ chữ hoặc gửi tệp, máy nào cùng nick cũng thấy.
// Bấm «Chia sẻ» trên một mục mới sinh ID + mật khẩu cho người khác nick (trang /xem-file).
// =============================================================================
import { useCallback, useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { Copy, Images, Paperclip, Send, Share2, Trash2, UploadCloud, X } from "lucide-react";
import { toast } from "sonner";
import MainLayout from "@/components/layout/MainLayout";
import { SkeletonBar } from "@/components/loading/LoadingState";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/useAuth";
import { useBoxItems, useDeleteBoxItem, useSendBoxItem, useShareBoxItem } from "@/hooks/usePersonalBox";
import { copyTextWithFeedback } from "@/lib/clipboardFeedback";
import {
  PERSONAL_BOX_MAX_BYTES, PERSONAL_BOX_MAX_FILES, PERSONAL_BOX_MAX_TEXT, PERSONAL_BOX_SHARE_DAYS, boxTimeLabel, discardDraftFile, shareMessage,
  type BoxItem, type BoxShare, type DraftFile,
} from "@/lib/personalBox";
import { BoxContent } from "./BoxContent";

const PAGE = 50;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : "Chưa làm được. Vui lòng thử lại.");

function transferFiles(data: DataTransfer) {
  // Ảnh chụp màn hình có thể nằm trong cả files và items. Chỉ lấy từ một nguồn.
  if (data.files?.length) return Array.from(data.files);
  return Array.from(data.items ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
}

interface BoxFileTransferProps {
  area: RefObject<HTMLDivElement>;
  addFiles: (files: File[]) => void;
  busy: boolean;
}

function BoxFileTransfer({ area, addFiles, busy }: BoxFileTransferProps) {
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const box = area.current;
    if (!box) return;

    const paste = (event: ClipboardEvent) => {
      if (busy || event.defaultPrevented || !event.clipboardData) return;
      // Khi chưa chọn ô nhập, Chrome có thể gửi paste tới chữ đang được chọn ở bất kỳ đâu trên trang.
      const target = event.target;
      if (box.closest('[aria-hidden="true"], [inert]')) return;
      if (target instanceof Element && !box.contains(target) &&
          target.closest('input, textarea, [contenteditable], [role="textbox"], [role="dialog"], [role="alertdialog"]')) return;
      const files = transferFiles(event.clipboardData);
      if (!files.length) return;
      event.preventDefault();
      addFiles(files);
    };

    const dragOver = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = busy ? "none" : "copy";
      setDragging(!busy);
    };
    const dragLeave = (event: DragEvent) => {
      if (event.relatedTarget instanceof Node && box.contains(event.relatedTarget)) return;
      setDragging(false);
    };
    const drop = (event: DragEvent) => {
      setDragging(false);
      const data = event.dataTransfer;
      if (!data || (!data.types?.includes("Files") && !data.files?.length)) return;
      event.preventDefault();
      if (!busy) addFiles(transferFiles(data));
    };

    document.addEventListener("paste", paste);
    box.addEventListener("dragenter", dragOver);
    box.addEventListener("dragover", dragOver);
    box.addEventListener("dragleave", dragLeave);
    box.addEventListener("drop", drop);
    return () => {
      document.removeEventListener("paste", paste);
      box.removeEventListener("dragenter", dragOver);
      box.removeEventListener("dragover", dragOver);
      box.removeEventListener("dragleave", dragLeave);
      box.removeEventListener("drop", drop);
    };
  }, [area, addFiles, busy]);

  if (!dragging || busy) return null;
  return (
    <div role="status" className="pointer-events-none absolute inset-3 z-10 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-primary bg-background/90 font-medium text-primary">
      <UploadCloud className="h-9 w-9" aria-hidden="true" />
      Thả tệp hoặc ảnh vào đây để đính kèm
    </div>
  );
}

function DraftImage({ file }: { file: File }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const preview = URL.createObjectURL(file);
    setUrl(preview);
    return () => URL.revokeObjectURL(preview);
  }, [file]);
  return <img src={url} alt="" onError={(event) => { event.currentTarget.hidden = true; }} className="h-8 w-8 shrink-0 rounded-full object-cover" />;
}

function Composer({ userId, area, onSent }: { userId: string; area: RefObject<HTMLDivElement>; onSent(): void }) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<DraftFile[]>([]);
  const [progress, setProgress] = useState(0);
  const draftId = useRef(crypto.randomUUID());
  const album = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const send = useSendBoxItem();

  const addFiles = useCallback((picked: File[]) => {
    const fit = picked.filter((file) => file.size > 0 && file.size <= PERSONAL_BOX_MAX_BYTES);
    if (fit.length < picked.length) toast.error("Mỗi tệp tối đa 50 MB và không được rỗng.");
    if (files.length + fit.length > PERSONAL_BOX_MAX_FILES) toast.error(`Mỗi lần gửi tối đa ${PERSONAL_BOX_MAX_FILES} tệp.`);
    const added = fit.slice(0, PERSONAL_BOX_MAX_FILES).map((file) => ({ key: crypto.randomUUID(), file }));
    if (added.length) setFiles((current) => [...current, ...added].slice(0, PERSONAL_BOX_MAX_FILES));
  }, [files.length]);
  const chooseFiles = (input: HTMLInputElement) => {
    const picked = Array.from(input.files ?? []);
    input.value = "";
    if (input === album.current) {
      const images = picked.filter((file) => file.type.startsWith("image/"));
      if (images.length < picked.length) toast.error("Chỉ chọn ảnh từ album. Với tệp khác, hãy bấm Tệp.");
      addFiles(images);
    } else {
      addFiles(picked);
    }
  };
  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (send.isPending || (!text.trim() && !files.length)) return;
    try {
      await send.mutateAsync({ userId, id: draftId.current, body: text, files, onProgress: setProgress });
      draftId.current = crypto.randomUUID();
      setText("");
      setFiles([]);
      onSent();
    } catch (error) {
      toast.error(messageOf(error));
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="shrink-0 border-t bg-background p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <BoxFileTransfer area={area} addFiles={addFiles} busy={send.isPending} />
      <div className="mx-auto max-w-3xl space-y-2">
        {files.length > 0 && (
          <ul aria-label="Tệp đính kèm" className="flex max-h-[30dvh] flex-wrap gap-2 overflow-y-auto">
            {files.map((draft) => (
              <li key={draft.key} className="flex max-w-full items-center gap-1 rounded-full bg-muted py-1 pl-3 pr-1 text-sm">
                {draft.file.type.startsWith("image/") && <DraftImage file={draft.file} />}
                <span className="max-w-[200px] truncate" title={draft.file.name}>{draft.file.name}</span>
                <button type="button" aria-label={`Bỏ ${draft.file.name}`} disabled={send.isPending} className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-background"
                  onClick={() => { setFiles(files.filter((row) => row.key !== draft.key)); void discardDraftFile(draft); }}>
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-end gap-2">
          <input ref={album} type="file" accept="image/*" multiple hidden disabled={send.isPending} data-testid="box-photo-input"
            onChange={(event) => chooseFiles(event.currentTarget)} />
          <input ref={picker} type="file" multiple hidden disabled={send.isPending} data-testid="box-file-input"
            onChange={(event) => chooseFiles(event.currentTarget)} />
          <Button type="button" variant="outline" size="icon" className="h-11 w-11 shrink-0 flex-col gap-0.5 text-xs lg:hidden"
            aria-label="Chọn ảnh từ album" disabled={send.isPending} onClick={() => album.current?.click()}>
            <Images className="h-5 w-5" aria-hidden="true" />
            Ảnh
          </Button>
          <Button type="button" variant="outline" size="icon" className="h-11 w-11 shrink-0 flex-col gap-0.5 text-xs"
            aria-label="Chọn tệp" disabled={send.isPending} onClick={() => picker.current?.click()}>
            <Paperclip className="h-5 w-5" aria-hidden="true" />
            <span className="lg:hidden">Tệp</span>
          </Button>
          <Textarea value={text} onChange={(event) => setText(event.target.value)} maxLength={PERSONAL_BOX_MAX_TEXT} rows={1} disabled={send.isPending}
            aria-label="Nội dung" placeholder="Nhập nội dung" className="max-h-40 min-h-[44px] min-w-0 flex-1 resize-none text-base"
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || window.matchMedia("(pointer: coarse)").matches) return;
              event.preventDefault();
              void submit();
            }} />
          <Button type="submit" size="icon" className="h-11 w-11 shrink-0" aria-label="Gửi" disabled={send.isPending || (!text.trim() && !files.length)}>
            <Send className="h-5 w-5" aria-hidden="true" />
          </Button>
        </div>
        {send.isPending
          ? <p role="status" className="text-xs text-muted-foreground">{files.length ? `Đang gửi tệp ${Math.min(progress + 1, files.length)}/${files.length}…` : "Đang gửi…"}</p>
          : <p className="hidden text-center text-xs text-muted-foreground sm:block">Kéo thả hoặc nhấn Ctrl+V để đính kèm tệp và ảnh.</p>}
      </div>
    </form>
  );
}

function ShareDialog({ share, busy, onRenew, onStop, onClose }: { share: BoxShare; busy: boolean; onRenew(): void; onStop(): void; onClose(): void }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-sm" data-testid="box-share-dialog">
        <DialogHeader>
          <DialogTitle>Chia sẻ cho người khác</DialogTitle>
          <DialogDescription>Người nhận mở link rồi nhập ID và mật khẩu. Hết hạn {boxTimeLabel(share.expires_at)}.</DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-2 gap-3 text-center">
          <div className="rounded-lg border p-3"><dt className="text-xs text-muted-foreground">ID</dt><dd className="font-mono text-3xl font-bold tracking-widest" data-testid="box-share-code">{share.code}</dd></div>
          <div className="rounded-lg border p-3"><dt className="text-xs text-muted-foreground">Mật khẩu</dt><dd className="font-mono text-3xl font-bold tracking-widest" data-testid="box-share-password">{share.password}</dd></div>
        </dl>
        <Button type="button" size="lg" onClick={() => void copyTextWithFeedback(shareMessage(share), "link, ID và mật khẩu")}>
          <Copy className="mr-2 h-4 w-4" aria-hidden="true" />Chép link, ID và mật khẩu
        </Button>
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onRenew}>Đổi mã mới</Button>
          <Button type="button" variant="outline" disabled={busy} className="text-destructive" onClick={onStop}>Ngừng chia sẻ</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function PersonalBoxPage() {
  const { data: user } = useAuth();
  // Đổi nick phải bỏ cả danh sách tạm khi phân trang, bản nháp và hộp thoại đang mở.
  return user ? <PersonalBox key={user.id} userId={user.id} /> : null;
}

function PersonalBox({ userId }: { userId: string }) {
  const [limit, setLimit] = useState(PAGE);
  const [sharingId, setSharingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<BoxItem | null>(null);
  const box = useBoxItems(userId, limit);
  const share = useShareBoxItem();
  const remove = useDeleteBoxItem();
  const area = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const items = box.data?.items ?? [];
  const newestId = items.at(-1)?.id;
  const sharing = items.find((item) => item.id === sharingId)?.share ?? null;

  // Mở trang hoặc có mục mới thì nhảy xuống cuối; xem mục cũ hơn không đổi mục cuối nên giữ nguyên chỗ.
  useEffect(() => { if (newestId) end.current?.scrollIntoView({ block: "end" }); }, [newestId]);

  const changeShare = async (id: string, days: number | null) => {
    try {
      await share.mutateAsync({ id, days });
      setSharingId(days === null ? null : id);
      if (days === null) toast.success("Đã ngừng chia sẻ.");
    } catch (error) {
      toast.error(messageOf(error));
    }
  };
  const confirmDelete = async () => {
    if (!deleting) return;
    try {
      await remove.mutateAsync(deleting);
      setDeleting(null);
    } catch (error) {
      toast.error(messageOf(error));
    }
  };

  return (
    <MainLayout fullBleed>
      <div ref={area} className="relative flex h-full min-w-0 flex-col bg-muted/30">
        <h1 className="hidden shrink-0 border-b bg-background px-4 py-3 text-base font-bold lg:block">Lưu trữ của tôi</h1>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4" data-testid="box-feed">
          <div className="mx-auto flex max-w-3xl flex-col gap-3">
            {box.isPending && <div className="space-y-3" aria-busy="true" aria-label="Đang tải"><SkeletonBar className="ml-auto h-16 w-2/3" /><SkeletonBar className="ml-auto h-24 w-1/2" /></div>}
            {box.isError && !box.data && (
              <div role="alert" className="rounded-lg border border-destructive/40 bg-background p-4 text-sm">
                <p className="text-destructive">{messageOf(box.error)}</p>
                <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => void box.refetch()}>Thử lại</Button>
              </div>
            )}
            {box.data && items.length < box.data.total && (
              <Button type="button" variant="ghost" size="sm" className="mx-auto" disabled={box.isFetching} onClick={() => setLimit(limit + PAGE)}>Xem mục cũ hơn</Button>
            )}
            {box.data && !items.length && <p className="py-10 text-center text-sm text-muted-foreground">Chưa có gì. Nhập nội dung, chọn ảnh hoặc tệp ở dưới để lưu.</p>}
            {items.map((item) => (
              <article key={item.id} className="ml-auto w-fit min-w-[220px] max-w-[88%] rounded-2xl border bg-card p-3 shadow-sm" data-testid="box-item">
                <BoxContent scope={userId} body={item.body} files={item.files} />
                <div className="mt-2 flex items-center gap-1 text-xs text-muted-foreground">
                  <time dateTime={item.created_at} className="mr-auto pr-2">{boxTimeLabel(item.created_at)}</time>
                  {item.body && (
                    <Button type="button" variant="ghost" size="icon" className="h-9 w-9" aria-label="Chép nội dung" onClick={() => void copyTextWithFeedback(item.body, "nội dung")}><Copy className="h-4 w-4" aria-hidden="true" /></Button>
                  )}
                  <Button type="button" variant="ghost" size="icon" className="h-9 w-9" aria-label="Xoá" onClick={() => setDeleting(item)}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
                  <Button type="button" variant={item.share ? "secondary" : "ghost"} size="sm" className="h-9 px-2" disabled={share.isPending}
                    onClick={() => (item.share ? setSharingId(item.id) : void changeShare(item.id, PERSONAL_BOX_SHARE_DAYS))}>
                    <Share2 className="mr-1 h-4 w-4" aria-hidden="true" />{item.share ? `Đang chia sẻ · ${item.share.code}` : "Chia sẻ"}
                  </Button>
                </div>
              </article>
            ))}
            <div ref={end} />
          </div>
        </div>
        {!(box.isError && !box.data) && <Composer userId={userId} area={area} onSent={() => end.current?.scrollIntoView({ block: "end" })} />}
      </div>
      {sharingId && sharing && (
        <ShareDialog share={sharing} busy={share.isPending} onClose={() => setSharingId(null)}
          onRenew={() => void changeShare(sharingId, PERSONAL_BOX_SHARE_DAYS)} onStop={() => void changeShare(sharingId, null)} />
      )}
      <AlertDialog open={Boolean(deleting)} onOpenChange={(open) => { if (!open && !remove.isPending) setDeleting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Xoá mục này?</AlertDialogTitle>
            <AlertDialogDescription>Nội dung và tệp sẽ mất hẳn, không lấy lại được. Link đã chia sẻ cũng ngừng mở.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={remove.isPending}>Giữ lại</AlertDialogCancel>
            <AlertDialogAction disabled={remove.isPending} onClick={(event) => { event.preventDefault(); void confirmDelete(); }}>{remove.isPending ? "Đang xoá…" : "Xoá"}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </MainLayout>
  );
}
