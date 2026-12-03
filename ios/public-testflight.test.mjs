import assert from 'node:assert/strict';
import test from 'node:test';
import { publicTestFlight } from './public-testflight.mjs';

const group = '285c5292-e00a-478a-a1d4-fdbc602b2445';
const app = '6842264972';
const number = '3.30.71';

function apple() {
  const state = { present: true, audience: 'APP_STORE_ELIGIBLE', processing: 'VALID', external: 'READY_FOR_BETA_SUBMISSION',
    internalGroup: false, grouped: false, notify: false, notes: [], writes: [] };
  const request = async (path, { method = 'GET', data, query = {} } = {}) => {
    if (method !== 'GET') state.writes.push([method, path]);
    switch (path) {
      case 'betaGroups/' + group:
        return { data: { id: group, attributes: { name: 'iHomeCRM Public', isInternalGroup: state.internalGroup },
          relationships: { app: { data: { id: app } } } }, included: [{ id: app, type: 'apps', attributes: { bundleId: state.bundle ?? 'com.ihomecrm.mobile' } }] };
      case 'builds':
        assert.equal(query['filter[app]'], app);
        assert.equal(query['filter[preReleaseVersion.platform]'], 'IOS');
        assert.equal(query['filter[preReleaseVersion.version]'], '1.0');
        assert.equal(query['filter[version]'], number);
        if ('filter[betaGroups]' in query) assert.equal(query['filter[betaGroups]'], group);
        return { data: state.present && (!query['filter[betaGroups]'] || state.grouped) ? [{ type: 'builds', id: 'build',
          attributes: { version: number, processingState: state.processing, buildAudienceType: state.audience, expired: false } }] : [] };
      case 'builds/build/buildBetaDetail':
        return { data: { id: 'detail', attributes: { externalBuildState: state.external, autoNotifyEnabled: state.notify } } };
      case 'builds/build/betaBuildLocalizations':
        return { data: state.notes };
      case 'betaBuildLocalizations':
        assert.equal(data.attributes.locale, 'vi');
        assert.equal(data.relationships.build.data.id, 'build');
        state.notes.push({ id: 'notes', attributes: data.attributes });
        return {};
      case 'betaBuildLocalizations/notes':
        assert.equal(method, 'PATCH');
        Object.assign(state.notes[0].attributes, data.attributes);
        return {};
      case 'buildBetaDetails/detail':
        assert.deepEqual(data.attributes, { autoNotifyEnabled: true });
        state.notify = true;
        return {};
      case 'betaGroups/' + group + '/relationships/builds':
        assert.deepEqual(data, [{ type: 'builds', id: 'build' }]);
        state.grouped = true;
        return null;
      case 'betaAppReviewSubmissions':
        assert.deepEqual(data.relationships, { build: { data: { type: 'builds', id: 'build' } } });
        if (!state.conflict || state.raced) state.external = 'WAITING_FOR_BETA_REVIEW';
        if (state.conflict) throw Object.assign(Error('Apple conflict'), { status: 409 });
        return { data: { id: 'submission', attributes: { betaReviewState: 'WAITING_FOR_REVIEW' } } };
      default:
        throw Error('Unexpected Apple path: ' + path);
    }
  };
  return { state, run: (mode, options) => publicTestFlight(mode, number, '1.0', request, options) };
}

test('preflight chỉ đọc đúng nhóm và chỉ tải khi số build chưa có', async () => {
  const { state, run } = apple();
  assert.deepEqual(await run('check'), { uploadNeeded: false });
  state.present = false;
  assert.deepEqual(await run('check'), { uploadNeeded: true });
  state.internalGroup = true;
  await assert.rejects(run('check'), /Sai nhóm/);
  state.internalGroup = false;
  state.bundle = 'vn.ihome.crm';
  await assert.rejects(run('check'), /Sai ứng dụng/);
  assert.deepEqual(state.writes, []);
});

test('phân phối thử ngoài một lần, giữ các ghi chú cũ khi chạy lại', async () => {
  const { state, run } = apple();
  assert.deepEqual(await run('distribute'), { state: 'WAITING_FOR_REVIEW' });
  assert.equal(state.grouped, true);
  assert.equal(state.notify, true);
  assert.equal(state.notes[0].attributes.locale, 'vi');
  assert.equal(state.writes.length, 4);
  for (const external of ['WAITING_FOR_BETA_REVIEW', 'IN_BETA_REVIEW', 'READY_FOR_BETA_TESTING', 'IN_BETA_TESTING', 'BETA_APPROVED']) {
    state.external = external;
    state.notes[0].attributes.whatsNew = 'Ghi chú người quản lý đã nhập';
    assert.deepEqual(await run('distribute'), { state: external });
    assert.equal(state.notes[0].attributes.whatsNew, 'Ghi chú người quản lý đã nhập');
    assert.equal(state.writes.length, 4);
  }
});

test('dừng trước mọi thay đổi nếu build chỉ nội bộ, lỗi, hết giờ hoặc chưa đạt điều kiện duyệt', async () => {
  for (const [field, value] of [['audience', 'INTERNAL_ONLY'], ['processing', 'INVALID'], ['present', false], ['processing', 'PROCESSING'],
    ['external', 'PROCESSING'], ['external', 'MISSING_EXPORT_COMPLIANCE'], ['external', 'BETA_REJECTED']]) {
    const { state, run } = apple();
    state[field] = value;
    await assert.rejects(run('distribute', { timeoutMs: 0 }));
    assert.deepEqual(state.writes, []);
  }
});

test('chỉ coi xung đột gửi duyệt là thành công khi Apple xác nhận đang duyệt', async () => {
  const { state, run } = apple();
  state.notes = [{ id: 'notes', attributes: { locale: 'vi', whatsNew: '  ' } }];
  state.conflict = true;
  await assert.rejects(run('distribute'), /Apple conflict/);
  assert(state.notes[0].attributes.whatsNew.trim());
  state.raced = true;
  assert.deepEqual(await run('distribute'), { state: 'WAITING_FOR_BETA_REVIEW' });
  assert.equal(state.writes.filter(([, path]) => path.endsWith('relationships/builds')).length, 1);
});
