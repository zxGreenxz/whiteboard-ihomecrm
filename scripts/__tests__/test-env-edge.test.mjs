// scripts/test-env/edge.mjs: project TEST cầm VAPID_* hay TUYA_* thì dừng TRƯỚC khi deploy function nào (và vẫn
// kiểm lại sau khi nạp secret). Credential, Management API, fetch deploy, vault và log đều giả — không gọi mạng,
// không đọc vault.
import { describe, expect, it } from 'vitest';

import { CHUA_CO_O_PRODUCTION, chanSecretCam, DANH_SACH, main, tepFunction } from '../test-env/edge.mjs';

const REF = 'abcdefghijklmnopqrst';
const SECRETS_SACH = ['OPENROUTER_API_KEY', 'CRON_SECRET', 'DEMO_RESET_SECRET', 'SUPABASE_URL'];

function gia({ truoc = SECRETS_SACH, sau = truoc, functions = [], responseVerifyJwt,
  project = { id: REF, name: 'ihomecrm-test' } } = {}) {
  const thuTu = [];
  const deploy = [];
  let lanDocSecret = 0;
  const goiMgmt = async (pat, method, path) => {
    expect(pat).toBe('fake-test-pat');
    thuTu.push(`${method} ${path}`);
    if (method === 'GET' && path === `/v1/projects/${REF}`) return project;
    if (method === 'GET' && path === `/v1/projects/${REF}/secrets`) {
      return (lanDocSecret++ === 0 ? truoc : sau).map((name) => ({ name }));
    }
    if (method === 'GET' && path.endsWith('/functions')) return functions;
    if (method === 'POST' && path.endsWith('/secrets')) return {};
    throw new Error(`mgmt lạ: ${method} ${path}`);
  };
  const guiDeploy = async (url, init) => {
    thuTu.push(`DEPLOY ${new URL(url).searchParams.get('slug')}`);
    deploy.push({ url, init });
    return new Response(JSON.stringify({ version: 1, verify_jwt: responseVerifyJwt ?? JSON.parse(init.body.get('metadata')).verify_jwt }), { status: 201 });
  };
  const phuThuoc = {
    layCredential: () => ({ testPat: 'fake-test-pat', testRef: REF }),
    goiMgmt,
    guiDeploy,
    docKhoa: () => '',
    log: () => undefined,
  };
  return { phuThuoc, thuTu, deploy };
}

const argv = (...slugs) => ['node', 'scripts/test-env/edge.mjs', ...slugs];

describe('test-env edge: secret cấm trên TEST', () => {
  it('chanSecretCam bắt VAPID_* và TUYA_*, cho qua tên khác', () => {
    expect(() => chanSecretCam(['TUYA_ACCESS_ID'], 'x')).toThrow(/TUYA_/);
    expect(() => chanSecretCam(['TUYA_ACCESS_SECRET'], 'x')).toThrow(/mở cửa thật/);
    expect(() => chanSecretCam(['VAPID_PRIVATE_KEY'], 'x')).toThrow(/VAPID/);
    expect(() => chanSecretCam(['APNS_PRIVATE_KEY'], 'x')).toThrow(/APNs/);
    expect(() => chanSecretCam([...SECRETS_SACH, 'DOOR_ACCESS_MODE', 'DOOR_ACCESS_ORG_ID', 'MY_TUYA_NOTE'], 'x')).not.toThrow();
  });

  it('door-access nằm trong danh sách deploy TEST với verify_jwt khai sẵn', () => {
    expect(DANH_SACH).toContain('door-access');
    expect(CHUA_CO_O_PRODUCTION['door-access']).toEqual({ verify_jwt: true });
  });

  it('admin-reset-user-password lên TEST với cổng JWT bật', () => {
    expect(DANH_SACH).toContain('admin-reset-user-password');
    expect(CHUA_CO_O_PRODUCTION['admin-reset-user-password']).toEqual({ verify_jwt: true });
  });

  it('meter worker deploys the exact locked bundle with handler authentication and no copied worker/AI credential', async () => {
    expect(DANH_SACH).toContain('meter-capture-worker');
    expect(CHUA_CO_O_PRODUCTION['meter-capture-worker']).toEqual({ verify_jwt: false });
    const { phuThuoc, thuTu, deploy } = gia({truoc:['SUPABASE_URL']});
    phuThuoc.docKhoa=()=>{throw new Error('Meter-only deploy must not read generic AI/provider vault secrets');};
    await expect(main(argv('meter-capture-worker'), phuThuoc)).resolves.toBe(0);
    expect(deploy).toHaveLength(1);
    expect(deploy[0].url).toBe(`https://api.supabase.com/v1/projects/${REF}/functions/deploy?slug=meter-capture-worker`);
    // Gói deploy dùng chung (dungGoiDeploy, PR #275): tên file tính từ gốc repo để import ../_shared giải đúng;
    // deno.lock vẫn phải đi kèm — đó là ý "bundle khoá" của ca này.
    const goc = 'supabase/functions/meter-capture-worker';
    expect(JSON.parse(deploy[0].init.body.get('metadata'))).toEqual({ name:'meter-capture-worker', entrypoint_path:`${goc}/index.ts`, verify_jwt:false, import_map_path:`${goc}/deno.json` });
    const tenFile = deploy[0].init.body.getAll('file').map(f=>f.name).sort();
    expect(tenFile).toEqual(tepFunction('meter-capture-worker').map((f) => f.path));
    expect(tenFile).toEqual(expect.arrayContaining([`${goc}/deno.json`,`${goc}/deno.lock`,`${goc}/index.ts`]));
    expect(thuTu.some(call=>call.startsWith('POST '))).toBe(false);
  });

  it('Đọc bill giữ JWT và không yêu cầu secret của nhà cung cấp khác',async()=>{
    const slug='bank-reconcile-preview';
    const {phuThuoc,deploy}=gia({truoc:['SUPABASE_URL']});
    phuThuoc.docKhoa=()=>{throw new Error('Không cần khóa khác');};
    await expect(main(argv(slug),phuThuoc)).resolves.toBe(0);
    expect(JSON.parse(deploy[0].init.body.get('metadata')).verify_jwt).toBe(true);
    expect(deploy[0].init.body.getAll('file').map(f=>f.name)).toEqual(expect.arrayContaining([
      'supabase/functions/bank-reconcile-preview/image.ts','supabase/functions/bank-reconcile-preview/router.ts',
      'supabase/functions/bank-reconcile-worker/normalize.ts']));
    const drift=gia({functions:[{slug,verify_jwt:false}]});
    await expect(main(argv(slug),drift.phuThuoc)).rejects.toThrow(/verify_jwt=true/);
    expect(drift.deploy).toHaveLength(0);
  });

  it.each([
    ['bank-event-admin', true],
    ['cleaning-portal-upload', false],
  ])('%s chỉ triển khai đích danh, đúng cơ chế xác thực và không nạp thêm khóa', async (slug, verify_jwt) => {
    expect(DANH_SACH).not.toContain(slug);
    const functions = [{ slug, verify_jwt }];
    const { phuThuoc, deploy, thuTu } = gia({ truoc: ['SUPABASE_URL'], functions });
    phuThuoc.docKhoa = () => { throw new Error('Không cần khóa nhà cung cấp'); };
    await expect(main(argv(slug), phuThuoc)).resolves.toBe(0);
    expect(deploy).toHaveLength(1);
    const [{ url, init }] = deploy;
    expect(url).toBe(`https://api.supabase.com/v1/projects/${REF}/functions/deploy?slug=${slug}`);
    expect(JSON.parse(init.body.get('metadata'))).toMatchObject({
      name: slug, verify_jwt, entrypoint_path: `supabase/functions/${slug}/index.ts`,
    });
    const files = init.body.getAll('file').map(file => file.name);
    expect(files).toContain(`supabase/functions/${slug}/index.ts`);
    if (slug === 'bank-event-admin') expect(files).toEqual(expect.arrayContaining([
      'supabase/functions/bank-event-admin/deno.json',
      'supabase/functions/_shared/bank-events.ts',
      'supabase/functions/_shared/bank-events-parse.ts',
    ]));
    expect(files.some(file => file.includes('.test.'))).toBe(false);
    expect(thuTu).not.toContain(`POST /v1/projects/${REF}/secrets`);

    const forbidden = gia({ functions, truoc: ['VAPID_PRIVATE_KEY'] });
    await expect(main(argv(slug), forbidden.phuThuoc)).rejects.toThrow(/trước khi deploy/);
    expect(forbidden.deploy).toHaveLength(0);

    const missing = gia();
    await expect(main(argv(slug), missing.phuThuoc)).rejects.toThrow(/Production không có/);
    expect(missing.deploy).toHaveLength(0);
    const drift = gia({ functions: [{ slug, verify_jwt: !verify_jwt }] });
    await expect(main(argv(slug), drift.phuThuoc)).rejects.toThrow(`verify_jwt=${verify_jwt}`);
    expect(drift.deploy).toHaveLength(0);
    const mismatch = gia({ functions, responseVerifyJwt: !verify_jwt });
    await expect(main(argv(slug), mismatch.phuThuoc)).rejects.toThrow(/verify_jwt TEST/);
  });

  it.each([
    { id: REF, name: 'moi-truong-khac' },
    { id: 'zyxwvutsrqponmlkjihg', name: 'ihomecrm-test' },
  ])('dừng trước khi triển khai dịch vụ chỉ định nếu sai đích $name / $id', async project => {
    const { phuThuoc, thuTu, deploy } = gia({ project });
    await expect(main(argv('bank-event-admin'), phuThuoc)).rejects.toThrow(/Đích Edge không khớp/);
    expect(thuTu).toEqual([`GET /v1/projects/${REF}`]);
    expect(deploy).toHaveLength(0);
  });

  it('chặn trước cả đợt nếu chỉ dịch vụ thứ hai lệch cơ chế xác thực', async () => {
    const { phuThuoc, deploy } = gia({ functions: [
      { slug: 'bank-event-admin', verify_jwt: true },
      { slug: 'cleaning-portal-upload', verify_jwt: true },
    ] });
    await expect(main(argv('bank-event-admin', 'cleaning-portal-upload'), phuThuoc))
      .rejects.toThrow(/cleaning-portal-upload phải verify_jwt=false/);
    expect(deploy).toHaveLength(0);
  });

  it('Gói nhận tin kiểm vé trong hàm, không nạp khóa khác, chặn lệch JWT', async () => {
    const slug='bank-reconcile-worker';
    const {phuThuoc,deploy}=gia({truoc:['SUPABASE_URL']});
    phuThuoc.docKhoa=()=>{throw new Error('Không cần khóa khác');};
    await expect(main(argv(slug),phuThuoc)).resolves.toBe(0);
    expect(JSON.parse(deploy[0].init.body.get('metadata')).verify_jwt).toBe(false);
    const names=deploy[0].init.body.getAll('file').map(f=>f.name);
    expect(names).toEqual(expect.arrayContaining(['supabase/functions/_shared/bank-events.ts',
      'supabase/functions/_shared/bank-events-parse.ts','supabase/functions/bank-reconcile-worker/normalize.ts']));
    expect(names.some(name=>name.includes('.test.'))).toBe(false);
    const drift=gia({functions:[{slug,verify_jwt:true}]});
    await expect(main(argv(slug),drift.phuThuoc)).rejects.toThrow(/verify_jwt=false/);
    expect(drift.deploy).toHaveLength(0);
  });

  it('meter worker rejects gateway JWT enforcement drift before deploy and rejects wrong readback', async () => {
    const drift = gia({ functions:[{slug:'meter-capture-worker',verify_jwt:true}] });
    await expect(main(argv('meter-capture-worker'),drift.phuThuoc)).rejects.toThrow(/verify_jwt=false/);
    expect(drift.deploy).toHaveLength(0);
    const readback = gia({ responseVerifyJwt:true });
    await expect(main(argv('meter-capture-worker'),readback.phuThuoc)).rejects.toThrow(/verify_jwt TEST=true/);
  });

  it('a production reference supplied as TEST stops before any network request', async () => {
    const { phuThuoc, thuTu } = gia();
    phuThuoc.layCredential=()=>({testPat:'fake-test-pat',testRef:'tryymsxyyckgbrmmvozx'});
    await expect(main(argv('meter-capture-worker'),phuThuoc)).rejects.toThrow(/từ chối production/);
    expect(thuTu).toEqual([]);
  });

  for (const cam of ['TUYA_ACCESS_ID', 'TUYA_BASE_URL', 'VAPID_PRIVATE_KEY']) {
    it(`${cam} có sẵn trên TEST ⇒ dừng TRƯỚC khi deploy, không đọc production, không nạp secret`, async () => {
      const { phuThuoc, thuTu, deploy } = gia({ truoc: [...SECRETS_SACH, cam] });
      await expect(main(argv('door-access'), phuThuoc)).rejects.toThrow(/trước khi deploy/);
      expect(deploy).toHaveLength(0);
      expect(thuTu).toEqual([`GET /v1/projects/${REF}/secrets`]);
    });
  }

  it('TEST sạch ⇒ kiểm secret trước, rồi deploy, rồi kiểm lại sau', async () => {
    const { phuThuoc, thuTu, deploy } = gia();
    await expect(main(argv('door-access'), phuThuoc)).resolves.toBe(0);
    expect(thuTu).toEqual([
      `GET /v1/projects/${REF}/secrets`,
      'GET /v1/projects/tryymsxyyckgbrmmvozx/functions',
      'DEPLOY door-access',
      `GET /v1/projects/${REF}/secrets`,
      `GET /v1/projects/${REF}/secrets`,
    ]);
    const form = deploy[0].init.body;
    expect(JSON.parse(form.get('metadata'))).toEqual({
      name: 'door-access',
      entrypoint_path: 'supabase/functions/door-access/index.ts',
      import_map_path: 'supabase/functions/door-access/deno.json',
      verify_jwt: true,
    });
    const names = form.getAll('file').map((f) => f.name).sort();
    expect(names).toEqual(tepFunction('door-access').map((f) => f.path));
    expect(names).toContain('supabase/functions/door-access/index.ts');
    expect(names.some((n) => n.endsWith('.test.ts'))).toBe(false);
  });

  it('TUYA_* xuất hiện sau khi deploy ⇒ vẫn dừng đỏ ở lần kiểm sau', async () => {
    const { phuThuoc, deploy } = gia({ sau: [...SECRETS_SACH, 'TUYA_ACCESS_SECRET'] });
    await expect(main(argv('door-access'), phuThuoc)).rejects.toThrow(/sau khi deploy/);
    expect(deploy).toHaveLength(1);
  });

  it('slug ngoài danh sách ⇒ dừng trước mọi lời gọi', async () => {
    const { phuThuoc, thuTu } = gia();
    await expect(main(argv('network-center-worker'), phuThuoc)).rejects.toThrow(/không nằm trong danh sách/);
    expect(thuTu).toEqual([]);
  });
});
