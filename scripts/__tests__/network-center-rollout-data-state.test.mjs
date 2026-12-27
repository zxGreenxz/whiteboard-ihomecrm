// Data-state descriptors versus catalog descriptors.
//
// WHY THIS SUITE EXISTS
//
// On 2026-08-03 `node scripts/apply-network-center-rollout.mjs` refused stage 23
// with "Network Center catalog is divergent; automatic rollout is blocked" and
// no resume instruction, and `--preflight` blamed three function bodies. Neither
// was the cause. Production was measured, read-only, and held 438 of the
// manifest's 445 descriptors. Six of the seven absent ones are exactly what
// stage 23 introduces. The seventh is
// `rows_rollout_off:public.network_site_settings`, which is not a schema fact at
// all: it asserts that no site row has been switched out of `OFF`.
//
// The DEMO organisation had been deliberately promoted to `EXECUTE` by
// `public.network_center_admin_set_rollout_v1` - the RPC this very release
// ships in order to make that possible. So the descriptor was correctly false,
// and because it first appears in stage 6's cumulative set, the catalog prefix
// walk stopped at 5. Every descriptor from stages 6..22 that production legally
// holds - 185 of them - then read as "present but not expected at this prefix",
// which is the definition of `divergent`.
//
// The generator already knows this class of descriptor is dangerous: it drops
// any descriptor that is not MONOTONE across the replay, with a stated reason
// (`realtime:public:network_worker_heartbeats`). `rows_rollout_off` passes that
// filter only because a disposable replay never promotes a site. It is
// monotone in the harness and guaranteed non-monotone in production.
//
// The fix is NOT to stop asserting it. It is the only thing standing between a
// migration and `UPDATE network_site_settings SET rollout_state = 'EXECUTE'`.
// It is moved to where it can mean what it says: the rollout still refuses,
// inside the stage transaction, any site that is switched on which was not
// already on when the rollout started. On a greenfield database that inherited
// nothing, that is byte-identical to the absolute all-OFF assertion it replaces.
import assert from "node:assert/strict";
import test from "node:test";

import {
  buildAuditSql,
  classifyCatalog,
} from "../audit-network-center-rollout.mjs";
import {
  applyRollout,
  buildCatalogReadSql,
  buildMigrationTransaction,
  catalogDescriptorSql,
  isDataStateDescriptor,
  readDataStateBaseline,
  resolveResumeIndex,
} from "../apply-network-center-rollout.mjs";
import {
  expectedFunctionNames,
  loadMigrationSources,
  resolveStageFunctionExpectations,
} from "../network-center-function-bodies.mjs";
import { REPO_ROOT, loadManifest } from "../network-center-rollout-common.mjs";

const ROLLOUT_OFF = "rows_rollout_off:public.network_site_settings";
const STAGE_23 = "supabase/migrations/20260729148000_network_center_action_path_reachability.sql";
// Stage 25 (14/08/2026): forward-fix làm stage 24 DML thuần quan sát được. Chưa
// từng chạy trên production — hàm nó khai vắng mặt y như bộ object của stage 23.
const STAGE_25 =
  "supabase/migrations/20260814004500_network_center_cap_lai_slot_mikrotik_tai_lap_duoc.sql";
// Stage 27 (26/08/2026): forward-fix làm stage 26 DML thuần (cap slot 950NK,
// ledger-applied qua lane forward ngày 23/08) quan sát được — cùng khuôn với
// cặp stage 24→25. Chưa từng chạy trên production: hàm nó khai vắng mặt.
const STAGE_27 =
  "supabase/migrations/20260826010000_network_center_cap_slot_950nk_tai_lap_duoc.sql";
// Stage 28 (29/08/2026): H196A downstream. Đã chạy trên production ngày
// 28/08/2026 qua lane forward, nhưng phép đo mà fixture này mô tả neo ở
// 03/08/2026 — lúc đó nó chưa tồn tại, nên ba hàm nó khai vắng thân y như
// stage 23/25/27.
const STAGE_28 =
  "supabase/migrations/20260829010000_network_center_h196a_downstream.sql";
const STAGE_29 =
  "supabase/migrations/20261022145352_network_center_camera_monitoring_v1.sql";
const STAGE_30 =
  "supabase/migrations/20261110070438_network_center_camera_share_v1.sql";
// Stage 31 (10/11/2026): vendor thứ ba HIKVISION. Không tạo object nào — nới CHECK
// vendor và thay thân public.network_center_worker_camera_connections_v1 (thêm khoá
// vendor), nên nó không có MEASURED_ABSENT_STAGE_31. Hàm đó vốn đã nằm trong
// MEASURED_ABSENT_BODIES từ stage 29 (phép đo 03/08/2026 có trước cả hai); thân vắng
// mặt giờ thuộc về stage định nghĩa nó sau cùng, tức stage 31.
const STAGE_31 =
  "supabase/migrations/20261110160847_network_center_camera_vendor_hikvision_v1.sql";
// Stage 32 (24/11/2026): cảnh báo camera v2 (lọc nhiễu, chọn loại sự cố, nhóm
// Zalo). Sinh sau phép đo 03/08/2026 nên toàn bộ descriptor và thân hàm của nó
// vắng mặt, cùng khuôn stage 29/30.
const STAGE_32 =
  "supabase/migrations/20261124171943_network_center_camera_alerts_v2.sql";
// Lúc đo ngày 03/08 đã có hai hàm đọc riêng với thân cũ. Chỉ hàm
// đọc chi tiết nhiều tòa là mới trong bước 33.
const STAGE_33 =
  "supabase/migrations/20261226114002_network_center_fleet_details.sql";
const STAGE_34 =
  "supabase/migrations/20261227045024_network_center_bao_mat_ket_noi.sql";

// Measured against production on 2026-08-03, read-only, via the Management API.
// These are the ONLY manifest descriptors that were absent.
// Cập nhật 14/08/2026 khi manifest lên 25 stage: stage 24 (DML thuần,
// ledger-applied qua lane forward) không thêm descriptor nào; stage 25 thêm đúng
// MỘT — hàm dưới đây — và chưa apply nên nó vào danh sách vắng mặt.
const MEASURED_ABSENT = [
  ROLLOUT_OFF,
  "function_service_only:public.network_center_admin_enroll_access_port_v1(uuid,text,text,uuid)",
  "function_service_only:public.network_center_admin_list_access_ports_v1(uuid)",
  "function:app_private.network_center_derive_device_lifecycle_v1()",
  "function:app_private.network_center_reconcile_device_lifecycle_v1(timestamp with time zone)",
  "function:public.network_center_admin_enroll_access_port_v1(uuid,text,text,uuid)",
  "function:public.network_center_admin_list_access_ports_v1(uuid)",
  "function:app_private.network_center_cap_lai_slot_mikrotik_v1()",
  "function:app_private.network_center_cap_slot_950nk_v1()",
];

// Measured the same way: the functions stage 23 owns whose live body is not the
// reviewed one. Four exist with the body an earlier stage installed; four do not
// exist at all, because stage 23 has never run.
// Stage 28 (29/08/2026): H196A downstream. Cùng khuôn với stage 25 và 27 —
// phép đo neo ở 03/08/2026, khi migration này chưa tồn tại, nên toàn bộ mười
// descriptor nó khai đều vắng mặt. Ghi ra từng cái thay vì một dòng "trừ stage
// 28": danh sách tường minh là thứ sẽ đỏ nếu ai đó đổi bề mặt của nó.
const MEASURED_ABSENT_STAGE_28 = [
  "function:app_private.network_center_guard_h196a_parent_v1()",
  "function:app_private.network_center_h196a_inventory_v1(public.network_devices,jsonb)",
  "function:public.network_center_list_h196a_v1(uuid,integer,uuid,integer)",
  "index:app_private:network_h196a_profiles_building_idx",
  "index:app_private:network_h196a_profiles_gateway_key_uniq",
  "index:app_private:network_h196a_profiles_pkey",
  "index:app_private:network_h196a_quarantine_pkey",
  "index:public:network_devices_h196a_cursor_idx",
  "table:app_private.network_h196a_profiles",
  "table:app_private.network_h196a_quarantine",
];

// Camera monitoring was introduced after the 03/08/2026 measurement. Pin its
// descriptors explicitly so a changed camera surface cannot silently alter the
// historical fixture or weaken the rollout's unexpected-object detection.
const MEASURED_ABSENT_STAGE_29 = [
  "function_service_only:public.network_center_admin_enroll_camera_v1(uuid,uuid,uuid,uuid,text,text,text,integer,text,text,boolean)",
  "function_service_only:public.network_center_worker_camera_connections_v1(text,integer)",
  "function_service_only:public.network_center_worker_camera_ingest_v1(text,jsonb)",
  "function:public.camera_building_events_v1(uuid,integer,timestamp with time zone,uuid)",
  "function:public.camera_building_snapshot_v1(uuid)",
  "function:public.network_center_admin_enroll_camera_v1(uuid,uuid,uuid,uuid,text,text,text,integer,text,text,boolean)",
  "function:public.network_center_worker_camera_connections_v1(text,integer)",
  "function:public.network_center_worker_camera_ingest_v1(text,jsonb)",
  "index:app_private:camera_recorder_connections_pkey",
  "index:public:camera_events_building_time_idx",
  "index:public:camera_events_pkey",
  "index:public:camera_events_recorder_id_event_key_key",
  "index:public:camera_recorder_current_pkey",
  "index:public:camera_recorders_organization_id_building_id_id_key",
  "index:public:camera_recorders_pkey",
  "policy:public.camera_events:camera_events_hide_sandbox_admin:restrictive:select:authenticated:4532c1be9dcf8124e34ec4b4c317768c9e27b06b40634c66c520e31aa4878051",
  "policy:public.camera_events:camera_events_view:permissive:select:authenticated:556883c57b40d37835a6cdb6e4646092a416dbe7bee421ee87a37aa1e035cf22",
  "policy:public.camera_recorder_current:camera_recorder_current_hide_sandbox_admin:restrictive:select:authenticated:4532c1be9dcf8124e34ec4b4c317768c9e27b06b40634c66c520e31aa4878051",
  "policy:public.camera_recorder_current:camera_recorder_current_view:permissive:select:authenticated:bda6e5bea776fd40df17234cffa09bb1a3e0d7b64f08b0aa4c5397567bb6b4a9",
  "policy:public.camera_recorders:camera_recorders_hide_sandbox_admin:restrictive:select:authenticated:4532c1be9dcf8124e34ec4b4c317768c9e27b06b40634c66c520e31aa4878051",
  "policy:public.camera_recorders:camera_recorders_view:permissive:select:authenticated:31ad6d8666b62f57e92ce7aef526aa4c9b7812aa6bf416f1232b8fb11972bf18",
  "rls:public.camera_events",
  "rls:public.camera_recorder_current",
  "rls:public.camera_recorders",
  "table:app_private.camera_recorder_connections",
  "table:public.camera_events",
  "table:public.camera_recorder_current",
  "table:public.camera_recorders",
];

// Camera share (10/11/2026) cũng ra đời sau phép đo 03/08/2026: toàn bộ hai mươi
// descriptor của nó vắng mặt. Ghi tường minh như stage 28/29 để bề mặt chia sẻ
// camera đổi thì fixture này đỏ.
const MEASURED_ABSENT_STAGE_30 = [
  "function:app_private.camera_share_actor_can_v1(uuid,uuid)",
  "function:app_private.camera_share_cleanup_v1()",
  "function:app_private.camera_share_of_session_v1(text)",
  "function:app_private.camera_share_payload_v1(uuid)",
  "function:public.camera_share_authorize_v1(text)",
  "function:public.camera_share_create_v1(uuid,integer,timestamp with time zone,timestamp with time zone,integer,text)",
  "function:public.camera_share_login_v1(text,text)",
  "function:public.camera_share_logout_v1(text)",
  "function:public.camera_share_revoke_v1(uuid)",
  "function:public.camera_shares_v1(uuid)",
  "index:app_private:camera_share_login_failures_ma",
  "index:app_private:camera_share_login_failures_pkey",
  "index:app_private:camera_share_sessions_luot",
  "index:app_private:camera_share_sessions_pkey",
  "index:app_private:camera_shares_code_key",
  "index:app_private:camera_shares_pkey",
  "index:app_private:camera_shares_toa",
  "table:app_private.camera_share_login_failures",
  "table:app_private.camera_share_sessions",
  "table:app_private.camera_shares",
];

// Cảnh báo camera v2 (stage 32): ghi tường minh từng descriptor như stage 28–30,
// để bề mặt của nó đổi thì fixture này đỏ.
const MEASURED_ABSENT_STAGE_32 = [
  "function:app_private.camera_alert_actor_can_edit_v1(uuid)",
  "function:app_private.camera_alert_actor_can_view_v1(uuid)",
  "function:app_private.camera_alert_channel_label_v1(jsonb)",
  "function:app_private.camera_alert_clock_v1(timestamp with time zone,text,timestamp with time zone)",
  "function:app_private.camera_alert_compose_v1(text,jsonb,text)",
  "function:app_private.camera_alert_default_types_v1()",
  "function:app_private.camera_alert_duration_v1(numeric)",
  "function:app_private.camera_alert_evaluate_org_v1(app_private.camera_alert_settings,timestamp with time zone)",
  "function:app_private.camera_alert_evaluate_v1(timestamp with time zone)",
  "function:app_private.camera_alert_event_v1(text,app_private.camera_alert_conditions,uuid,jsonb,timestamp with time zone)",
  "function:app_private.camera_alert_line_v1(text,text,text,jsonb,text,timestamp with time zone,text)",
  "function:app_private.camera_alert_lines_v1(jsonb,text,timestamp with time zone,text,integer)",
  "function:app_private.camera_alert_morning_digest_v1(app_private.camera_alert_settings,boolean,timestamp with time zone,integer)",
  "function:app_private.camera_alert_night_digest_v1(app_private.camera_alert_settings,boolean,timestamp with time zone,integer)",
  "function:app_private.camera_alert_open_v1(app_private.camera_alert_conditions,text,boolean,uuid,jsonb,integer,text,timestamp with time zone)",
  "function:app_private.camera_alert_pending_items_v1(uuid,boolean,timestamp with time zone)",
  "function:app_private.camera_alert_recorder_label_v1(jsonb)",
  "function:app_private.camera_alert_release_pending_v1(uuid,boolean,timestamp with time zone,uuid)",
  "function:app_private.camera_alert_retire_v1(app_private.camera_alert_conditions,text,timestamp with time zone)",
  "function:app_private.camera_alert_route_v1(jsonb,text)",
  "function:app_private.camera_alert_router_cause_v1(uuid,uuid,uuid,timestamp with time zone)",
  "function:app_private.camera_alert_send_bell_v1(app_private.camera_alert_settings,boolean,text,jsonb,text,timestamp with time zone)",
  "function:app_private.camera_alert_send_zalo_v1(app_private.camera_alert_settings,boolean,text,text,uuid[],text,boolean,timestamp with time zone,jsonb)",
  "function:app_private.camera_alert_settings_view_v1(uuid)",
  "function:app_private.camera_alert_threshold_v1(jsonb,text)",
  "function:app_private.camera_alert_transition_v1(uuid,text,timestamp with time zone,jsonb)",
  "function:app_private.camera_alert_types_v1(jsonb)",
  "function:app_private.camera_alert_zalo_enqueue_v1(uuid,uuid,uuid,text,text,uuid)",
  "function:app_private.network_center_alert_recipient_ids_v1(uuid,uuid)",
  "function:public.camera_alert_acknowledge_incident_v1(uuid)",
  "function:public.camera_alert_clear_channel_mute_v1(uuid,integer)",
  "function:public.camera_alert_get_settings_v1(uuid)",
  "function:public.camera_alert_list_deliveries_v1(uuid,text,integer,timestamp with time zone,uuid)",
  "function:public.camera_alert_list_zalo_groups_v1(uuid,text,integer)",
  "function:public.camera_alert_save_settings_v1(uuid,bigint,jsonb)",
  "function:public.camera_alert_send_test_v1(uuid)",
  "function:public.camera_alert_set_channel_mute_v1(uuid,integer,text,timestamp with time zone,text)",
  "function:public.camera_building_channel_mutes_v1(uuid)",
  "function:public.camera_building_incidents_v1(uuid)",
  "index:app_private:camera_alert_audit_org_idx",
  "index:app_private:camera_alert_audit_pkey",
  "index:app_private:camera_alert_channel_mutes_org_idx",
  "index:app_private:camera_alert_channel_mutes_pkey",
  "index:app_private:camera_alert_conditions_org_idx",
  "index:app_private:camera_alert_conditions_pkey",
  "index:app_private:camera_alert_deliveries_cap_idx",
  "index:app_private:camera_alert_deliveries_dedup_key_key",
  "index:app_private:camera_alert_deliveries_org_time_idx",
  "index:app_private:camera_alert_deliveries_pending_idx",
  "index:app_private:camera_alert_deliveries_pkey",
  "index:app_private:camera_alert_events_delivery_idx",
  "index:app_private:camera_alert_events_digest_idx",
  "index:app_private:camera_alert_events_fingerprint_idx",
  "index:app_private:camera_alert_events_pkey",
  "index:app_private:camera_alert_settings_pkey",
  "rls:app_private.camera_alert_audit",
  "rls:app_private.camera_alert_channel_mutes",
  "rls:app_private.camera_alert_conditions",
  "rls:app_private.camera_alert_deliveries",
  "rls:app_private.camera_alert_events",
  "rls:app_private.camera_alert_settings",
  "table:app_private.camera_alert_audit",
  "table:app_private.camera_alert_channel_mutes",
  "table:app_private.camera_alert_conditions",
  "table:app_private.camera_alert_deliveries",
  "table:app_private.camera_alert_events",
  "table:app_private.camera_alert_settings",
];

const MEASURED_ABSENT_STAGE_33 = [
  "function:public.network_center_fleet_details_v1(uuid[])",
];

// Lúc đo ngày 03/08 chưa có bảng lưu cạnh mất và khôi phục hoặc hàm phát
// chuông. Ghi riêng các dấu hiệu mới để không thay đổi 438 mục đã đo.
const MEASURED_ABSENT_STAGE_34 = [
  "function:app_private.network_link_bell_v1(uuid,uuid,uuid,integer,boolean,timestamp with time zone)",
  "function:app_private.network_link_event_bell_v1()",
  "function:app_private.network_link_snapshot_bell_v1()",
  "index:app_private:network_link_bell_state_pkey",
  "rls:app_private.network_link_bell_state",
  "table:app_private.network_link_bell_state",
];
const ABSENT_BODIES_STAGE_34 = [
  "app_private.network_link_bell_v1",
  "app_private.network_link_event_bell_v1",
  "app_private.network_link_snapshot_bell_v1",
];

const MEASURED_STALE_BODIES = [
  "app_private.network_center_bind_managed_interface_v1",
  "app_private.network_center_list_fleet_base_v1",
  "app_private.network_center_require_view_v1",
  "app_private.network_center_worker_inventory_legacy_impl_v1",
  "public.network_center_admin_set_rollout_v1",
  "public.network_center_watchdog_liveness_v1",
];
const MEASURED_ABSENT_BODIES = [
  ...ABSENT_BODIES_STAGE_34,
  "public.network_center_fleet_details_v1",
  "app_private.camera_alert_actor_can_edit_v1",
  "app_private.camera_alert_actor_can_view_v1",
  "app_private.camera_alert_channel_label_v1",
  "app_private.camera_alert_clock_v1",
  "app_private.camera_alert_compose_v1",
  "app_private.camera_alert_default_types_v1",
  "app_private.camera_alert_duration_v1",
  "app_private.camera_alert_evaluate_org_v1",
  "app_private.camera_alert_evaluate_v1",
  "app_private.camera_alert_event_v1",
  "app_private.camera_alert_line_v1",
  "app_private.camera_alert_lines_v1",
  "app_private.camera_alert_morning_digest_v1",
  "app_private.camera_alert_night_digest_v1",
  "app_private.camera_alert_open_v1",
  "app_private.camera_alert_pending_items_v1",
  "app_private.camera_alert_recorder_label_v1",
  "app_private.camera_alert_release_pending_v1",
  "app_private.camera_alert_retire_v1",
  "app_private.camera_alert_route_v1",
  "app_private.camera_alert_router_cause_v1",
  "app_private.camera_alert_send_bell_v1",
  "app_private.camera_alert_send_zalo_v1",
  "app_private.camera_alert_settings_view_v1",
  "app_private.camera_alert_threshold_v1",
  "app_private.camera_alert_transition_v1",
  "app_private.camera_alert_types_v1",
  "app_private.camera_alert_zalo_enqueue_v1",
  "app_private.network_center_alert_recipient_ids_v1",
  "public.camera_alert_acknowledge_incident_v1",
  "public.camera_alert_clear_channel_mute_v1",
  "public.camera_alert_get_settings_v1",
  "public.camera_alert_list_deliveries_v1",
  "public.camera_alert_list_zalo_groups_v1",
  "public.camera_alert_save_settings_v1",
  "public.camera_alert_send_test_v1",
  "public.camera_alert_set_channel_mute_v1",
  "public.camera_building_channel_mutes_v1",
  "public.camera_building_incidents_v1",
  "app_private.camera_share_actor_can_v1",
  "app_private.camera_share_cleanup_v1",
  "app_private.camera_share_of_session_v1",
  "app_private.camera_share_payload_v1",
  "public.camera_share_authorize_v1",
  "public.camera_share_create_v1",
  "public.camera_share_login_v1",
  "public.camera_share_logout_v1",
  "public.camera_share_revoke_v1",
  "public.camera_shares_v1",
  "public.camera_building_events_v1",
  "public.camera_building_snapshot_v1",
  "public.network_center_admin_enroll_camera_v1",
  "public.network_center_worker_camera_connections_v1",
  "public.network_center_worker_camera_ingest_v1",
  "app_private.network_center_guard_h196a_parent_v1",
  "app_private.network_center_h196a_inventory_v1",
  "public.network_center_list_h196a_v1",
  "app_private.network_center_derive_device_lifecycle_v1",
  "app_private.network_center_reconcile_device_lifecycle_v1",
  "public.network_center_admin_enroll_access_port_v1",
  "public.network_center_admin_list_access_ports_v1",
  "app_private.network_center_cap_lai_slot_mikrotik_v1",
  "app_private.network_center_cap_slot_950nk_v1",
];

// The two DEMO sites that were legitimately promoted. Real ids are not needed
// and are not pinned; the shape is what the assertion consumes.
const DEMO_BASELINE = [
  "dddd0000-0000-0000-0000-000000000001:11111111-1111-1111-1111-111111111111:EXECUTE",
  "dddd0000-0000-0000-0000-000000000001:22222222-2222-2222-2222-222222222222:EXECUTE",
];

async function productionFixture() {
  const manifest = await loadManifest();
  const sources = await loadMigrationSources(manifest, REPO_ROOT);
  const expectations = resolveStageFunctionExpectations(manifest, sources);
  const every = [
    ...new Set([
      ...manifest.preflight.required,
      ...manifest.migrations.flatMap((migration) => migration.postApply.required),
      ...manifest.postApply.required,
    ]),
  ];
  const absent = new Set([
    ...MEASURED_ABSENT,
    ...MEASURED_ABSENT_STAGE_28,
    ...MEASURED_ABSENT_STAGE_29,
    ...MEASURED_ABSENT_STAGE_30,
    ...MEASURED_ABSENT_STAGE_32,
    ...MEASURED_ABSENT_STAGE_33,
    ...MEASURED_ABSENT_STAGE_34,
  ]);
  const present = every.filter((descriptor) => !absent.has(descriptor));

  const owned = new Map(
    [...expectations.values()].flat().map((item) => [item.qualifiedName, item.bodyDigest]),
  );
  const stale = new Set(MEASURED_STALE_BODIES);
  const missingBody = new Set(MEASURED_ABSENT_BODIES);
  const live = new Map();
  for (const name of expectedFunctionNames(expectations)) {
    if (missingBody.has(name)) continue;
    live.set(name, new Set([stale.has(name) ? "9".repeat(64) : owned.get(name)]));
  }
  return { manifest, sources, expectations, present, live, every };
}

// The fixture must keep describing the database that was measured. If a later
// release changes which stage owns these bodies, this fails rather than quietly
// testing something else.
test("the fixture reproduces the state measured on production", async () => {
  const { manifest, expectations, present, live, every } = await productionFixture();
  assert.equal(every.length, 579);
  assert.equal(present.length, 438);
  assert.equal(manifest.migrations.length, 34);
  assert.equal(manifest.migrations[22].path, STAGE_23);
  assert.equal(manifest.migrations[24].path, STAGE_25);
  assert.equal(manifest.migrations[26].path, STAGE_27);
  assert.equal(manifest.migrations[28].path, STAGE_29);
  assert.equal(manifest.migrations[29].path, STAGE_30);
  assert.equal(manifest.migrations[30].path, STAGE_31);
  assert.equal(manifest.migrations[31].path, STAGE_32);
  assert.equal(manifest.migrations[32].path, STAGE_33);
  assert.equal(manifest.migrations[33].path, STAGE_34);
  const prior = new Set(manifest.migrations[32].postApply.required);
  assert.deepEqual(
    manifest.migrations[33].postApply.required.filter((descriptor) => !prior.has(descriptor)).sort(),
    MEASURED_ABSENT_STAGE_34,
  );
  const classification = classifyCatalog(manifest, present, { expectations, live });
  assert.equal(classification.bodyMismatches.length, 73);
  assert.deepEqual(
    classification.bodyMismatches.filter((item) => item.migration === STAGE_34)
      .map((item) => item.qualifiedName).sort(),
    ABSENT_BODIES_STAGE_34,
  );
  assert.deepEqual(
    classification.bodyMismatches.filter((item) => item.migration === STAGE_33)
      .map((item) => item.qualifiedName).sort(),
    [
      "app_private.network_center_list_fleet_base_v1",
      "app_private.network_center_require_view_v1",
      "public.network_center_fleet_details_v1",
    ],
  );
  assert.deepEqual(
    [...new Set(classification.bodyMismatches.map((item) => item.migration))].sort(),
    [STAGE_23, STAGE_25, STAGE_27, STAGE_28, STAGE_29, STAGE_30, STAGE_31, STAGE_32, STAGE_33, STAGE_34].sort(),
    "every stale body must belong to an unapplied stage; an earlier one would be a different bug",
  );
});

test("a legitimately promoted site does not make the catalog divergent", async () => {
  const { manifest, expectations, present, live } = await productionFixture();
  const classification = classifyCatalog(manifest, present, { expectations, live });
  assert.equal(classification.state, "prefix");
  assert.equal(classification.prefix, 22);
  assert.deepEqual(classification.unexpected ?? [], []);

  // And the apply path offers the resume it withheld.
  let error;
  try {
    resolveResumeIndex(manifest, classification, {});
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, "a stage that has not run must still not run itself");
  assert.match(error.message, new RegExp(`--resume-from ${STAGE_23}`));
  const expectedPrefix = error.message.match(/--expected-prefix ([a-f0-9]{64})/)?.[1];
  assert.ok(expectedPrefix, "the refusal must carry a usable resume digest");
  assert.equal(
    resolveResumeIndex(manifest, classification, { resumeFrom: STAGE_23, expectedPrefix }),
    22,
  );
});

test("the data-state descriptor is reported, not silently dropped", async () => {
  const { manifest, expectations, present, live } = await productionFixture();
  const classification = classifyCatalog(manifest, present, { expectations, live });
  const entry = (classification.dataState ?? []).find((item) => item.descriptor === ROLLOUT_OFF);
  assert.ok(entry, "a descriptor removed from the verdict must still be reported");
  assert.equal(entry.satisfied, false);
});

// The whole point of the check. None of these may become classifiable.
test("a schema object that arrives before its stage is still divergent", async () => {
  const { manifest, expectations, present, live } = await productionFixture();
  const early = "function:public.network_center_admin_list_access_ports_v1(uuid)";
  const classification = classifyCatalog(manifest, [...present, early], { expectations, live });
  assert.equal(classification.state, "divergent");
  assert.ok(classification.unexpected.includes(early));
});

test("a schema object missing from an already-applied stage is still divergent", async () => {
  const { manifest, expectations, present, live } = await productionFixture();
  const dropped = present.filter((item) => item !== "table:public.network_devices");
  const classification = classifyCatalog(manifest, dropped, { expectations, live });
  assert.equal(classification.state, "divergent");
  assert.ok(classification.unexpected.length > 0);
});

test("a stale body in an already-applied stage still blocks that stage", async () => {
  const { manifest, expectations, present, live } = await productionFixture();
  // Owned by stage 6, the very stage whose descriptor set the data-state
  // descriptor used to break the prefix walk at. Body evidence there must keep
  // biting.
  const early = "app_private.network_center_enqueue_command_v1";
  assert.ok(
    (expectations.get(manifest.migrations[5].path) ?? []).some(
      (item) => item.qualifiedName === early,
    ),
    "fixture drift: this function is no longer owned by stage 6",
  );
  const drifted = new Map(live);
  drifted.set(early, new Set(["8".repeat(64)]));
  const classification = classifyCatalog(manifest, present, { expectations, live: drifted });
  // Stage 6's own catalog objects are all present, so resuming there could not
  // work: the in-lock precondition requires them absent. That is divergence and
  // stays divergence - the rule this change must not soften.
  assert.equal(classification.state, "divergent");
  assert.equal(classification.prefix, 5);
  assert.equal(classification.bodyBlockedAt, manifest.migrations[5].path);
  assert.ok(classification.bodyMismatches.some((item) => item.qualifiedName === early));
  assert.throws(() => resolveResumeIndex(manifest, classification, {}), /divergent/i);
});

test("descriptor kind is decided by shape, not by a hardcoded string", () => {
  assert.equal(isDataStateDescriptor(ROLLOUT_OFF), true);
  assert.equal(isDataStateDescriptor("table:public.network_devices"), false);
  assert.equal(isDataStateDescriptor("column:public.network_site_settings:rollout_state"), false);
});

// ---------------------------------------------------------------------------
// The teeth: the inert-fleet assertion, relative to what the rollout inherited
// ---------------------------------------------------------------------------

test("with nothing inherited the assertion is the absolute all-OFF check", () => {
  const absolute = catalogDescriptorSql(ROLLOUT_OFF);
  assert.match(absolute, /rollout_state/);
  assert.match(absolute, /IS DISTINCT FROM 'OFF'/);
  // No baseline means no exemption clause at all.
  assert.doesNotMatch(absolute, /ARRAY\[/);
  assert.equal(catalogDescriptorSql(ROLLOUT_OFF, { dataStateBaseline: [] }), absolute);
});

test("an inherited site is exempted by exact identity and nothing else is", () => {
  const relative = catalogDescriptorSql(ROLLOUT_OFF, { dataStateBaseline: DEMO_BASELINE });
  assert.match(relative, /IS DISTINCT FROM 'OFF'/, "the rule itself must be unchanged");
  for (const entry of DEMO_BASELINE) assert.ok(relative.includes(entry));
  // The exemption is keyed on organisation, building AND state, so an inherited
  // site that is moved to a different rollout state is not exempt either.
  assert.match(relative, /organization_id/);
  assert.match(relative, /building_id/);
  assert.match(relative, /<>\s*ALL/);
});

test("a baseline entry cannot smuggle SQL into the assertion", () => {
  const rendered = catalogDescriptorSql(ROLLOUT_OFF, {
    dataStateBaseline: ["o'; DROP TABLE public.network_site_settings; --"],
  });
  assert.ok(rendered.includes("o''; DROP TABLE"), "quotes must be doubled, not executed");
});

test("the stage transaction carries the inherited baseline into every assertion", async () => {
  const manifest = await loadManifest();
  const stage = manifest.migrations[22];
  const prior = manifest.migrations[21].postApply.required;
  const all = [
    ...new Set(manifest.migrations.flatMap((migration) => migration.postApply.required)),
  ];
  const sql = buildMigrationTransaction({
    migration: stage,
    body: "SELECT 1;",
    priorRequired: prior,
    futureForbidden: all.filter((descriptor) => !prior.includes(descriptor)),
    dataStateBaseline: DEMO_BASELINE,
  });
  assert.ok(prior.includes(ROLLOUT_OFF), "the manifest still declares the inert property");
  assert.match(sql, /IS DISTINCT FROM 'OFF'/, "the stage must still assert an inert fleet");
  for (const entry of DEMO_BASELINE) {
    assert.ok(sql.includes(entry), "the assertion must exempt exactly what was inherited");
  }
});

// End to end through applyRollout: the baseline is read from the database
// before any stage, and it is what every stage transaction is rendered against.
test("the rollout inherits the baseline once, before the first stage", async () => {
  const manifest = {
    projectRef: "expectedprojectref1234",
    preflight: { required: [] },
    postApply: { required: [] },
    migrations: [
      { path: "one.sql", sha256: "1".repeat(64), postApply: { required: [ROLLOUT_OFF] } },
      { path: "two.sql", sha256: "2".repeat(64), postApply: { required: [ROLLOUT_OFF] } },
    ],
  };
  const stageSql = [];
  let baselineReads = 0;
  await applyRollout({
    manifest,
    migrationBodies: new Map([["one.sql", "SELECT 1;"], ["two.sql", "SELECT 2;"]]),
    query: async (sql) => {
      if (/rollout stage/.test(sql)) stageSql.push(sql);
      return { objects: [] };
    },
    readBaseline: async () => {
      baselineReads += 1;
      return DEMO_BASELINE;
    },
    writeReceipt: async () => {},
    reserveReceipt: async () => {},
  });
  assert.equal(baselineReads, 1, "re-reading per stage would let a stage bless its own promotion");
  assert.equal(stageSql.length, 2);
  for (const sql of stageSql) {
    for (const entry of DEMO_BASELINE) assert.ok(sql.includes(entry));
  }
});

test("a release declaring no data-state descriptor issues no extra query", async () => {
  const manifest = {
    projectRef: "expectedprojectref1234",
    preflight: { required: [] },
    postApply: { required: [] },
    migrations: [{ path: "one.sql", sha256: "1".repeat(64), postApply: { required: [] } }],
  };
  let baselineReads = 0;
  await applyRollout({
    manifest,
    migrationBodies: new Map([["one.sql", "SELECT 1;"]]),
    query: async () => ({ objects: [] }),
    readBaseline: async () => {
      baselineReads += 1;
      return [];
    },
    writeReceipt: async () => {},
    reserveReceipt: async () => {},
  });
  assert.equal(baselineReads, 0);
});

test("the baseline probe tolerates a database this rollout has never touched", async () => {
  const asked = [];
  const baseline = await readDataStateBaseline(async (sql) => {
    asked.push(sql);
    return { objects: [] };
  });
  assert.deepEqual(baseline, []);
  assert.equal(asked.length, 1, "the table must be proved to exist before it is named in a FROM");
  assert.match(asked[0], /to_regclass/);
  assert.doesNotMatch(asked[0], /FROM public\.network_site_settings/);
});

test("the catalog read and the audit probe render the same descriptor the same way", async () => {
  const readSql = buildCatalogReadSql([ROLLOUT_OFF], { dataStateBaseline: DEMO_BASELINE });
  const auditSql = buildAuditSql([ROLLOUT_OFF], { dataStateBaseline: DEMO_BASELINE });
  for (const entry of DEMO_BASELINE) {
    assert.ok(readSql.includes(entry));
    assert.ok(auditSql.includes(entry));
  }
});
