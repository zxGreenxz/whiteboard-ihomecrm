import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { bank, type SettingChange } from '@/lib/bank-reconcile/service';
import type { Scope } from '@/lib/bank-reconcile/queries';
import { flagKey, ledgerRoot } from '@/lib/bank-reconcile/context';
import { errorMessage } from '@/lib/bank-reconcile/messages';

export function CompanySwitches({ scope, hideAI }: { scope: Scope; hideAI?: boolean }) {
  const client = useQueryClient();
  const queryKey = ['bank-reconcile-settings', scope.org, scope.actor, scope.permissions];
  const query = useQuery({
    queryKey, queryFn: () => bank.settings(scope.org), retry: false, gcTime: 0,
    meta: { errorDisplay: 'inline' },
  });
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState('');
  async function change(x: SettingChange) {
    setSaving(true);
    setIssue('');
    try {
      const next = await bank.settings(scope.org, crypto.randomUUID(), x);
      client.setQueryData(queryKey, next);
      client.setQueryData(flagKey(scope), { enabled: next.enabled, canManage: next.canManage });
      if (next.enabled) void client.invalidateQueries({ queryKey: ledgerRoot(scope) });
    } catch (error) {
      setIssue(errorMessage(error));
      void query.refetch();
    } finally { setSaving(false); }
  }
  const options = query.data;
  if (query.isError) return <div role="alert" className="text-sm">Chưa đọc được cài đặt. {errorMessage(query.error)}
    <Button variant="outline" className="ml-2 min-h-11" onClick={() => void query.refetch()}>Tải lại</Button></div>;
  if (!options) return <p role="status">Đang đọc cài đặt…</p>;
  const { enabled, rev, confirmEnabled, canManage } = options;
  const busy = saving || query.isFetching;
  return <fieldset className="border-t pt-2 text-sm">
    <legend className="sr-only">Cài đặt đối soát của công ty</legend>
    <div className={hideAI ? "grid gap-x-6 md:grid-cols-2" : "grid gap-x-6 md:grid-cols-3"}>
      <label className="flex min-h-11 items-center justify-between gap-2 font-medium">Dò tiền vào
        <Switch aria-label="Dò tiền vào" checked={enabled} disabled={busy || (!enabled && !canManage)}
          onCheckedChange={value => void change({ rev, enabled: value })} /></label>
      <label className="flex min-h-11 items-center justify-between gap-2 font-medium">Cho xác nhận ghép
        <Switch aria-label="Cho xác nhận ghép" checked={confirmEnabled} disabled={busy || !canManage || !enabled}
          onCheckedChange={value => void change({ rev, confirmEnabled: value })} /></label>
      {!hideAI && <label className="flex min-h-11 items-center justify-between gap-2">AI · làm ở bước sau
        <Switch aria-label="AI" checked={false} disabled /></label>}
    </div>
    {!canManage && <p>Chỉ chủ công ty có thể bật dò tiền và cho xác nhận ghép.</p>}
    {issue && <p role="alert" className="text-destructive">{issue}</p>}
  </fieldset>;
}
