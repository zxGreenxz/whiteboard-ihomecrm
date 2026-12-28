// Read-only mirrors of /my-day, for a private CRM connection. Each view
// explicitly projects its own scalar fields. New DB keys fail closed.
const rows = Object.freeze({
  overview: 'name attendance source at building days standard streak open pending inspecting checked required gps_ok gps_missing',
  team: 'userId name attendance inspecting visited due done payments gps_missing',
  plan: 'id day title assignee author frequency minute urgent state note at',
  jobs: 'id code title deadline completed status review result assignee assigneeId creatorId building room postponed source priority',
  route: 'building_id building_name priority_label visited_today reason days_since_touch days_since_full',
  journey: 'kind at building_name room_name type status title counted photo_count dwell_seconds geofence_status distance_m start_unverified location_unverified',
  gps: 'at recorded_at status reason is_mock nearest_building_name nearest_distance_m accuracy_m',
  book: 'id building room title deadline source end updated site result onsite stage',
  blocks: 'm span kind explanation detail',
  gaps: 'minute minutes choice note building accepted',
  scores: 'day mode jobs done postponed abandoned factor score_time gap private_minutes minutes evening_pending appeal reply forgiven locked',
  calendar: 'date kind tick_source buildings sessions jobs payments',
  reviews: 'day kind name building state feedback answer',
  suggestions: 'title reason state source_day job',
  calls: 'at type seconds',
  held: 'code title held_reason held_at deadline assignee_name building_name room_name return_day',
  postponements: 'job_code job_title building_name room_name actor_name postpone_no old_deadline new_deadline reason_text status ai_verdict review_state owner_decision created_at',
  report: 'userId name jobs onTime gps_missing flagged overdue',
});
const sections = [...Object.keys(rows), 'task_period'];
const keys = ['organizationId','domain','fetchedAt','userId','section','date','offset','total','items','nextOffset'];
const periodKeys = [...keys, 'period', 'digest'];
const today = instant => new Date(instant + 7 * 3_600_000).toISOString().slice(0, 10);
const date = v => typeof v === 'string' && /^[1-9]\d{3}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0,10) === v;
const assert = ok => { if (!ok) throw new TypeError('invalid_my_day'); };
export function myDayRead(record, id) {
  const properties = {
    section: { type: 'string', enum: sections },
    date: { type: 'string', format: 'date' },
    fromDate: { type: 'string', format: 'date', description: 'Chỉ task_period. Từ ngày này đến hết date, tối đa 7 ngày theo giờ Việt Nam.' },
    userId: { type: 'string', format: 'uuid' },
    offset: { type: 'integer', minimum: 0, maximum: 100000 },
    limit: { type: 'integer', minimum: 1, maximum: 40 },
  };
  return Object.freeze({
    family: 'my_day', permission: 'tasks.view',
    description: 'Hôm nay, riêng tư. Mặc định hôm nay và chính mình. Xem overview, plan và jobs (giao/nhận, redo/blocked chưa xong), route (kiểm nhà), journey (hoạt động), gps, book/blocks/gaps/scores (sổ/giờ/trống/điểm), calendar, reviews, calls. Bỏ userId khi xem team (lấy userId), held, postponements, report và suggestions. report là lũy kế tháng, overdue là số lượt tòa quá hạn ghé. Chủ xem đúng hạn theo kỳ bằng task_period, cần fromDate và date, bỏ userId. Đọc hết nextOffset, nếu digest đổi thì đọc lại. Thiếu dữ liệu ≠ nghỉ.',
    inputSchema: { type: 'object', additionalProperties: false, properties },
    resultKeys: keys,
    resultKeysFor: input => input?.section === 'task_period' ? periodKeys : keys,
    input(v) {
      assert(record(v) && Object.keys(v).every(k => Object.hasOwn(properties,k)));
      const { section = 'overview', date: day = null, userId = null, offset = 0, limit = 20 } = v;
      assert(sections.includes(section) && (day === null || date(day)) &&
        (userId === null || id(userId) && !['team','report','suggestions','held','postponements'].includes(section)) &&
        Number.isInteger(offset) && offset >= 0 && offset <= 100000 && Number.isInteger(limit) && limit > 0 && limit <= 40);
      if (section === 'task_period') {
        const { fromDate } = v;
        assert(!Object.hasOwn(v, 'userId') && date(fromDate) && date(day) && fromDate <= day &&
          day <= today(Date.now()) && Date.parse(day) - Date.parse(fromDate) < 7 * 86_400_000);
        return { section, fromDate, date: day, offset, limit };
      }
      assert(!Object.hasOwn(v, 'fromDate'));
      return { section, date: day, userId, offset, limit };
    },
    result(v, identity, input) {
      assert(v.section === input.section && id(v.userId) && v.userId === (input.userId ?? identity.row.userId) &&
        date(v.date) && (!input.date || v.date === input.date) && v.offset === input.offset && Number.isSafeInteger(v.total) &&
        v.total >= 0 && v.total <= 100000 && Array.isArray(v.items) &&
        v.items.length === Math.max(0, Math.min(v.total - v.offset, input.limit)) &&
        v.nextOffset === (v.offset + input.limit < v.total ? v.offset + input.limit : null));
      if (input.section === 'task_period') {
        const { period, digest } = v;
        assert(record(period) && Object.keys(period).length === 4 && period.from === input.fromDate &&
          period.to === input.date && period.measured_to === input.date && period.as_of === v.fetchedAt &&
          input.date <= today(Date.parse(v.fetchedAt)) && typeof digest === 'string' && /^[0-9a-f]{64}$/.test(digest));
        let previous = '';
        for (const row of v.items) {
          assert(record(row) && Object.keys(row).length === 4 && id(row.userId) && row.userId > previous &&
            (row.name === null || typeof row.name === 'string' && [...row.name].length <= 200) &&
            Number.isSafeInteger(row.jobs_total) && Number.isSafeInteger(row.jobs_done_ontime) &&
            row.jobs_done_ontime >= 0 && row.jobs_done_ontime <= row.jobs_total);
          previous = row.userId;
        }
        return { items: v.items.map(row => ({ ...row })), period: { ...period } };
      }
      const keys = rows[v.section].split(' ');
      for (const row of v.items) {
        assert(record(row) && Object.keys(row).length && Object.entries(row).every(([key, val]) => keys.includes(key) &&
          (val === null || typeof val === 'string' && val.length <= 32000 || typeof val === 'boolean' || Number.isFinite(val))));
        if (row.userId !== undefined) assert(id(row.userId));
      }
      return { items: v.items.map(item => ({ ...item })) };
    },
  });
}
