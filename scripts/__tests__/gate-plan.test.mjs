import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createGatePlan, planFromGit, isCosmeticChange } from "../lib/gate-plan.mjs";
import { GATE_REGISTRY, getGate, isOfflineBrowserSelection } from "../lib/gate-registry.mjs";

import { executeGateJob } from '../lib/ci-gate-execution.mjs';
import { aggregateGateEvidence } from '../lib/gate-evidence.mjs';
import { selectedVitestFiles } from '../lib/selected-vitest.mjs';

const snapshot = { base: "base", head: "head", tree: "tree", source: "fixture" };
const changed = (path, before, after, extra = {}) => ({ path, before, after, status: "M", ...extra });
const plan = (changes, extra = {}) => createGatePlan({ changes, snapshot, ...extra });
const button = 'export const Button = () => <button onClick={openDialog} className="p-2">Mở</button>;';

describe("scope is a conservative proof, never a filename shortcut", () => {
  it.each(["local", "ci"])("selects the content test for published Hermes Markdown in %s", environment => {
    const root = "infra/hermes-skills/";
    const content = "infra/hermes-broker/official-skills.test.mjs";
    const deploy = "infra/hermes-broker/official-skills-deploy.test.mjs";
    const unrelated = "infra/hermes-broker/action-runtime.test.mjs";
    const testFiles = [content, deploy, unrelated];
    const select = (...paths) => {
      const changes = paths.map(path => changed(root + path, "before", "after"));
      return plan(changes, { environment, localFeedback: environment === "local", testFiles })
        .suiteSelections.find(s => s.id === "node-native")?.files ?? [];
    };
    expect(select("ihome-crm-cong-viec/SKILL.md")).toEqual([content]);
    expect(select("DESCRIPTION.md")).toEqual([content]);
    expect(select("README.md")).toEqual([]);
    expect(select("deploy.sh")).toEqual([deploy, content]);
    expect(select("DESCRIPTION.md", "deploy.sh")).toEqual([deploy, content]);
  });

  it("checks the full TypeScript project once and runs its checker smoke for a checker-only edit", () => {
    const smoke = "scripts/__tests__/check-ts-baseline.test.mjs";
    const testFiles = [smoke, "scripts/__tests__/ci-gate-execution.test.mjs"];
    const changes = [changed("scripts/check-ts-baseline.mjs", "before", "after")];
    for (const environment of ["ci", "local"]) {
      const p = plan(changes, { testFiles, environment, localFeedback: environment === "local" });
      expect(p.gateIds.filter(id => id === "check-ts-baseline")).toEqual(["check-ts-baseline"]);
      expect(p.requiredJobs).toContain("strict-islands-gate");
      expect(getGate("check-ts-baseline", p).job).toBe("strict-islands-gate");
      expect(p.suiteSelections.find(s => s.id === "node-native")?.files).toEqual([smoke]);
    }
  });

  it('shards only broad CI selections, covers every file once and binds each runner to its own receipt', () => {
    const matrix = JSON.parse(readFileSync(new URL('../../tooling/test-matrix.json', import.meta.url), 'utf8'));
    matrix.suites.find(s => s.id === 'node-native').includes.push('infra/shard-fixture/*.test.mjs');
    const app = Array.from({ length: 257 }, (_, i) => `src/lib/sample-${i}.test.ts`);
    const native = Array.from({ length: 65 }, (_, i) => `infra/shard-fixture/example-${i}.test.mjs`);
    const build = (testFiles, environment) => plan([], { full: true, environment, testFiles, testMatrix: matrix });
    const broad = build([...app, ...native], 'ci');
    for (const [suiteId, expected] of [['app-unit', app], ['node-native', native]]) {
      const base = `suite:${suiteId}`;
      const second = `${base}-shard-2`;
      expect(broad.gateIds).toContain(second);
      const results = [1, 2].map(shard => {
        const calls = [];
        const result = executeGateJob({ plan: broad, jobId: getGate(base, broad).job, shard, getGate, runId: 'run:1',
          execute: gate => { calls.push(gate); return { status: 0 }; } });
        const id = shard === 1 ? base : second;
        expect(calls.map(g => g.id)).toEqual([id]);
        expect(result.receipts.map(r => r.gateId)).toEqual([id]);
        const args = calls[0].args;
        if (suiteId === 'node-native') return args.slice(1);
        expect(args[args.indexOf('--shard') + 1]).toBe(String(shard));
        return selectedVitestFiles(broad, args.at(-1), shard);
      });
      expect(results[0].length).toBe(results[1].length + 1);
      expect(results.flat().sort()).toEqual([...expected].sort());
    }
    const small = build([...app.slice(0, 255), ...native.slice(0, 63)], 'ci');
    const local = build([...app, ...native], 'local');
    for (const p of [small, local]) expect(p.gateIds.some(id => id.endsWith('-shard-2'))).toBe(false);
  });


  it.each([
    ['app-unit', 'vitest-tests', 1024, i => `src/lib/sample-${i}.test.ts`],
    ['node-native', 'node-native-tests', 256, i => `infra/hermes-broker/fixture/sample-${i}.test.mjs`],
  ])('requires all four %s receipts and covers the selected files exactly once', (suiteId, jobId, threshold, fileName) => {
    const files = Array.from({ length: threshold + 1 }, (_, i) => fileName(i));
    const build = n => plan([], { full: true, environment: 'ci', testFiles: files.slice(0, n) });
    expect(build(threshold - 1).suiteSelections.find(s => s.id === suiteId)?.shards).toBe(2);
    expect(build(threshold).suiteSelections.find(s => s.id === suiteId)?.shards).toBe(4);
    const p = build(files.length);
    const base = `suite:${suiteId}`;
    const gateIds = p.gateIds.filter(id => getGate(id, p).job === jobId);
    expect(gateIds).toEqual([base, `${base}-shard-2`, `${base}-shard-3`, `${base}-shard-4`]);
    const seen = [];
    const receipts = gateIds.flatMap((id, i) => {
      const shard = i + 1;
      return executeGateJob({ plan: p, jobId, shard, getGate, runId: 'fixture:1', execute(gate) {
        expect(gate.id).toBe(id);
        const selected = suiteId === 'app-unit' ? selectedVitestFiles(p, gate.args.at(-1), shard) : gate.args.slice(1);
        expect(selected.length).toBe(threshold / 4 + (shard === 1 ? 1 : 0));
        seen.push(...selected);
        return { status: 0 };
      } }).receipts;
    });
    expect(seen.sort()).toEqual([...files].sort());
    // Node passes the exact files on argv. Vitest binds them by digest.
    const registry = Object.fromEntries(gateIds.map(id => [id, getGate(id, p)]));
    const evidence = { plan: { ...p, gateIds, requiredJobs: [jobId], unavailable: [] },
      jobs: { [jobId]: 'success' }, registry, runId: 'fixture:1' };
    expect(aggregateGateEvidence({ ...evidence, receipts }).status).toBe('passed');
    expect(aggregateGateEvidence({ ...evidence, receipts: receipts.slice(0, -1) }).failures)
      .toContain(`${base}-shard-4: expected one receipt, got 0`);
  });

  it("keeps direct, sibling and source-mapped files locally and leaves profile-wide or fallback files to CI", () => {
    const matrix = JSON.parse(readFileSync(new URL("../../tooling/test-matrix.json", import.meta.url), "utf8"));
    const source = "src/lib/calendar-fixture.ts";
    const mapped = "src/lib/__tests__/mapped.test.ts";
    const direct = "src/lib/__tests__/direct.test.ts";
    const other = "src/lib/__tests__/other.test.ts";
    const sibling = "scripts/__tests__/gate-evidence.test.mjs";
    const nativeOther = "scripts/__tests__/ci-gate-execution.test.mjs";
    matrix.sourceSelectionRules.push({ id: "calendar-fixture", suiteId: "app-unit", sourcePaths: [source], testPatterns: [mapped] });
    const inputs = { testMatrix: matrix, testFiles: [mapped, direct, other, sibling, nativeOther], localFeedback: true };
    const files = (p, suite) => p.suiteSelections.find(s => s.id === suite)?.files ?? [];
    for (const trigger of ["supabase/migrations/20261120000001_example.sql", "unknown/fixture"]) {
      const changes = [trigger, source, direct, "scripts/gate-evidence.mjs"].map(path => changed(path, "before", "after"));
      const local = plan(changes, inputs);
      expect(files(local, "app-unit")).toEqual([direct, mapped]);
      expect(files(local, "node-native")).toEqual([sibling]);
      expect(local.ciSuiteRemainders).toEqual({ "app-unit": 1, "node-native": 1 });
      for (const opts of [{ environment: "ci" }, { full: true }]) {
        const broad = plan(changes, { ...inputs, ...opts });
        expect(files(broad, "app-unit")).toEqual([direct, mapped, other]);
        expect(files(broad, "node-native")).toEqual([nativeOther, sibling]);
      }
    }
    const receiptOnly = plan([changed("supabase/migration-provenance.json", "{}", "{}")], inputs);
    expect(files(receiptOnly, "app-unit")).toEqual([]);
    expect(files(receiptOnly, "node-native")).toEqual([]);
    expect(receiptOnly.ciSuiteRemainders).toEqual({ "app-unit": 3, "node-native": 2 });
  });
  it("narrows local broker mapping only when every broker input is an added or modified task test or audited fixture", () => {
    const broker = "infra/hermes-broker/";
    const task = broker + "task-reminder-sql.test.mjs";
    const newTask = broker + "task-example.test.mjs";
    const race = broker + "task-nghiem-thu-race-pg.test.mjs";
    const reminderRace = broker + "task-reminder-race-pg.test.mjs";
    const helper = broker + "task-sql-mutation-cases.mjs";
    const workMemory = broker + "work-memory-sql.test.mjs";
    const authz = "scripts/__tests__/test-hermes-broker-authz.test.mjs";
    const direct = "scripts/__tests__/ci-gate-execution.test.mjs";
    const unrelated = broker + "official-skills.test.mjs";
    const targeted = [task, newTask, race, reminderRace, authz, direct, workMemory].sort();
    const testFiles = [...targeted, unrelated].sort();
    const select = (changes, options = {}) => plan(changes, { testFiles, localFeedback: true, ...options });
    const native = p => p.suiteSelections.find(s => s.id === "node-native").files;
    const edit = (path, status = "M", oldPath) => changed(path, "before", "after", { status, oldPath });
    const safe = [edit(task), edit(newTask, "A"), edit(helper, "A"), edit(broker + "task-nghiem-thu-fixture.mjs"),
      edit(broker + "task-reminder-fixture.mjs"), edit(direct), edit(broker + "README.md")];
    const local = select(safe);
    expect(native(local)).toEqual(targeted);
    expect(local.ciSuiteRemainders["node-native"]).toBe(1);
    for (const options of [{ environment: "ci" }, { full: true }, { localFeedback: false }]) {
      expect(native(select(safe, options))).toEqual(testFiles);
    }
    for (const wider of [
      edit(broker + "connection-http.mjs"), edit(broker + "task-action-contract.mjs"),
      edit(broker + "task-unknown-fixture.mjs", "A"), edit("src/lib/roomSaleFacts.ts"),
      edit("scripts/test-hermes-broker-authz.mjs"), edit(helper, "D"),
      edit(newTask, "R100", task), edit(direct, "R100", helper), edit(helper, "C100", task),
    ]) {
      expect(native(select([...safe, wider]))).toEqual(testFiles);
    }
  });

  it("partitions a full CI selection between the timezone job and ordinary Vitest without losing a file", () => {
    const date = "src/hooks/reports/__tests__/useOccupancyDashboard.timezone.test.ts";
    const ordinary = "src/lib/__tests__/clipboardFeedback.test.tsx";
    const testFiles = [date, ordinary];
    const p = plan([], { full: true, environment: "ci", testFiles });
    expect(p.timezoneFiles).toEqual([date]);
    expect(getGate("check-timezone", p).args).toEqual(["scripts/check-timezone-stability.mjs", "--files", date]);
    expect(p.suiteSelections.find(s => s.id === "app-unit").files).toEqual([ordinary]);
    expect(p.requiredJobs).toEqual(expect.arrayContaining(["timezone-gate", "vitest-tests"]));

    const local = plan([], { full: true, testFiles });
    expect(local.suiteSelections.find(s => s.id === "app-unit").files).toEqual(testFiles);
    expect(getGate("check-timezone", local).local).toBe(false);
  });

  it("selects exactly one CI job for a date-only or ordinary-only app test edit", () => {
    const date = "src/hooks/reports/__tests__/useOccupancyDashboard.timezone.test.ts";
    const ordinary = "src/lib/__tests__/clipboardFeedback.test.tsx";
    const select = path => plan([changed(path, "before", "after")], { environment: "ci", testFiles: [date, ordinary] });
    const datePlan = select(date);
    expect(datePlan.timezoneFiles).toEqual([date]);
    expect(datePlan.gateIds).toContain("check-timezone");
    expect(datePlan.gateIds).not.toContain("suite:app-unit");
    expect(datePlan.unavailable).toEqual([]);
    const ordinaryPlan = select(ordinary);
    expect(ordinaryPlan.timezoneFiles).toEqual([]);
    expect(ordinaryPlan.unavailable).not.toContainEqual(expect.objectContaining({ gateId: "check-timezone" }));
    expect(ordinaryPlan.gateIds).not.toContain("check-timezone");
    expect(ordinaryPlan.suiteSelections.find(s => s.id === "app-unit").files).toEqual([ordinary]);
  });

  it("reports an unavailable obligation when a required timezone run has no eligible tests", () => {
    const testFiles = ["scripts/__tests__/check-timezone-stability.test.mjs"];
    const ci = { environment: "ci", testFiles };
    const full = plan([], { ...ci, full: true });
    const verifier = plan([changed("scripts/check-timezone-stability.mjs", "before", "after")], ci);
    for (const p of [full, verifier]) {
      expect(p.unavailable).toContainEqual(expect.objectContaining({ gateId: "check-timezone" }));
      expect(p.gateIds).not.toContain("check-timezone");
      expect(p.requiredJobs).not.toContain("timezone-gate");
    }
  });

  it("exercises the month regression under four timezones when editing the verifier itself", () => {
    const date = "src/hooks/reports/__tests__/useOccupancyDashboard.timezone.test.ts";
    const future = "src/hooks/__tests__/newDateBoundary.timezone.test.ts";
    const verifier = "scripts/__tests__/check-timezone-stability.test.mjs";
    const p = plan([changed("scripts/check-timezone-stability.mjs", "before", "after")], {
      environment: "ci", testFiles: [date, verifier, future, "src/lib/__tests__/clipboardFeedback.test.tsx"],
    });
    expect(p.fullFallback).toBe(false);
    expect(p.timezoneFiles).toEqual([future, date]);
    expect(p.suiteSelections.find(s => s.id === "app-unit").files).toEqual([verifier]);
    expect(() => getGate("check-timezone", { ...p, timezoneFiles: [] })).toThrow("Missing selected timezone tests");
  });
  it('recomputes routing after source/test patterns and ownership change in the same manifest object', () => {
    const matrix = JSON.parse(readFileSync(new URL('../../tooling/test-matrix.json', import.meta.url), 'utf8'));
    const path = 'src/lib/pattern-cache-fixture.ts';
    const files = ['src/lib/__tests__/pattern-cache-one.test.ts', 'src/lib/__tests__/pattern-cache-two.test.ts'];
    const rule = { id: 'mutable-fixture', suiteId: 'app-unit', sourcePaths: [path], testPatterns: [files[0]] };
    matrix.sourceSelectionRules.push(rule);
    const select = () => plan([changed(path, 'before', 'after')], { testMatrix: matrix, testFiles: files });
    const selected = () => select().suiteSelections.find(suite => suite.id === 'app-unit')?.files ?? [];
    expect(selected()).toEqual([files[0]]);
    rule.testPatterns[0] = files[1];
    expect(selected()).toEqual([files[1]]);
    matrix.suites.find(suite => suite.id === 'app-unit').excludes.push(files[1]);
    expect(selected()).toEqual([]);
    expect(select().unavailable).toContainEqual(expect.objectContaining({ suiteId: 'app-unit' }));
    rule.sourcePaths[0] = 'src/lib/different-fixture.ts';
    expect(select().fullFallback).toBe(true);
  });
  it('requires Android build/native evidence and keeps bank inbox browser fixtures bounded', () => {
    const android = plan([changed('extensions/sms-webhook/android/app/src/main/java/vn/ihome/smsgateway/GatewayWork.java', 'before', 'after')]);
    expect(android.requiredExternalWorkflows).toContainEqual(expect.objectContaining({
      workflow: '.github/workflows/android-gateway.yml', jobs: ['build'], suiteIds: expect.arrayContaining(['android-gateway', 'android-device']),
    }));
    const fixture = '.e2e-fleet/specs/bank-events.spec.ts';
    const browser = plan([changed(fixture, 'before', 'after')], { testFiles: [fixture] });
    expect(browser.gateIds).toContain('suite:e2e-bank-events');
    expect(getGate('suite:e2e-bank-events', browser).args.slice(-2)).toEqual(['--output', '.e2e-fleet/test-results/e2e-bank-events']);
    expect(isOfflineBrowserSelection('e2e-bank-events', [fixture])).toBe(true);
    expect(isOfflineBrowserSelection('e2e-bank-events', [fixture, '.e2e-fleet/specs/real-bank.spec.ts'])).toBe(false);
    expect(isOfflineBrowserSelection('e2e-fleet', [fixture])).toBe(false);
  });
  it("executes the exact offline product suite without substituting it for money or live UI evidence", () => {
    const file = '.e2e-fleet/specs/personal-finance-product.spec.ts';
    const p = plan([changed(file, 'old test', 'new test'), changed('src/components/personal-finance/CompanyFinance.tsx', button, button.replace('openDialog', 'savePayment'))], { testFiles: [file] });
    expect(p.unavailable.filter((item) => item.suiteId.startsWith('e2e-'))).toEqual([]);
    expect(p.gateIds).toEqual(expect.arrayContaining(['suite:e2e-personal-finance-product', 'reconcile-money', 'reconcile-money-v2']));
    expect(p.browserRequirements).toContainEqual(expect.objectContaining({ status: 'required', paths: ['src/components/personal-finance/CompanyFinance.tsx'] }));
    const gate = getGate('suite:e2e-personal-finance-product', p);
    expect(gate.args.slice(-2)).toEqual(['--output', '.e2e-fleet/test-results/e2e-personal-finance-product']);
    expect(gate.args).toContain(file);
    expect(gate.args).not.toContain('--grep');
    const real = '.e2e-fleet/specs/personal-finance-real.spec.ts';
    const localFeedback = plan([changed(real, 'old test', 'new test')], { testFiles: [real], localFeedback: true });
    expect(localFeedback.browserRequirements).toContainEqual(expect.objectContaining({ status:'pending-local-receipt', files:[real] }));
    expect(localFeedback.unavailable).toEqual([]);
    const ci = plan([changed(real, 'old test', 'new test')], { testFiles: [real], environment:'ci' });
    expect(ci.gateIds).not.toContain('suite:e2e-fleet');
    expect(ci.unavailable).toContainEqual(expect.objectContaining({ suiteId:'e2e-fleet', files:[real], kind:'live-browser' }));
    expect(plan([changed(real, 'old test', 'new test')], { testFiles: [real] }).unavailable).toContainEqual(expect.objectContaining({ suiteId: 'e2e-fleet' }));
    for (const [id, files] of [['e2e-fleet', [file]], ['e2e-personal-finance-product', [real]], ['e2e-personal-finance-product', [file, real]], ['e2e-personal-finance-product', []]]) {
      expect(isOfflineBrowserSelection(id, files)).toBe(false);
    }
    expect(() => getGate('suite:e2e-personal-finance-product', { suiteSelections: [{ id: 'e2e-personal-finance-product', files: [file, real] }] })).toThrow(/approved offline/);
  });
  it("retains infrastructure review, published-doc build and changed-test inventory obligations", () => {
    expect(plan([changed("infra/network-center-worker/src/index.ts", "a", "b")]).crossReview).toBe(true);
    expect(plan([changed("docs/huong-dan-su-dung/test.md", "a", "b")]).gateIds).toContain("docs-build");
    expect(plan([changed("scripts/__tests__/gate-plan.test.mjs", "a", "b")], { testFiles: ["scripts/__tests__/gate-plan.test.mjs"] }).generatorIds).toContain("generate-repository-inventory");
  });
  it("new app modules retain strict checks regardless of UI scope", () => {
    const p = plan([changed("src/components/quick-entry/NewView.tsx", "", button, { status: "A" })]);
    expect(p.gateIds).toEqual(expect.arrayContaining(["check-new-modules-strict", "check-strict-islands"]));
  });
  it("live guards remain reachable from schema or money obligations", () => {
    const testFiles = ['.e2e-fleet/specs/contract-return-note.spec.ts', '.e2e-fleet/specs/voucher-detail-read-scope.spec.ts'];
    const p = plan([changed("supabase/migrations/20261006000001_test.sql", "", "alter table public.rooms add column example text;"), changed("src/hooks/useInvoices.ts", "savePayment(1)", "savePayment(2)")], { environment: 'ci', full: true, testFiles });
    for (const file of testFiles) expect(p.suiteSelections.some(s => s.files.includes(file))).toBe(true);
    for (const gate of Object.values(GATE_REGISTRY).filter((g) => g.evidenceClass === "live")) expect(p.gateIds, gate.id).toContain(gate.id);
  });
  it("selects affected local browser files on fallback and verifies all when full is explicit", () => {
    const edited = '.e2e-fleet/specs/contract-return-note.spec.ts';
    const other = '.e2e-fleet/specs/profit-ledger.spec.ts';
    const voucher = '.e2e-fleet/specs/voucher-detail-read-scope.spec.ts';
    const meterLive = '.e2e-fleet/specs/meter-capture-live.spec.ts';
    const changes = [changed('tooling/unmapped-new-tool.mjs', '', 'export const value = 1'), changed(edited, 'A', 'B')];
    for (const environment of ['ci', 'local']) {
      const options = { environment, testFiles: [edited, other, voucher, meterLive] };
      const affected = plan(changes, options);
      expect(affected.fullFallback).toBe(true);
      const fleet = p => p.unavailable.find(item => item.suiteId === 'e2e-fleet').files;
      expect(fleet(affected)).toEqual([edited]);
      expect(fleet(plan(changes, { ...options, full: true }))).toEqual([edited, other]);
      const unknown = plan([], { ...options, snapshot: { ...snapshot, base: null, source: 'unknown-base' } });
      expect(fleet(unknown)).toEqual([edited, other]);
      expect(unknown.unavailable).toContainEqual(expect.objectContaining({ suiteId: 'voucher-detail-read-test', files: [voucher] }));
    }
  });
  it("prepares generated sources before views and checks which consume them", () => {
    const p = plan([changed("supabase/migrations/20261006000001_test.sql", "", "select 1;", { status: "A" })]);
    const index = (id) => p.generatorIds.indexOf(id);
    expect(index("gen-supabase-types")).toBeLessThan(index("normalize-supabase-types"));
    expect(index("generate-rpc-surface")).toBeLessThan(index("generate-docs-views"));
    expect(index("generate-repository-inventory")).toBeLessThan(index("generate-docs-views"));
    expect(index("generate-docs-views")).toBeLessThan(index("check-doc-counts"));
  });
  it("ordinary docs avoid application build, DB generators and application tests", () => {
    const p = plan([changed("docs/he-thong/rooms.md", "old", "new")]);
    expect(p.profiles).toEqual(["docs-only"]);
    expect(p.gateIds).toContain("check-docs");
    expect(p.gateIds).not.toContain("app-build");
    expect(p.gateIds).not.toContain("reconcile-money");
    expect(p.generatorIds).not.toContain("gen-supabase-types");
  });
  it("prose and synthetic test literals do not demand a live database", () => {
    const p = plan([changed("docs/engineering/note.md", "before", "Use organization_id, jwt and savePayment() for documentation.")]);
    expect(p.profiles).toEqual(["docs-only"]);
    const t = plan([changed("scripts/__tests__/gate-plan.test.mjs", "before", "const fixture = 'savePayment income_expenses organization_id';")], { testFiles: ["scripts/__tests__/gate-plan.test.mjs"] });
    expect(t.gateIds).not.toContain("reconcile-money");
    expect(t.gateIds).not.toContain("measure-org-leak");
    expect(plan([changed("src/components/invoices/README.md", "old", "new")]).profiles).toEqual(["docs-only"]);
    expect(plan([changed("infra/network-center-worker/README.md", "old", "new")]).fullFallback).toBe(false);
  });
  it("a JSX label/spacing edit is cosmetic but handler changes are not", () => {
    const p = "src/components/quick-entry/QuickEntryComposer.tsx";
    expect(isCosmeticChange(changed(p, button, button.replace("Mở", "Mở nhanh").replace("p-2", "p-3")))).toBe(true);
    expect(isCosmeticChange(changed(p, button, button.replace("openDialog", "savePayment")))).toBe(false);
    expect(isCosmeticChange(changed(p, button, button.replace("p-2", "hidden")))).toBe(false);
    expect(isCosmeticChange(changed(p, button.replace("p-2", "h-10"), button.replace("p-2", "h-0")))).toBe(false);
  });
  it("a changed payment argument is financial; an unrelated dialog handler stays scoped", () => {
    const path = "src/components/quick-entry/QuickEntryComposer.tsx";
    const before = 'const submit = () => savePayment(10); export const Button = () => <button onClick={openDialog}>Mở</button>;';
    expect(plan([changed(path, before, before.replace("10", "20"))]).gateIds).toContain("reconcile-money-v2");
    expect(plan([changed(path, before, before.replace("openDialog", "openHelp"))]).gateIds).not.toContain("reconcile-money-v2");
  });
  it("changing a leaf script runs its owned suite without building unrelated UI", () => {
    const p = plan([changed("scripts/check-docs.mjs", "const old = 1;", "const old = 2;")], { testFiles: ["scripts/__tests__/check-docs.test.mjs"] });
    expect(p.fullFallback).toBe(false);
    expect(p.gateIds).toContain("suite:app-unit");
    expect(p.gateIds).not.toContain("app-build");
  });
  it("verification tooling naming permission gates does not demand a live database", () => {
    for (const path of ["scripts/check-agent-contract.mjs", "scripts/kiem-nhanh-truoc-push.mjs", "scripts/lib/gate-plan.mjs", "scripts/lib/gate-registry.mjs"]) {
      const p = plan([changed(path, "const ids = [];", "const ids = ['check-permission-catalog', 'policy', 'income_expenses'];")]);
      expect(p.profiles, path).not.toContain("money-auth");
      expect(p.gateIds, path).not.toContain("measure-org-leak");
      expect(p.gateIds, path).not.toContain("reconcile-money");
      expect(p.gateIds, path).not.toContain("check-realtime-descriptors");
    }
  });
  it("live publication verification follows realtime/schema inputs", () => {
    expect(plan([changed("src/lib/realtime/syncTables.ts", "const tables = ['one'];", "const tables = ['two'];")]).gateIds).toContain("check-realtime-descriptors");
    expect(plan([changed("supabase/migrations/20261006000001_test.sql", "", "alter publication supabase_realtime add table public.test;")]).gateIds).toContain("check-realtime-descriptors");
  });
  it("an affected UI viewport remains an explicit browser requirement without a mapped spec", () => {
    const p = plan([changed("src/components/quick-entry/QuickEntryComposer.tsx", button, button.replace("Mở", "Mở nhanh"))]);
    expect(p.browserRequirements).toContainEqual(expect.objectContaining({ status: "required", viewports: ["affected"] }));
    const mixed = plan([changed("src/components/quick-entry/QuickEntryComposer.tsx", button, button.replace("Mở", "Mở nhanh")), changed("public/demos/personal-finance/app.js", "old()", "newAction()")], { testFiles: [".e2e-fleet/specs/personal-finance-demo.spec.ts"] });
    expect(mixed.browserRequirements).toContainEqual(expect.objectContaining({ status: "required", paths: ["src/components/quick-entry/QuickEntryComposer.tsx"] }));
    const shared = plan([changed("src/components/ui/button.tsx", button, button.replace("p-2", "p-3"))]);
    expect(shared.browserRequirements).toContainEqual(expect.objectContaining({ viewports: ["desktop", "mobile"] }));
  });
  it("a payment handler in an otherwise ordinary component escalates money", () => {
    const p = plan([changed("src/components/quick-entry/QuickEntryComposer.tsx", button, button.replace("openDialog", "savePayment"))]);
    expect(p.profiles).toContain("money-auth");
    expect(p.gateIds).toEqual(expect.arrayContaining(["reconcile-money", "reconcile-money-v2"]));
  });
  it("comments naming payment do not create or remove financial evidence", () => {
    const p = plan([changed("src/components/quick-entry/QuickEntryComposer.tsx", button, `// savePayment()\n${button.replace("Mở", "Mở nhanh")}`)]);
    expect(p.profiles).toContain("cosmetic-ui");
    expect(p.profiles).not.toContain("money-auth");
  });
  it("unknown files, policy changes and explicit full select full active, never deferred", () => {
    for (const changes of [[changed("unmapped/opaque.xyz", "a", "b")], [changed("tooling/risk-map.json", "{}", "{}")]]) {
      const p = plan(changes);
      expect(p.fullFallback).toBe(true);
      expect(p.gateIds).toContain("app-build");
      expect(p.gateIds).toContain("check-copilot-forbidden-actions");
      expect(p.gateIds).not.toContain("check-copilot-golden-eval");
      expect(p.deferred.length).toBeGreaterThan(0);
    }
    expect(plan([changed("docs/README.md", "a", "b")], { full: true }).fullFallback).toBe(true);
  });
  it("renaming a sensitive file into docs keeps the old path obligations", () => {
    const p = plan([changed("docs/archive/invoices.ts", "old", "new", { status: "R100", oldPath: "src/hooks/useInvoices.ts" })]);
    expect(p.gateIds).toEqual(expect.arrayContaining(["reconcile-money", "reconcile-money-v2"]));
  });
  it("schema and auth combine duties and require live evidence", () => {
    const p = plan([changed("supabase/migrations/202610060001_policy.sql", "", "CREATE POLICY safe ON public.rooms USING (organization_id = auth.uid());", { status: "A" })]);
    expect(p.profiles).toEqual(expect.arrayContaining(["schema", "money-auth"]));
    expect(p.gateIds).toEqual(expect.arrayContaining(["check-migration-provenance", "test-cross-tenant"]));
    expect(p.generatorIds).toContain("gen-supabase-types");
  });
  it("deferred tests are never selected while shared migration tests stay active", () => {
    const p = plan([changed("tooling/test-matrix.json", "a", "b")], { testFiles: ["src/copilot/__tests__/systemPromptVi.test.ts", "src/lib/__tests__/copilotSafetyMigration.test.ts"] });
    const files = p.suiteSelections.flatMap((s) => s.files);
    expect(files).toContain("src/lib/__tests__/copilotSafetyMigration.test.ts");
    expect(files).not.toContain("src/copilot/__tests__/systemPromptVi.test.ts");
  });
  it("full core scope does not steal a Node 22 package workflow", () => {
    const p = plan([changed("tooling/risk-map.json", "{}", "{}")], { testFiles: ["infra/network-center-worker/src/foo.test.ts", "supabase/functions/network-watchdog/index.test.ts"] });
    expect(p.requiredExternalWorkflows).toEqual([]);
    expect(p.unavailable).toEqual([]);
  });
  it("direct external package changes explicitly require its original workflow", () => {
    const p = plan([changed("infra/network-center-worker/src/main.ts", "a", "b")], { testFiles: ["infra/network-center-worker/src/foo.test.ts"] });
    expect(p.requiredExternalWorkflows).toContainEqual(expect.objectContaining({ workflow: ".github/workflows/network-center-validation.yml", suiteIds: ["network-center-worker"] }));
    expect(p.gateIds).not.toContain("suite:network-center-worker");
    expect(p.unavailable).toEqual([]);
  });
});

const repoRoot = new URL("../../", import.meta.url);
const gitRepo = (args) => execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
function historicalChanges(sha) {
  return gitRepo(["diff", "--name-only", `${sha}^`, sha]).trim().split(/\r?\n/).map((path) => changed(path, gitRepo(["show", `${sha}^:${path}`]), gitRepo(["show", `${sha}:${path}`])));
}
describe("real historical changes", () => {
  it("fd1ac609 changes Lucide glyphs only, not route or permission", () => {
    for (const path of ["src/components/layout/Sidebar.tsx", "src/pages/home/launcherTiles.ts"]) {
      const c = changed(path, gitRepo(["show", `fd1ac609^:${path}`]), gitRepo(["show", `fd1ac609:${path}`]));
      expect(isCosmeticChange(c), path).toBe(true);
      const p = plan([c]);
      expect(p.profiles).toContain("cosmetic-ui");
      expect(p.fullFallback).toBe(false);
      expect(p.gateIds).not.toContain("reconcile-money");
    }
  });
  it("the complete 872ec823 commit runs only offline demo, docs and secret checks", () => {
    const changes = historicalChanges("872ec823");
    expect(changes.map((c) => c.path)).toEqual([".e2e-fleet/specs/personal-finance-demo.spec.ts", "docs/prototypes/personal-finance.md", "public/demos/personal-finance/app.js", "public/demos/personal-finance/styles.css"]);
    const p = plan(changes, {
      testFiles: [".e2e-fleet/specs/personal-finance-demo.spec.ts", "src/hooks/quick-entry/__tests__/useQuickEntrySave.test.ts"],
    });
    expect(p.profiles).toContain("ui-behavior");
    expect(p.profiles).not.toContain("money-auth");
    expect(p.fullFallback).toBe(false);
    expect(p.suiteSelections.flatMap((s) => s.files)).toEqual([".e2e-fleet/specs/personal-finance-demo.spec.ts"]);
    expect(p.gateIds).toContain("suite:e2e-personal-finance-demo");
    expect(p.gateIds).toEqual(["check-baseline-doc", "check-doc-counts", "check-docs", "generate-docs-views", "secret-scan", "suite:e2e-personal-finance-demo"]);
    expect(p.unavailable).toEqual([]);
  });
  it("mixing the offline demo with a real payment handler keeps application and money gates", () => {
    const changes = [...historicalChanges("872ec823"), changed("src/components/quick-entry/QuickEntryComposer.tsx", button, button.replace("openDialog", "savePayment"))];
    const p = plan(changes, { testFiles: [".e2e-fleet/specs/personal-finance-demo.spec.ts", "src/hooks/quick-entry/__tests__/useQuickEntrySave.test.ts"] });
    expect(p.gateIds).toEqual(expect.arrayContaining(["app-build", "bundle-inventory", "check-ts-baseline", "reconcile-money", "reconcile-money-v2", "suite:e2e-personal-finance-demo"]));
  });
  it("mixing demo and a real cosmetic edit unions their scopes without the demo spec's app logic ratchets", () => {
    const changes = [...historicalChanges("872ec823"), changed("src/components/quick-entry/QuickEntryComposer.tsx", button, button.replace("p-2", "p-3"))];
    const p = plan(changes, { testFiles: [".e2e-fleet/specs/personal-finance-demo.spec.ts", "src/hooks/quick-entry/__tests__/useQuickEntrySave.test.ts"] });
    expect(p.gateIds).toEqual(expect.arrayContaining(["app-build", "bundle-inventory", "check-ts-baseline", "suite:e2e-personal-finance-demo", "suite:app-unit"]));
    expect(p.gateIds).not.toContain("check-strict-islands");
    expect(p.gateIds).not.toContain("check-route-guards");
    expect(p.gateIds).not.toContain("check-money-table-dml");
  });
  it("adding a real money RPC to an offline demo prevents the demo-only shortcut", () => {
    const path = "public/demos/personal-finance/app.js";
    const p = plan([changed(path, "function save() {}", "function save() { supabase.rpc('record_payment', { amount: 10 }); }")], { testFiles: [".e2e-fleet/specs/personal-finance-demo.spec.ts"] });
    expect(p.gateIds).toEqual(expect.arrayContaining(["reconcile-money", "reconcile-money-v2"]));
  });
});

const fixtures = [];
function gitFixture() {
  const root = mkdtempSync(join(tmpdir(), "ihome-gate-plan-")); fixtures.push(root);
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const put = (path, text) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), text); };
  git("init", "-q"); git("config", "user.name", "Gate fixture"); git("config", "user.email", "fixture@example.test"); git("config", "core.autocrlf", "false");
  put("docs/guide.md", "one");
  for (const file of ["tooling/risk-map.json", "tooling/test-matrix.json"]) put(file, readFileSync(new URL(`../../${file}`, import.meta.url), "utf8"));
  git("add", "docs/guide.md", "tooling/risk-map.json", "tooling/test-matrix.json"); git("commit", "-qm", "base");
  return { root, git, put };
}
afterEach(() => { for (const root of fixtures.splice(0)) rmSync(root, { recursive: true, force: true }); });
describe("Git snapshot selection", () => {
  it("CI compares executed bytes instead of rejecting a legacy mixed-EOL blob reported dirty by Git", () => {
    const { root, git, put } = gitFixture();
    const path = 'supabase/migrations/legacy.sql'; const bytes = 'select 1;\r\nselect 2;\n';
    put('.gitattributes', '*.sql text eol=lf\n'); git('add', '.gitattributes');
    const object = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: root, input: bytes, encoding: 'utf8' }).trim();
    git('update-index', '--add', '--cacheinfo', '100644', object, path); put(path, bytes); git('commit', '-qm', 'legacy');
    expect(git('diff', '--name-only')).toContain(path);
    expect(planFromGit({ root, mode: 'commit', base: 'HEAD^', environment: 'ci' }).executionMismatches).toEqual([]);
    put(path, bytes + 'select 3;\n');
    expect(planFromGit({ root, mode: 'commit', base: 'HEAD^', environment: 'ci' }).executionMismatches).toContain(path);
  });
  it("binds external job display names to the workflow in the selected snapshot", () => {
    const { root, git, put } = gitFixture();
    put(".github/workflows/network-center-validation.yml", "jobs:\n  validate:\n    name: Verifiers, tests, build\n  worker-powershell-windows:\n    name: Worker PowerShell suites (Windows)\n");
    put("infra/network-center-worker/sample.test.ts", "test('fixture', () => {});");
    git("add", ".github/workflows/network-center-validation.yml", "infra/network-center-worker/sample.test.ts");
    const obligation = planFromGit({ root, mode: "staged" }).requiredExternalWorkflows[0];
    expect(obligation.jobIds).toEqual(["validate", "worker-powershell-windows"]);
    expect(obligation.jobs).toEqual(["Verifiers, tests, build", "Worker PowerShell suites (Windows)"]);
  });
  it("staged reads index bytes; unstaged payment and untracked files cannot masquerade as staged", () => {
    const { root, git, put } = gitFixture();
    put("docs/guide.md", "staged"); git("add", "docs/guide.md"); put("docs/guide.md", "unstaged"); put("other.txt", "untracked");
    const p = planFromGit({ root, mode: "staged" });
    expect(p.changedPaths).toEqual(["docs/guide.md"]);
    expect(p.snapshot.source).toBe("index");
    expect(p.executionMismatches).toContain("docs/guide.md");
    expect(p.profiles).toEqual(["docs-only"]);
  });
  it("explicit push before/after includes every commit, not only HEAD~1", () => {
    const { root, git, put } = gitFixture(); const base = git("rev-parse", "HEAD");
    put("src/hooks/useInvoices.ts", "export const savePayment = () => 1;"); git("add", "src/hooks/useInvoices.ts"); git("commit", "-qm", "money");
    put("docs/guide.md", "two"); git("add", "docs/guide.md"); git("commit", "-qm", "docs");
    const p = planFromGit({ root, mode: "commit", base, head: "HEAD", environment: "ci" });
    expect(p.changedPaths).toEqual(expect.arrayContaining(["src/hooks/useInvoices.ts", "docs/guide.md"]));
    expect(p.profiles).toContain("money-auth");
  });
  it("keeps each file content with its own path across delete, rename, add, empty and Unicode names", () => {
    const { root, git, put } = gitFixture(); const dir = "src/hooks";
    // Both versions of this file name a payment action and it has a neighbour on each side, so an off-by-one read
    // in either direction flags another path.
    const money = `${dir}/Ảnh phiếu thu.ts`; const after = `${dir}/Ổ khoá.ts`;
    put(`${dir}/a-xoa.ts`, "export const a = 1;\n"); put(`${dir}/b-rong.ts`, "");
    put(`${dir}/c-cu.ts`, "export const c = 1;\nexport const d = 2;\nexport const e = 3;\n");
    put(money, "export const savePayment = () => 1;"); put(after, "export const b = 1;");
    git("add", dir); git("commit", "-qm", "before"); const base = git("rev-parse", "HEAD");
    git("rm", "-q", `${dir}/a-xoa.ts`); git("mv", `${dir}/c-cu.ts`, `${dir}/c-moi.ts`);
    put(`${dir}/b-rong.ts`, "export const g = 1;\n"); put(`${dir}/d-them.ts`, "export const f = 1;\n");
    put(money, "export const cancelInvoice = () => 1;"); put(after, "export const b = 2;");
    git("add", dir); git("commit", "-qm", "after");
    const p = planFromGit({ root, mode: "commit", base });
    expect(p.changedPaths).toHaveLength(7);
    expect(p.reasons.filter((r) => r.profile === "money-auth").map((r) => r.path)).toEqual([money]);
  });
  it("missing base falls back full; an invalid explicit base does not become empty safe diff", () => {
    const { root } = gitFixture();
    expect(planFromGit({ root, mode: "commit" }).fullFallback).toBe(true);
    expect(() => planFromGit({ root, mode: "commit", base: "missing-ref" })).toThrow();
  });
  it("deleting scope policy fails closed instead of using working-copy defaults", () => {
    const { root, git } = gitFixture(); git("rm", "tooling/risk-map.json");
    expect(() => planFromGit({ root, mode: "staged" })).toThrow(/policy/i);
  });
  it("untracked executable inputs are reported as different executed bytes", () => {
    const { root, put, git } = gitFixture(); put("docs/guide.md", "two"); git("add", "docs/guide.md");
    put("scripts/surprise.mjs", "export const surprise = 1;");
    expect(planFromGit({ root, mode: "staged" }).executionMismatches).toContain("scripts/surprise.mjs");
  });
});
