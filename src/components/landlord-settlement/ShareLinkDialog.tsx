// Link riêng cho chủ nhà và từng kế toán, thu hồi độc lập.
import { crmWebOrigin } from '@/lib/mobileRuntime';
import { useEffect, useState } from 'react';
import { Copy, Link2, Plus, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SkeletonBar } from '@/components/loading/LoadingState';
import {
  useCreateLandlordShareLink,
  useLandlordShareLinks,
  useRevokeLandlordShareLink,
} from '@/hooks/useLandlordSettlement';
import { landlordErrorMessage, landlordShareUrl } from '@/lib/landlordSettlement';

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success('Đã sao chép link');
  } catch {
    toast.error('Trình duyệt chặn sao chép — bấm giữ vào link để sao chép tay');
  }
}

export function ShareLinkDialog({
  open, onOpenChange, buildingId, buildingName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  buildingId: string;
  buildingName: string;
}) {
  const links = useLandlordShareLinks(buildingId, open);
  const create = useCreateLandlordShareLink();
  const revoke = useRevokeLandlordShareLink();
  const [accountant, setAccountant] = useState(false);
  const [label, setLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  // thu hồi không lùi được: bấm lần đầu chỉ hỏi lại ngay trên nút
  const [confirmToken, setConfirmToken] = useState<string | null>(null);
  // đóng hộp bằng bất kỳ đường nào (nút Đóng, Escape, bấm ra ngoài) đều bỏ trạng thái chờ xác nhận thu hồi
  useEffect(() => {
    if (!open) {
      setConfirmToken(null);
      setAccountant(false);
      setLabel('');
      setError(null);
    }
  }, [open]);
  const origin = typeof window !== 'undefined' ? crmWebOrigin() : '';

  const onCreate = async () => {
    setError(null);
    const name = label.trim();
    if (accountant && !name) { setError('Nhập tên kế toán để chủ nhà biết ai đã kiểm.'); return; }
    try {
      const r = await create.mutateAsync(accountant ? { buildingId, accountantName: name } : { buildingId, label: name || null });
      setLabel('');
      await copyText(landlordShareUrl(origin, r.token));
    } catch (err) {
      setError(landlordErrorMessage(err, 'Chưa tạo được link'));
    }
  };

  const onRevoke = async (token: string) => {
    setError(null);
    setConfirmToken(null);
    try {
      await revoke.mutateAsync({ token });
      toast.success('Đã thu hồi link quyết toán');
    } catch (err) {
      setError(landlordErrorMessage(err, 'Chưa thu hồi được link'));
    }
  };

  const active = (links.data ?? []).filter((l) => !l.revoked_at);
  const revoked = (links.data ?? []).filter((l) => l.revoked_at);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Chia sẻ quyết toán — {buildingName}</DialogTitle>
          <DialogDescription>
            Cả hai loại link đều xem được quyết toán các tháng đã chọn ở “Tháng cho chủ nhà”.
          </DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-4">
          <div className="space-y-2">
            <div role="group" aria-label="Người nhận link" className="grid grid-cols-2 rounded-lg bg-muted p-1">
              {([false, true] as const).map((role) => (
                <Button key={String(role)} type="button" variant="ghost" size="sm" aria-pressed={accountant === role}
                  className={accountant === role ? 'bg-background shadow-sm' : 'text-muted-foreground'}
                  disabled={create.isPending}
                  onClick={() => {
                    if (role === accountant) return;
                    setAccountant(role);
                    setLabel('');
                    setError(null);
                    setConfirmToken(null);
                  }}>
                  {role ? 'Kế toán' : 'Chủ nhà'}
                </Button>
              ))}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {accountant
                ? 'Cấp riêng một link cho mỗi kế toán. Ai có link đều có thể đánh dấu thu chi dưới tên này. Link kế toán không thể xác nhận bàn giao.'
                : 'Chủ nhà xem người đã kiểm từng khoản và xác nhận đã xem số liệu khi tháng đã chốt.'}
            </p>
          </div>
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1 space-y-1.5">
              <Label htmlFor="link-label">{accountant ? 'Tên kế toán' : 'Nhãn (không bắt buộc)'}</Label>
              <Input id="link-label" value={label} required={accountant} maxLength={accountant ? 80 : 120}
                onChange={(e) => { setLabel(e.target.value); setError(null); }} disabled={create.isPending}
                placeholder={accountant ? 'Họ và tên người kiểm' : 'Ví dụ: gửi Zalo chủ nhà'} />
            </div>
            <Button type="button" onClick={onCreate} disabled={create.isPending}>
              <Plus className="mr-1 h-4 w-4" />{create.isPending ? 'Đang tạo…' : 'Tạo link'}
            </Button>
          </div>

          {links.isLoading && <div className="space-y-2"><SkeletonBar className="h-10 w-full" /><SkeletonBar className="h-10 w-full" /></div>}
          {links.isError && <p role="alert" className="text-sm text-destructive">{landlordErrorMessage(links.error, 'Chưa tải được danh sách link')}</p>}

          {links.data && (
            <div className="space-y-2">
              {active.length === 0 && <p className="text-sm text-muted-foreground">Chưa có link nào đang mở.</p>}
              {active.map((l) => {
                const url = landlordShareUrl(origin, l.token);
                return (
                  <div key={l.token} className="min-w-0 rounded-md border p-2">
                    <div className="mb-1 flex min-w-0 items-center gap-2 text-sm font-semibold">
                      <Badge variant={l.accountant_name ? 'default' : 'secondary'} className="shrink-0">
                        {l.accountant_name ? 'Kế toán' : 'Chủ nhà'}
                      </Badge>
                      <span className="min-w-0 [overflow-wrap:anywhere]">{l.accountant_name ?? l.label}</span>
                    </div>
                    <div className="flex min-w-0 items-center gap-2">
                      <Link2 className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate font-mono text-xs" title={url}>{url}</span>
                      <Button type="button" variant="ghost" size="sm" className="h-7 px-2" onClick={() => copyText(url)}>
                        <Copy className="mr-1 h-3.5 w-3.5" />Sao chép
                      </Button>
                      <Button type="button" variant={confirmToken === l.token ? 'destructive' : 'ghost'} size="sm"
                        className={confirmToken === l.token ? 'h-7 px-2' : 'h-7 px-2 text-destructive'} disabled={revoke.isPending}
                        onClick={() => (confirmToken === l.token ? onRevoke(l.token) : setConfirmToken(l.token))}>
                        <XCircle className="mr-1 h-3.5 w-3.5" />{confirmToken === l.token ? 'Bấm lần nữa để thu hồi' : 'Thu hồi'}
                      </Button>
                    </div>
                    <p className="mt-1 pl-6 text-xs text-muted-foreground">
                      Tạo {new Date(l.created_at).toLocaleString('vi-VN')}
                    </p>
                  </div>
                );
              })}
              {revoked.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  <Badge variant="outline" className="mr-1">{revoked.length}</Badge>link đã thu hồi.
                </p>
              )}
            </div>
          )}

          {error && <p role="alert" className="rounded-md border border-destructive/40 p-2 text-sm text-destructive">{error}</p>}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Đóng</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
