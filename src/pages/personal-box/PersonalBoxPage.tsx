// =============================================================================
// /luu-tru — lưu trữ riêng trên nick, dạng đoạn chat: gõ chữ hoặc gửi tệp, máy nào cùng nick cũng thấy.
// Bấm «Chia sẻ» trên một mục mới sinh ID + mật khẩu cho người khác nick (trang /xem-file).
// =============================================================================
import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent } from "react";
import { Copy, Paperclip, Send, Share2, Trash2, X } from "lucide-react";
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

function Composer({ userId, onSent }: { userId: string; onSent(): void }) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<DraftFile[]>([]);
  const [progress, setProgress] = useState(0);
  const draftId = useRef(crypto.randomUUID());
  const picker = useRef<HTMLInputElement>(null);
  const send = useSendBoxItem();

  const addFiles = (picked: File[]) => {
    const fit = picked.filter((file) => file.size > 0 && file.size <= PERSONAL_BOX_MAX_BYTES);
    if (fit.length < picked.length) toast.error("Mỗi tệp tối đa 50 MB và không được rỗng.");
    if (files.length + fit.length > PERSONAL_BOX_MAX_FILES) toast.error(`Mỗi lần gửi tối đa ${PERSONAL_BOX_MAX_FILES} tệp.`);
    setFiles([...files, ...fit.map((file) => ({ key: crypto.randomUUID(), file }))].slice(0, PERSONAL_BOX_MAX_FILES));
  };
  const paste = (event: ClipboardEvent) => {
    const pasted = Array.from(event.clipboardData.files);
    if (pasted.length && !send.isPending) { event.preventDefault(); addFiles(pasted); }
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
      <div className="mx-auto max-w-3xl space-y-2">
        {files.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {files.map((draft) => (
              <li key={draft.key} className="flex max-w-full items-center gap-1 rounded-full bg-muted py-1 pl-3 pr-1 text-sm">
                <span className="max-w-[200px] truncate">{draft.file.name}</span>
                <button type="button" aria-label={`Bỏ ${draft.file.name}`} disabled={send.isPending} className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-background"
                  onClick={() => { setFiles(files.filter((row) => row.key !== draft.key)); void discardDraftFile(draft); }}>
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-end gap-2">
          <input ref={picker} type="file" multiple hidden data-testid="box-file-input"
            onChange={(event) => { addFiles(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
          <Button type="button" variant="outline" size="icon" className="h-11 w-11 shrink-0" aria-label="Chọn tệp" disabled={send.isPending} onClick={() => picker.current?.click()}>
            <Paperclip className="h-5 w-5" aria-hidden="true" />
          </Button>
          <Textarea value={text} onChange={(event) => setText(event.target.value)} onPaste={paste} maxLength={PERSONAL_BOX_MAX_TEXT} rows={1} disabled={send.isPending}
            aria-label="Nội dung" placeholder="Nhập hoặc dán vào đây" className="max-h-40 min-h-[44px] flex-1 resize-none text-base"
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || window.matchMedia("(pointer: coarse)").matches) return;
              event.preventDefault();
              void submit();
            }} />
          <Button type="submit" size="icon" className="h-11 w-11 shrink-0" aria-label="Gửi" disabled={send.isPending || (!text.trim() && !files.length)}>
            <Send className="h-5 w-5" aria-hidden="true" />
          </Button>
        </div>
        {send.isPending && <p role="status" className="text-xs text-muted-foreground">{files.length ? `Đang gửi tệp ${Math.min(progress + 1, files.length)}/${files.length}…` : "Đang gửi…"}</p>}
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
  const [limit, setLimit] = useState(PAGE);
  const [sharingId, setSharingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<BoxItem | null>(null);
  const box = useBoxItems(user?.id, limit);
  const share = useShareBoxItem();
  const remove = useDeleteBoxItem();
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
      <div className="flex h-full min-w-0 flex-col bg-muted/30">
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
            {box.data && !items.length && <p className="py-10 text-center text-sm text-muted-foreground">Chưa có gì. Nhập nội dung hoặc chọn tệp ở dưới để lưu.</p>}
            {items.map((item) => (
              <article key={item.id} className="ml-auto w-fit min-w-[220px] max-w-[88%] rounded-2xl border bg-card p-3 shadow-sm" data-testid="box-item">
                {user && <BoxContent scope={user.id} body={item.body} files={item.files} />}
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
        {user && !(box.isError && !box.data) && <Composer userId={user.id} onSent={() => end.current?.scrollIntoView({ block: "end" })} />}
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
