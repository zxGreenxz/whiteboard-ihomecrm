import { randomUUID } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { expect, type Page, type Request } from '@playwright/test';
import { login, USERS } from '../specs/auth';
import { testPublicApi } from './test-project-sql';

type Kind = 'coc' | 'thuong' | 'receipt';
const UUID = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const cleanups = new WeakMap<Page, () => Promise<void>>();

// Playwright cấp thời gian riêng cho afterEach, kể cả khi phần thao tác đã hết giờ.
export async function cleanupProofs({ page }: { page: Page }) {
  const cleanup = cleanups.get(page);
  cleanups.delete(page);
  await cleanup?.();
}

// Phiếu điện nước đổi tên thành <uuid>_receipt.png. Giữ dấu riêng của mỗi ảnh
// trong cả tên multipart và một khối tEXt hợp lệ trước IEND để đối chiếu khi đọc.
function proofFile(kind: Kind, marker: string) {
  const png = Buffer.from(kind === 'thuong'
    ? 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGNg+M8ABAAFAgEA63y51QAAAABJRU5ErkJggg=='
    : 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
  const name = `e2e-${kind === 'receipt' ? 'utility' : 'deposit'}-${marker}-${kind}.png`;
  const chunk = Buffer.from('tEXtProof\0' + name);
  const length = Buffer.alloc(4), crc = Buffer.alloc(4);
  length.writeUInt32BE(chunk.length - 4);
  crc.writeUInt32BE(crc32(chunk));
  const buffer = Buffer.concat([png.subarray(0, -12), length, chunk, crc, png.subarray(-12)]);
  return { name, mimeType: 'image/png', buffer };
}

export async function loginForProofs(page: Page, mode: 'deposit' | 'utility') {
  const { url, key } = testPublicApi();
  const dynamicOwner = new RegExp('^(?:demo[.])?ci-fleet-' + UUID + '-chunha@example[.]invalid$').test(USERS.chunha);
  if (!dynamicOwner && USERS.chunha !== 'demo.chunha@username.ihomecrm.local') {
    throw new Error('Chứng từ chỉ được kiểm với tài khoản DEMO của TEST.');
  }
  const [session] = await Promise.all([
    page.waitForResponse(res => {
      const endpoint = new URL(res.url());
      return endpoint.origin === url && endpoint.pathname === '/auth/v1/token' &&
        endpoint.searchParams.get('grant_type') === 'password' && res.request().method() === 'POST' && res.ok();
    }),
    login(page, 'chunha'),
  ]);
  const auth = await session.json();
  const owner = auth.user?.id;
  if (typeof owner !== 'string' || !new RegExp('^' + UUID + '$').test(owner) ||
    !auth.access_token || auth.user.email !== USERS.chunha ||
    ((dynamicOwner || process.env.FLEET_ATTESTED_TEST_SHA || process.env.FLEET_USER_ID_CHUNHA) &&
      owner !== process.env.FLEET_USER_ID_CHUNHA)) {
    throw new Error('Không xác minh được chủ phiên TEST của bài kiểm chứng từ.');
  }

  const marker = randomUUID();
  const bucket = mode === 'deposit' ? 'income-expense-attachments' : 'payment-receipts';
  const base = url + '/storage/v1/object';
  const bucketUrl = base + '/' + bucket;
  const headers = { apikey: key, authorization: 'Bearer ' + auth.access_token };
  const kinds: Kind[] = mode === 'deposit' ? ['coc', 'thuong'] : ['receipt'];
  const proofs = kinds.map(kind => ({
    kind, file: proofFile(kind, marker),
    owned: new RegExp('^' + owner + '/' + (kind === 'receipt' ? UUID + '_receipt'
      : '[0-9]{13}-[a-z0-9]{6}-e2e-deposit-' + marker + '-' + kind) + '[.]png$'),
    path: '', requests: [] as Request[],
  }));
  const pending = new Set<Request>();
  let closing = false, blocked = false;
  page.on('requestfinished', request => pending.delete(request));
  page.on('requestfailed', request => pending.delete(request));
  // Ô đã trả tiền có đường dán nhanh ghi thẳng vào phiếu. Ca dán vào bản nháp
  // không được chạm đường ghi này, kể cả khi chọn sai dòng do bảng vừa đổi.
  if (mode === 'utility') await page.route('**/rest/v1/rpc/thu_chi_sua_v1*', route => {
    blocked = true;
    return route.abort('blockedbyclient');
  });
  await page.route('**/storage/v1/object/{income-expense-attachments,payment-receipts}/**', async route => {
    const request = route.request();
    if (request.method() !== 'POST') return route.continue();
    const path = request.url().slice(bucketUrl.length + 1);
    const sent = await request.allHeaders();
    const body = request.postDataBuffer();
    const proof = proofs.find(p => p.owned.test(path) &&
      body?.includes('filename="' + p.file.name + '"') && body.includes(p.file.buffer));
    if (closing || !proof || (proof.path && proof.path !== path) || request.url() !== bucketUrl + '/' + path ||
      sent.apikey !== key || sent.authorization !== headers.authorization || sent['x-upsert'] !== 'false') {
      blocked = true;
      return route.abort('blockedbyclient');
    }
    proof.path = path;
    proof.requests.push(request);
    pending.add(request);
    return route.continue();
  });

  cleanups.set(page, async () => {
    closing = true;
    // Từng ảnh độc lập. Một lần gửi lỗi không làm mất biên nhận của lần thử lại cùng khoá.
    const results = await Promise.allSettled(proofs.filter(p => p.path).map(async ({ path, requests, owned, file }) => {
      await expect.poll(() => requests.some(r => pending.has(r)), { timeout: 20_000 }).toBe(false);
      const receipts = await Promise.all(requests.map(async request => {
        const response = await request.response().catch(() => null);
        return response?.ok() && (await response.json().catch(() => null))?.Key === bucket + '/' + path;
      }));
      if (!owned.test(path) || !receipts.some(Boolean)) throw new Error('Thiếu biên nhận đúng khoá TEST.');
      const options = { headers, maxRedirects: 0, timeout: 15_000 };
      const read = await page.request.get(bucketUrl + '/' + path, options);
      if (!read.ok() || !(await read.body()).equals(file.buffer)) throw new Error('Sai nội dung ảnh TEST.');
      const deleted = await page.request.delete(bucketUrl, { ...options, data: { prefixes: [path] } });
      const removed = deleted.ok() && await deleted.json();
      if (!Array.isArray(removed) || removed.length !== 1 || removed[0]?.name !== path) {
        throw new Error('Kho chưa xác nhận xóa đúng ảnh.');
      }
    }));
    if (results.some(result => result.status === 'rejected')) throw new Error('Chưa xác minh dọn đủ ảnh TEST của lượt ' + marker);
    if (blocked) throw new Error('Đã chặn lần ghi ngoài phạm vi ảnh TEST của ca này.');
  });

  return {
    file(kind: Kind) { return proofs.find(p => p.kind === kind)!.file; },
    count() { return proofs.filter(p => p.path).length; },
    urls(kind: Kind) {
      const path = proofs.find(p => p.kind === kind)?.path;
      if (!path) throw new Error('Chưa nhận đúng đường dẫn ảnh ' + kind);
      return { signed: base + '/sign/' + bucket + '/' + path, stored: base + '/public/' + bucket + '/' + path };
    },
  };
}
