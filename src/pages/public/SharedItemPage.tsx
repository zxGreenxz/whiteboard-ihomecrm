// =============================================================================
// /xem-file/<ID> — mở mục được chia sẻ từ «Lưu trữ của tôi». Cùng nick với người chia sẻ thì vào thẳng;
// khác nick hoặc chưa đăng nhập thì nhập ID + mật khẩu (mỗi cái 3 ký tự). Phiên chỉ giữ trong trang đang mở.
// =============================================================================
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { Eye, EyeOff, FolderLock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/hooks/useAuth";
import { useOpenShared } from "@/hooks/usePersonalBox";
import { boxTimeLabel, normalizeCode, type SharedItem } from "@/lib/personalBox";
import { BoxContent } from "@/pages/personal-box/BoxContent";

const FIELD = "h-14 text-center font-mono text-3xl uppercase tracking-[0.4em]";

export default function SharedItemPage() {
  const params = useParams<{ code?: string }>();
  const urlCode = normalizeCode(params.code ?? "");
  return <SharedItemView key={urlCode} urlCode={urlCode} />;
}

function SharedItemView({ urlCode }: { urlCode: string }) {
  const [code, setCode] = useState(urlCode);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [opened, setOpened] = useState<SharedItem | null>(null);
  const { data: user, isPending: authPending } = useAuth();
  const { mutateAsync: open, isPending } = useOpenShared();
  const tried = useRef(false);

  useEffect(() => { document.title = "Mở file được chia sẻ"; }, []);

  // Đang đăng nhập đúng nick người chia sẻ: vào thẳng. Không phải thì im lặng để hiện ô nhập.
  useEffect(() => {
    if (tried.current || !user || urlCode.length !== 3) return;
    tried.current = true;
    open({ code: urlCode, password: "" })
      .then((result) => { if (result.status === "OK") setOpened(result); })
      .catch((cause: unknown) => { console.warn("[xem-file] chưa mở được bằng nick đang đăng nhập:", cause); });
  }, [user, urlCode, open]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isPending) return;
    if (code.length !== 3 || password.length !== 3) { setError("ID và mật khẩu mỗi cái đủ 3 ký tự."); return; }
    setError("");
    try {
      const result = await open({ code, password });
      if (result.status === "OK") { setOpened(result); return; }
      setPassword("");
      setShowPassword(false);
      if (result.status === "INVALID") setError("ID hoặc mật khẩu không đúng, hoặc lượt chia sẻ đã hết hạn.");
      else setError(result.wait === "DAY" ? "Nhập sai quá nhiều lần. Thử lại sau 24 giờ hoặc xin người gửi mã mới." : "Nhập sai nhiều lần. Thử lại sau 15 phút.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Chưa mở được. Vui lòng thử lại.");
    }
  };

  if (opened) {
    return (
      <main className="min-h-screen bg-muted/30 px-4 py-6">
        <article className="mx-auto max-w-2xl space-y-3 rounded-2xl border bg-card p-4 shadow-sm" data-testid="shared-item">
          <h1 className="text-lg font-bold">Nội dung được chia sẻ</h1>
          <BoxContent scope={`shared:${opened.item.id}`} body={opened.item.body} files={opened.item.files} session={opened.session} />
          <p className="text-xs text-muted-foreground">Gửi lúc {boxTimeLabel(opened.item.created_at)} · Xem được đến {boxTimeLabel(opened.item.expires_at)}</p>
        </article>
      </main>
    );
  }
  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/30 px-4 py-10">
      <form onSubmit={(event) => void submit(event)} noValidate className="w-full max-w-sm space-y-4 rounded-2xl border bg-card p-6 shadow-sm" data-testid="shared-item-login">
        <FolderLock className="h-9 w-9 text-primary" aria-hidden="true" />
        <div>
          <h1 className="text-lg font-bold">Mở file được chia sẻ</h1>
          <p className="mt-1 text-sm text-muted-foreground">Nhập ID và mật khẩu người gửi đưa cho bạn.</p>
        </div>
        <div className="grid gap-3 min-[360px]:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="shared-code">ID</Label>
            <Input id="shared-code" value={code} autoComplete="off" autoCapitalize="characters" spellCheck={false} autoFocus={!urlCode} className={FIELD} onChange={(event) => setCode(normalizeCode(event.target.value))} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="shared-password">Mật khẩu</Label>
            <div className="relative">
              <Input id="shared-password" type={showPassword ? "text" : "password"} value={password}
                autoComplete="off" autoCapitalize="characters" spellCheck={false} autoFocus={Boolean(urlCode)}
                className="h-14 pl-2 pr-11 text-center font-mono text-2xl uppercase tracking-[0.2em]"
                onChange={(event) => setPassword(normalizeCode(event.target.value))} />
              <button type="button" aria-controls="shared-password" aria-label={showPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
                onClick={() => setShowPassword(visible => !visible)}>
                {showPassword ? <EyeOff className="h-5 w-5" aria-hidden="true" /> : <Eye className="h-5 w-5" aria-hidden="true" />}
              </button>
            </div>
          </div>
        </div>
        {error && <p role="alert" className="rounded-md border border-destructive/40 p-2 text-sm text-destructive">{error}</p>}
        <Button type="submit" size="lg" className="w-full" disabled={isPending || authPending}>{isPending ? "Đang mở…" : "Mở"}</Button>
      </form>
    </main>
  );
}
