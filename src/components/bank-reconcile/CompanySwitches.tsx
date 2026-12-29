import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { bank, type SettingChange } from '@/lib/bank-reconcile/service';
import { ledgerRoot, type Scope } from '@/lib/bank-reconcile/queries';
import { flagKey } from '@/lib/bank-reconcile/context';
import { errorMessage } from '@/lib/bank-reconcile/messages';

type OptionProps = { label: string; active: boolean; locked: boolean; toggle: (on: boolean) => void; children: ReactNode };

function Option({ label, active, locked, toggle, children }: OptionProps) {
  const hint = useId();
  return <div className="min-w-0 rounded-lg border bg-card px-3 pb-3">
    <label className="flex min-h-11 items-center justify-between gap-3 font-semibold">
      {label}
      <Switch aria-label={label} aria-describedby={hint} checked={active} disabled={locked} onCheckedChange={toggle} />
    </label>
    <p id={hint} className="text-[13px] leading-5 text-muted-foreground">{children}</p>
  </div>;
}

type Props = {
  scope: Scope;
  wrap?: (controls: ReactNode, enabled: boolean) => ReactNode;
  nextStep?: (enabled: boolean, confirm: boolean) => ReactNode;
};

export function CompanySwitches({ scope, wrap, nextStep }: Props) {
  const client = useQueryClient();
  const queryKey = ['bank-reconcile-settings', scope.org, scope.actor, scope.permissions];
  const query = useQuery({
    queryKey, queryFn: () => bank.settings(scope.org), retry: false, gcTime: 0,
    meta: { errorDisplay: 'inline' },
  });
  const { org, actor, permissions } = scope;
  useEffect(() => {
    if (query.isError || !query.data) return;
    client.setQueryData(flagKey({ org, actor, permissions }), query.data);
  }, [client, org, actor, permissions, query.data, query.isError]);
  const writing = useRef(false);
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState('');
  async function change(x: SettingChange) {
    if (writing.current || query.isFetching) return;
    writing.current = true;
    setSaving(true);
    setIssue('');
    try {
      const next = await bank.settings(scope.org, crypto.randomUUID(), x);
      client.setQueryData(queryKey, next);
      client.setQueryData(flagKey(scope), next);
      if (next.enabled) void client.invalidateQueries({ queryKey: ledgerRoot(scope) });
    } catch (error) {
      setIssue(errorMessage(error));
      void query.refetch();
    } finally { writing.current = false; setSaving(false); }
  }
  const options = query.data;
  if (query.isError) return <div role="alert" className="text-sm">Chưa đọc được cài đặt. {errorMessage(query.error)}
    <Button variant="outline" className="ml-2 min-h-11" onClick={() => void query.refetch()}>Tải lại</Button></div>;
  if (!options) return <p role="status">Đang đọc cài đặt…</p>;
  const { enabled, rev, confirmEnabled, canManage } = options;
  const busy = saving || query.isFetching;
  const controls = (
    <fieldset className="min-w-0 space-y-2 text-sm">
      <legend className="sr-only">Cài đặt đối soát của công ty</legend>
      <div className="grid gap-2 lg:grid-cols-2">
        <Option label="Dò tiền vào" active={enabled} locked={busy || (!enabled && !canManage)}
          toggle={value => void change({ rev, enabled: value })}>
          Tìm tiền vào trên các sổ đã gắn để so với phiếu thu. {enabled
            ? 'Tắt mục này cũng tắt ghép phiếu và AI.' : 'Bật trước để mở các lựa chọn còn lại.'}
        </Option>
        <Option label="Cho xác nhận ghép" active={confirmEnabled} locked={busy || !canManage || !enabled}
          toggle={value => void change({ rev, confirmEnabled: value })}>
          Cho chủ công ty và người có quyền ghép một khoản tiền vào với phiếu đã lưu. Ghép không thu tiền lần nữa.
        </Option>
        <Option label="AI đối soát" active={options.aiEnabled} locked={busy || !canManage || !enabled}
          toggle={value => void change({ rev, aiEnabled: value })}>
          Tùy chọn. 9router có thể so tên người chuyển với tên khách. Chỉ khi bạn bấm gửi, 9router mới nhận toàn bộ ảnh bill.
        </Option>
        {options.autoBill !== undefined && <Option label="Tự ghép theo giờ bill MB" active={options.autoBill}
          locked={busy || !canManage || !enabled || !confirmEnabled || !options.aiEnabled}
          toggle={value => void change({ rev, autoBill: value })}>
          {confirmEnabled && options.aiEnabled
            ? 'Máy chủ iHome tự dò sổ đã kết nối kể cả khi đóng CRM. Khi mở CRM, thiết bị cũng có thể đọc ảnh trong 90 ngày gần nhất. Chỉ ghép khi số tiền, ngày giờ, người chuyển và tài khoản nhận khớp duy nhất. Tắt để dừng cả hai.'
            : 'Bật Cho xác nhận ghép và AI đối soát trước. Tắt một trong hai sẽ dừng tự ghép.'}
        </Option>}
      </div>
      {!canManage && <p className="text-muted-foreground">Chỉ chủ công ty có thể bật dò tiền, cho xác nhận ghép, bật AI hoặc tự ghép.</p>}
      {saving && <p role="status">Đang lưu cài đặt…</p>}
      {issue && <p role="alert" className="text-destructive">{issue}</p>}
    </fieldset>
  );
  return <>
    {wrap ? wrap(controls, enabled) : controls}
    {nextStep?.(enabled, confirmEnabled)}
  </>;
}
