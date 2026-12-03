import assert from 'node:assert/strict';
import { createPrivateKey, sign } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const APP = '6842264972';
const BUNDLE = 'com.ihomecrm.mobile';
const GROUP = '285c5292-e00a-478a-a1d4-fdbc602b2445';
const WHAT_TO_TEST = 'Vui lòng thử đăng nhập iHomeCRM, mở các mục thường dùng và gửi phản hồi qua TestFlight.';
const REVIEW_STARTED = new Set(['WAITING_FOR_BETA_REVIEW', 'IN_BETA_REVIEW', 'BETA_APPROVED', 'READY_FOR_BETA_TESTING', 'IN_BETA_TESTING']);

function appleClient(env) {
  assert(env.ASC_KEY_ID && env.ASC_ISSUER_ID && env.ASC_PRIVATE_KEY_BASE64, 'Thiếu cấu hình App Store Connect.');
  const key = createPrivateKey(Buffer.from(env.ASC_PRIVATE_KEY_BASE64, 'base64'));
  const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');
  return async (path, { method = 'GET', query = {}, data } = {}) => {
    const iat = Math.floor(Date.now() / 1000);
    const unsigned = encode({ alg: 'ES256', kid: env.ASC_KEY_ID, typ: 'JWT' }) + '.' +
      encode({ iss: env.ASC_ISSUER_ID, iat, exp: iat + 600, aud: 'appstoreconnect-v1' });
    const signature = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
    const url = new URL('https://api.appstoreconnect.apple.com/v1/' + path);
    url.search = new URLSearchParams(query);
    const response = await fetch(url, {
      method, redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { Authorization: 'Bearer ' + unsigned + '.' + signature.toString('base64url'), 'Content-Type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify({ data }),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      const codes = (payload.errors ?? []).map(e => e.code).filter(code => /^[A-Z._0-9]+$/.test(code)).join(', ');
      throw Object.assign(new Error(`Apple ${method} ${path}: HTTP ${response.status} ${codes}`), { status: response.status });
    }
    return response.status === 204 ? null : response.json();
  };
}

async function verifyGroup(request) {
  const group = await request('betaGroups/' + GROUP, { query: {
    include: 'app', 'fields[betaGroups]': 'name,isInternalGroup,app', 'fields[apps]': 'bundleId',
  } });
  assert(group.data.id === GROUP && group.data.attributes.name === 'iHomeCRM Public' &&
    group.data.attributes.isInternalGroup === false, 'Sai nhóm tester Public.');
  const app = group.included?.find(row => row.type === 'apps' && row.id === APP);
  assert(group.data.relationships.app.data.id === APP && app?.attributes.bundleId === BUNDLE, 'Sai ứng dụng iHomeCRM Public.');
}

async function findBuild(request, number, version, extra = {}) {
  const { data } = await request('builds', { query: {
    'filter[app]': APP, 'filter[preReleaseVersion.version]': version, 'filter[preReleaseVersion.platform]': 'IOS',
    'filter[version]': number, 'fields[builds]': 'version,processingState,expired,buildAudienceType', limit: '2', ...extra,
  } });
  assert(Array.isArray(data) && data.length <= 1, 'Apple trả nhiều build cho cùng phiên bản và số build.');
  const build = data[0];
  if (build) {
    assert(build.type === 'builds' && build.attributes.version === number, 'Sai số build.');
    assert(!build.attributes.expired, 'Build đã hết hạn.');
    assert(['PROCESSING', 'VALID'].includes(build.attributes.processingState), 'Apple báo build lỗi hoặc không hợp lệ.');
    assert(build.attributes.buildAudienceType !== 'INTERNAL_ONLY', 'Build chỉ có thể thử nội bộ.');
  }
  return build;
}

async function ensureTestNotes(request, build) {
  const path = 'builds/' + build.id + '/betaBuildLocalizations';
  const { data, links } = await request(path, { query: { limit: '200' } });
  assert(!links?.next, 'Danh sách ngôn ngữ chưa đầy đủ.');
  const vi = data.find(row => row.attributes.locale === 'vi');
  if (vi?.attributes.whatsNew?.trim()) return;
  if (vi) {
    await request('betaBuildLocalizations/' + vi.id, { method: 'PATCH', data: {
      type: 'betaBuildLocalizations', id: vi.id, attributes: { whatsNew: WHAT_TO_TEST },
    } });
  } else {
    await request('betaBuildLocalizations', { method: 'POST', data: {
      type: 'betaBuildLocalizations', attributes: { locale: 'vi', whatsNew: WHAT_TO_TEST },
      relationships: { build: { data: { type: 'builds', id: build.id } } },
    } });
  }
}

export async function publicTestFlight(mode, number, version, request, { timeoutMs = 30 * 60_000, pollMs = 20_000 } = {}) {
  assert(['check', 'distribute'].includes(mode), 'Dùng check hoặc distribute.');
  assert(/^\d+(\.\d+){0,2}$/.test(number) && /^\d+(\.\d+){0,2}$/.test(version), 'Cần phiên bản và số build iOS.');
  await verifyGroup(request);
  const deadline = Date.now() + timeoutMs;
  const waitForApple = async () => {
    if (Date.now() >= deadline) throw Error('Apple chưa xử lý xong build. Có thể chạy lại cùng lượt để tiếp tục.');
    await delay(pollMs);
  };
  let build = await findBuild(request, number, version);
  if (mode === 'check') return { uploadNeeded: !build };
  while (!build || build.attributes.processingState === 'PROCESSING') {
    await waitForApple();
    build = await findBuild(request, number, version);
  }
  assert(build.attributes.buildAudienceType === 'APP_STORE_ELIGIBLE', 'Build không đủ điều kiện cho nhóm ngoài.');
  const detailPath = 'builds/' + build.id + '/buildBetaDetail';
  let detail = (await request(detailPath)).data;
  while (detail.attributes.externalBuildState === 'PROCESSING') {
    await waitForApple();
    detail = (await request(detailPath)).data;
  }
  const state = detail.attributes.externalBuildState;
  assert(REVIEW_STARTED.has(state) || state === 'READY_FOR_BETA_SUBMISSION', 'Apple cần xử lý trạng thái ' + state);

  await ensureTestNotes(request, build);
  if (!detail.attributes.autoNotifyEnabled) {
    await request('buildBetaDetails/' + detail.id, { method: 'PATCH', data: {
      type: 'buildBetaDetails', id: detail.id, attributes: { autoNotifyEnabled: true },
    } });
  }
  const grouped = () => findBuild(request, number, version, { 'filter[betaGroups]': GROUP });
  if (!(await grouped())) {
    await request('betaGroups/' + GROUP + '/relationships/builds', { method: 'POST', data: [{ type: 'builds', id: build.id }] });
  }
  const after = (await request(detailPath)).data.attributes.externalBuildState;
  if (REVIEW_STARTED.has(after)) return { state: after };
  assert(after === 'READY_FOR_BETA_SUBMISSION', 'Apple cần xử lý trạng thái ' + after);
  try {
    const submission = await request('betaAppReviewSubmissions', { method: 'POST', data: {
      type: 'betaAppReviewSubmissions', relationships: { build: { data: { type: 'builds', id: build.id } } },
    } });
    assert(submission?.data?.id, 'Apple chưa xác nhận yêu cầu duyệt beta.');
    return { state: submission.data.attributes?.betaReviewState || 'SUBMITTED' };
  } catch (error) {
    // Adding a group can start review before the submission request reaches Apple.
    if (error.status !== 409) throw error;
    const concurrent = (await request(detailPath)).data.attributes.externalBuildState;
    if (!REVIEW_STARTED.has(concurrent)) throw error;
    return { state: concurrent };
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await publicTestFlight(process.argv[2], process.env.PUBLIC_BUILD_NUMBER,
      process.env.PUBLIC_MARKETING_VERSION || '1.0', appleClient(process.env));
    if ('uploadNeeded' in result && process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `upload_needed=${result.uploadNeeded}\n`);
    }
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
