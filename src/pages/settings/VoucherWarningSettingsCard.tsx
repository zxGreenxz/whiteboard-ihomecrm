import { toast } from 'sonner';
import { QueryRegion } from '@/components/errors/QueryRegion';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { useOrganization } from '@/contexts/OrganizationContext';
import { useCanManageReceivingCashbooks } from '@/hooks/useCanManageReceivingCashbooks';
import { useSaveVoucherWarningSettings, useVoucherWarningSettings, type VoucherWarningSettings } from '@/hooks/useVoucherWarningSettings';
import { actionErrorMessage } from '@/lib/actionFeedback';

/** Loại cảnh báo nào bật, ai nhận tin. Chỉ hiện cho chủ công ty; gạt là lưu ngay. */
export function VoucherWarningSettingsCard() {
  const { allowed } = useCanManageReceivingCashbooks();
  return allowed ? <OwnerCard /> : null;
}

function OwnerCard() {
  const { selectedOrganizationId } = useOrganization();
  const query = useVoucherWarningSettings(selectedOrganizationId);
  const save = useSaveVoucherWarningSettings(selectedOrganizationId);
  // Đang lưu thì hiện giá trị vừa gạt; lưu hỏng thì trở về giá trị của máy chủ.
  const settings = save.isPending ? save.variables : query.data;

  const change = (patch: Partial<VoucherWarningSettings>) => {
    if (!settings) return;
    save.mutate({ ...settings, ...patch }, {
      onSuccess: () => toast.success('Đã lưu cài đặt cảnh báo.'),
      onError: error => toast.error(actionErrorMessage(error, 'Chưa lưu được cài đặt cảnh báo.')),
    });
  };
  const row = (id: string, label: string, hint: string | null, checked: boolean, onChange: (checked: boolean) => void) => (
    <div key={id} className="flex min-h-11 items-center justify-between gap-4 py-1.5">
      <label htmlFor={id} className="min-w-0 text-sm">
        <span className="font-medium">{label}</span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </label>
      <Switch id={id} checked={checked} disabled={save.isPending} onCheckedChange={onChange} />
    </div>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Cảnh báo thu chi</CardTitle>
        <CardDescription>Cảnh báo không chặn khoản chi nào. Xem lại ở trang Thu chi, chọn «Có cảnh báo».</CardDescription>
      </CardHeader>
      <CardContent>
        <QueryRegion label="cài đặt cảnh báo thu chi" queries={[query]} skeleton="list" rows={4}>
          {settings && (
            <div className="space-y-4">
              <div className="divide-y">
                {row('canh-bao-vuot-muc', 'Khoản chi vượt mức', 'Từ mức cảnh báo ở trên, hoặc vượt cam kết chi.', settings.overLimit, overLimit => change({ overLimit }))}
                {row('canh-bao-hoa-hong', 'Hoa hồng do người khác chi', 'Người chi không phải chủ công ty.', settings.commission, commission => change({ commission }))}
              </div>
              <section aria-label="Ai nhận tin">
                <h4 className="text-sm font-semibold">Ai nhận tin</h4>
                <p className="text-xs text-muted-foreground">Chủ công ty luôn nhận. Phiếu lương và khoản hạn chế chỉ báo chủ công ty.</p>
                <div className="mt-1 divide-y">
                  {settings.people.map(person => row(`nhan-canh-bao-${person.userId}`, person.name, person.canApprove ? 'Có quyền duyệt, nhận tin của toà mình duyệt' : null, person.receives,
                    receives => change({ people: settings.people.map(p => (p.userId === person.userId ? { ...p, receives } : p)) })))}
                </div>
              </section>
            </div>
          )}
        </QueryRegion>
      </CardContent>
    </Card>
  );
}
