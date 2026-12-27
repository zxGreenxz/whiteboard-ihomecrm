import { randomBytes } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { queryTestFixture, testPublicApi } from './test-project-sql';

const demo = 'dddd0000-0000-4000-8000-000000000001';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const fixtures = new WeakMap<Page, { ids: string[]; cleanup: () => Promise<void> }>();

export async function cleanupUtilityMeters({ page }: { page: Page }) {
  const fixture = fixtures.get(page);
  fixtures.delete(page);
  await fixture?.cleanup();
}

export async function openFeeTable(page: Page, fee: 'Điện & Nước' | 'Tiền nhà') {
  const period = '2098-11';
  await page.addInitScript(month => {
    sessionStorage.setItem('flt:thu-tien:month', JSON.stringify(month));
    sessionStorage.setItem('flt:thu-tien:fee-cat', JSON.stringify('overview'));
    sessionStorage.removeItem('flt:thu-tien:fee-bld');
  }, period);
  await page.goto('/thu-tien');
  await page.locator('.tt-utility[title="Đóng tiền điện nước"]').click();
  await expect(page.locator('.ptt-panel .ud-ky')).toHaveValue(period);
  await page.locator('.ptt-panel .ptt-trigger').click();
  await page.locator('.ptt-panel .ptt-menu-item', { hasText: fee }).click();
}

// Placeholder rows have no persistent meter ID, so the app correctly disables
// payment and pasting there. Exercise only the two new meters of this test.
export function meterRows(page: Page, phone = false) {
  const ids = fixtures.get(page)?.ids;
  if (!ids || ids.length !== 2) throw new Error('Chưa tạo đủ hai công tơ TEST');
  const inputs = ids.map(id => 'input[name="utility_amount_' + id + '"]').join(', ');
  return page.locator(phone ? '.tt-phone-col .ubc-row' : '.ptt-panel .ud-table tbody tr')
    .filter({ has: page.locator(inputs) })
    .filter({ has: page.locator(phone ? '.ub-attach' : '.ud-attach') });
}

export async function openTestUtilityMeters(page: Page) {
  const { url, key } = testPublicApi();
  const owner = process.env.FLEET_USER_ID_CHUNHA;
  if (!owner || !uuid.test(owner) || process.env.FLEET_TARGET_ENV !== 'TEST' || fixtures.has(page)) {
    throw new Error('Cần đúng phiên chủ DEMO tạm trên TEST');
  }
  const token = await page.evaluate(({ ref, id }) => {
    const session = JSON.parse(localStorage.getItem('sb-' + ref + '-auth-token') || '{}');
    return session?.user?.id === id ? session.access_token : null;
  }, { ref: new URL(url).hostname.split('.')[0], id: owner });
  if (!token || typeof token !== 'string') throw new Error('Sai chủ phiên công tơ TEST');
  async function rpc(name: 'ie_form_buildings' | 'save_utility_account' | 'delete_utility_account', data: Record<string, unknown>) {
    const res = await page.request.post(url + '/rest/v1/rpc/' + name, {
      data, maxRedirects: 0, timeout: 20000,
      headers: {
        apikey: key, authorization: 'Bearer ' + token,
        'Content-Profile': 'public', 'Accept-Profile': 'public',
      },
    });
    if (!res.ok()) throw new Error('Công tơ TEST: ' + name + ' HTTP ' + res.status());
    return res.json();
  }
  const buildings = await rpc('ie_form_buildings', {});
  const building = Array.isArray(buildings) && buildings.find(b => b?.is_virtual === false && uuid.test(b.id))?.id;
  if (typeof building !== 'string' || !uuid.test(building)) throw new Error('Không có toà TEST đang xem được');
  const scope = `FROM public.buildings b JOIN public.organizations o ON o.id=b.organization_id
    WHERE b.id='${building}' AND b.deleted_at IS NULL AND NOT b.is_virtual
      AND o.id='${demo}' AND o.status='ACTIVE' AND o.is_demo`;
  const [verified] = await queryTestFixture<{ ok: boolean }>(`SELECT EXISTS (SELECT ${scope}
    AND EXISTS (SELECT FROM public.organization_memberships m WHERE m.organization_id=o.id
      AND m.user_id='${owner}' AND m.status='ACTIVE' AND m.member_type='OWNER' AND m.revoked_at IS NULL
      AND (m.valid_to IS NULL OR m.valid_to>now()))) AS ok`, true);
  if (!verified?.ok) throw new Error('Không xác minh được toà và chủ DEMO đang hiệu lực');

  const marker = 'E2E-' + randomBytes(10).toString('hex');
  const kinds = ['ELECTRIC', 'WATER'] as const;
  const ids: string[] = [];
  let requested = 0;
  let saving: Promise<unknown> | undefined;
  const own = () => queryTestFixture<{ id: string; kind: string; free: boolean }>(`
    SELECT m.id, m.utility_type AS kind,
      NOT EXISTS (SELECT FROM public.income_expenses v WHERE v.utility_account_id=m.id) AS free
    FROM public.building_utility_accounts m
    WHERE m.building_id='${building}' AND m.deleted_at IS NULL AND m.account_holder='${marker}'
      AND m.provider_code='${marker}-'||m.utility_type
      AND (m.organization_id IS NULL OR m.organization_id='${demo}')
      AND EXISTS (SELECT ${scope} AND m.user_id=b.user_id)`, true);

  fixtures.set(page, { ids, cleanup: async () => {
    await saving?.catch(() => undefined);
    const rows = await own();
    let failures = 0;
    for (let i = 0; i < requested; i++) {
      const found = rows.filter(r => r.kind === kinds[i]);
      if (found.length !== 1 || !found[0].free || !uuid.test(found[0].id) ||
        (ids[i] && ids[i] !== found[0].id)) { failures++; continue; }
      try {
        if (!(await rpc('delete_utility_account', { p_id: found[0].id }))?.ok) failures++;
      } catch { failures++; }
    }
    expect({ failures, left: (await own()).length }, 'Dọn hai công tơ TEST').toEqual({ failures: 0, left: 0 });
  } });
  for (const kind of kinds) {
    if (!fixtures.has(page)) throw new Error('Đã bắt đầu dọn công tơ TEST');
    requested++;
    saving = rpc('save_utility_account', { p_id: null, p_building_id: building, p_utility_type: kind,
      p_provider_code: marker + '-' + kind, p_account_holder: marker });
    const id = await saving;
    if (typeof id !== 'string' || !uuid.test(id) || ids.includes(id)) throw new Error('Sai mã công tơ TEST');
    ids.push(id);
  }
  await openFeeTable(page, 'Điện & Nước');
  await expect(meterRows(page)).toHaveCount(2, { timeout: 30_000 });
}
