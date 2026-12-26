import { beforeAll, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const directory = join(process.cwd(),'supabase','migrations');
const definitions = new Map<string,string>();
beforeAll(() => {
  for (const file of readdirSync(directory).filter(f => f.endsWith('.sql')).sort().reverse()) {
    const source = readFileSync(join(directory,file),'utf8').replace(/--[^\n]*/g,'');
    for (const match of source.matchAll(/create\s+(?:or\s+replace\s+)?function\s+(?:public|app_private)\.(invoice_loss_(?:report|action|guard)_v1)\s*\([^;]*?\bas\s+(\$\w*\$)([\s\S]*?)\2/gi)) {
      if (!definitions.has(match[1])) definitions.set(match[1],match[0]);
    }
    if (definitions.size === 3) break;
  }
  expect(definitions.size).toBe(3);
},60_000);
it('chặn khác công ty và toà cho cả đọc lẫn ghi', () => {
  for (const key of ['report','action']) {
    const sql = definitions.get('invoice_loss_'+key+'_v1');
    expect(sql).toContain('p_organization_id = ANY(public.my_org_ids())');
    expect(sql).toContain('public.can_access_building(');
    expect(sql).toContain("app_private.can_v3('invoices.view'");
    expect(sql).toMatch(/SECURITY DEFINER SET search_path = pg_catalog/i);
  }
});
it('chỉ chủ duyệt cho người khác, sau khi khóa và so lại đúng khoản nợ', () => {
  const sql = definitions.get('invoice_loss_action_v1')!;
  expect(sql).toContain('req.requested_by=actor OR NOT coalesce(app_private.is_org_owner_v1(p_organization_id,actor),false)');
  expect(sql).toMatch(/FROM public.invoices i[^;]*FOR UPDATE;[\s\S]*req.status<>'PENDING'[\s\S]*due IS DISTINCT FROM p_amount[\s\S]*IF decision='APPROVED' THEN\s+UPDATE public.invoices SET status='CANCELLED' WHERE id=inv.id;/);
  expect(sql).toContain('due := inv.total_amount - inv.paid_amount');
  expect(sql).toContain('inv.previous_debt_sources');
  expect(sql).not.toMatch(/(?:insert into|delete from|update)\s+public\.(?:payments|income_expenses|contracts|meter_readings|invoice_items)\b/i);
});
it('đánh dấu đề nghị cũ và chặn phục hồi khoản đã duyệt', () => {
  const sql = definitions.get('invoice_loss_guard_v1');
  expect(sql).toContain("IF state='APPROVED' THEN");
  expect(sql).toContain("NEW.status <> 'CANCELLED'");
  expect(sql).toContain("SET status='STALE'");
  expect(sql).toContain('NEW.paid_amount,NEW.total_amount');
});
it('chặn lập lại cùng kỳ, tạo hoặc phục hồi hóa đơn gánh khoản đã đóng', () => {
  const sql = definitions.get('invoice_loss_guard_v1')!;
  expect(sql).toContain("NEW.kind='MONTHLY'");
  expect(sql).toContain("r.billing_month=NEW.billing_month AND r.status='APPROVED' AND i.kind='MONTHLY'");
  expect(sql).toContain("TG_OP='INSERT' OR OLD.status='CANCELLED' OR OLD.deleted_at IS NOT NULL");
  expect(sql).toContain("NEW.previous_debt_sources IS DISTINCT FROM OLD.previous_debt_sources");
  expect(sql).toMatch(/ORDER BY i.id FOR UPDATE[\s\S]*r.invoice_id=source_id AND r.status='APPROVED'[\s\S]*RAISE EXCEPTION/);
});
