import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveIncompleteBrowserFixture } from '../lib/ci-live-browser-recovery.mjs';
import { newVoucherReadFixture } from '../test-voucher-detail-read-authz.mjs';
import { withLiveBrowserFixtures } from '../ci-live-browser-fixtures.mjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// PostgreSQL is the external boundary. This double preserves session-level
// advisory ownership separately from the durable row, including abrupt loss.
const db = vi.hoisted(() => ({ sessions: [], owner: null, marker: null, signal: null, events: [] }));
vi.mock('../test-env/lib.mjs', async importOriginal => ({
  ...await importOriginal(),
  batBuocDichTest: async () => {},
  testEnvSignal: () => db.signal.signal,
  PhienPsql: class {
    constructor() { this.p = new EventEmitter(); this.closed = false; db.sessions.push(this); }
    async chay(sql) {
      if (this.closed) throw new Error('session closed');
      if (sql.includes('pg_try_advisory_lock')) {
        if (db.owner && db.owner !== this) return 'f';
        db.owner = this; db.events.push('lock'); return 't';
      }
      if (/CREATE TABLE|REVOKE/.test(sql)) return '';
      if (/SELECT token::text/.test(sql)) return db.marker ?? '';
      if (/INSERT INTO test_env.active_run/.test(sql)) {
        if (db.owner !== this || db.marker) throw new Error('duplicate or unlocked marker');
        db.marker = sql.match(/'([a-f0-9-]{36})'/)[1]; db.events.push('mark'); db.afterMark?.(); return db.marker;
      }
      if (/DELETE FROM test_env.active_run/.test(sql)) {
        if (db.owner !== this) throw new Error('unlocked delete');
        if (!sql.includes(db.marker)) return '';
        const old = db.marker; db.marker = null; db.events.push('clear'); db.afterClear?.(); return old;
      }
      if (sql === 'SELECT 1;') return '1';
      throw new Error(`Unexpected SQL: ${sql}`);
    }
    lose() { this.closed = true; if (db.owner === this) db.owner = null; this.p.emit('exit', 1); }
    async dong() { if (db.owner === this) db.owner = null; this.closed = true; db.events.push('unlock'); }
  },
}));
import { assertTestLease, markTestCleanupRequired, withTestCleanup, withTestLock } from '../test-env/lock.mjs';

const context = { cred: {}, test: 'guarded-test-db' };
beforeEach(() => Object.assign(db, { sessions: [], owner: null, marker: null, signal: new AbortController(), events: [], afterMark: null, afterClear: null }));

describe('TEST durable run ownership', () => {
  it('runs cleanup SQL on the held connection and revokes access on return', async () => {
    let useAfterCleanup;
    await withTestLock(context, async lease => {
      markTestCleanupRequired(lease, context.test);
      await withTestCleanup(lease, context.test, async (_, runSql) => {
        useAfterCleanup = runSql;
        expect(await runSql('SELECT 1;')).toBe('1');
        expect(db.sessions).toHaveLength(1);
        expect(db.owner).toBe(db.sessions[0]);
      });
      await expect(useAfterCleanup('SELECT 1;')).rejects.toThrow();
    });
  });

  it('cannot enter work if interrupted while persisting the token', async () => {
    db.afterMark = () => db.signal.abort(new Error('SIGINT at claim'));
    let entered = false;
    await expect(withTestLock(context, async () => { entered = true; })).rejects.toThrow('SIGINT at claim');
    expect(entered).toBe(false); expect(db.marker).toBeNull();
  });

  it('cannot certify success if interrupted while releasing its token', async () => {
    db.afterClear = () => db.signal.abort(new Error('SIGINT at release'));
    await expect(withTestLock(context, async () => 'PASS')).rejects.toThrow('SIGINT at release');
    expect(db.marker).toBeNull();
  });

  it('waits for the previous owner before running work once', async () => {
    db.owner = {};
    const work = vi.fn();
    const timer = setTimeout(() => { db.owner = null; }, 5);
    try {
      await withTestLock(context, work, {waitForLockMs: 50});
      expect(work).toHaveBeenCalledOnce();
      expect(db.marker).toBeNull();
    } finally { clearTimeout(timer); }
  });

  it('cancels an advisory wait without entering work or claiming a marker', async () => {
    const previous = {};
    db.owner = previous;
    const work = vi.fn();
    const pending = withTestLock(context, work, {waitForLockMs: 60_000});
    const timer = setTimeout(() => db.signal.abort(new Error('stop')), 5);
    try {
      await expect(pending).rejects.toThrow(/abort|stop/i);
      expect(work).not.toHaveBeenCalled();
      expect(db.owner).toBe(previous);
      expect(db.marker).toBeNull();
    } finally { clearTimeout(timer); }
  });

  it('leaves a busy owner and an abandoned marker untouched when waiting is enabled', async () => {
    db.owner = {};
    const work = vi.fn();
    await expect(withTestLock(context, work, {waitForLockMs: 10})).rejects.toThrow(/lượt khác/);
    db.owner = null;
    const abandoned = randomUUID();
    db.marker = abandoned;
    await expect(withTestLock(context, work, {waitForLockMs: 50})).rejects.toThrow(/chưa dọn/);
    expect(db.marker).toBe(abandoned);
    expect(work).not.toHaveBeenCalled();
  });

  it('busy advisory lock prevents entry and closes the rejected connection', async () => {
    db.owner = {};
    let entered = false;
    await expect(withTestLock(context, async () => { entered = true; })).rejects.toThrow(/TEST/);
    expect(entered).toBe(false); expect(db.sessions[0].closed).toBe(true); expect(db.marker).toBeNull();
  });

  it('rejects forged, released and wrong-database capabilities', async () => {
    await expect(assertTestLease({}, context.test)).rejects.toThrow();
    let held;
    await withTestLock(context, async lease => {
      held = lease; await assertTestLease(lease, context.test);
      await expect(assertTestLease(lease, 'wrong-db')).rejects.toThrow();
    });
    await expect(assertTestLease(held, context.test)).rejects.toThrow();
  });

  it('blocks a second runner after advisory session loss while an old write is outstanding', async () => {
    let wrote = false;
    await expect(withTestLock(context, async lease => {
      markTestCleanupRequired(lease, context.test);
      db.sessions[0].lose();
      expect(lease.signal.aborted).toBe(true);
      await expect(assertTestLease(lease, context.test)).rejects.toThrow();
      await expect(withTestLock(context, async () => { wrote = true; })).rejects.toThrow(/active_run|chưa dọn/i);
      expect(wrote).toBe(false);
      // The old HTTP operation may finish here. Its durable marker must remain.
      db.events.push('write-settled');
    })).rejects.toThrow('Mất phiên giữ khoá TEST');
    expect(db.marker).toMatch(/^[a-f0-9-]{36}$/);
  });

  it('reacquires only its token and completes cleanup before deleting marker and unlocking', async () => {
    await expect(withTestLock(context, async lease => {
      markTestCleanupRequired(lease, context.test);
      db.sessions[0].lose();
      await withTestCleanup(lease, context.test, async cleanupLease => {
        expect(cleanupLease.signal.aborted).toBe(false);
        await assertTestLease(cleanupLease, context.test);
        expect(db.owner).not.toBeNull(); expect(db.marker).not.toBeNull();
        await Promise.resolve(); db.events.push('cleanup');
      });
    })).rejects.toThrow('Mất phiên giữ khoá TEST');
    expect(db.marker).toBeNull();
    expect(db.events.slice(-3)).toEqual(['cleanup', 'clear', 'unlock']);
    await withTestLock(context, async () => {});
  });

  it('retains a failed cleanup marker even when the caller catches its error', async () => {
    await expect(withTestLock(context, async lease => {
      markTestCleanupRequired(lease, context.test);
      try { await withTestCleanup(lease, context.test, async () => { throw new Error('cleanup failed'); }); }
      catch { /* reporter collects the failure */ }
    })).rejects.toThrow(/cleanup|dọn/i);
    expect(db.marker).not.toBeNull();
    let entered = false;
    await expect(withTestLock(context, async () => { entered = true; })).rejects.toThrow();
    expect(entered).toBe(false);
  });

  it('recovers the four disposable voucher identities only in DEMO', async () => {
    const dir = await mkdtemp(join(tmpdir(),'voucher-recovery-'));
    const prefix='demo.ci-fleet-'+randomUUID()+'-';
    const users=['chunha','ketoan','quanly','quanly2'].map(role=>[prefix+role+'@example.invalid',randomUUID()]);
    const record={kind:'demo-actors',project:'hzulujxgonszuleqticb',organizationId:'dddd0000-0000-4000-8000-000000000001',users};
    try {
      await saveIncompleteBrowserFixture(record,dir);
      const files=await readdir(dir);
      expect(JSON.parse(await readFile(join(dir,files[0]),'utf8')).users).toEqual(users.map(([email,userId])=>({email,userId})));
      for(const bad of [{organizationId:randomUUID()},{users:[[prefix+'deposit_maker@example.invalid',null]]},
        {users:[['demo.ci-fleet-'+'-'.repeat(36)+'-quanly@example.invalid',null]]}]) {
        await expect(saveIncompleteBrowserFixture({...record,...bad},dir)).rejects.toThrow('Unexpected synthetic fixture identity');
      }
      expect(await readdir(dir)).toEqual(files);
    } finally { await rm(dir,{recursive:true,force:true}); }
  });

  it('keeps only whitelisted ownership of unfinished fixtures and retains their TEST lock', async () => {
    const output = await mkdtemp(join(tmpdir(),'test-lock-recovery-'));
    const organizationId = '04ee6c99-7395-484b-b72f-3ef0f574dd15';
    const templateId = 'e24ff303-c1a4-4e54-9cbc-66ed09ebdfde';
    const ownerId = 'e9043207-d170-4fea-b3ef-dca3b719bdda';
    const email = 'task8-'+organizationId+'-owner@example.invalid';
    const manager = 'task8-'+organizationId+'-manager@example.invalid';
    const marker = 'task8-'+organizationId;
    const templatePath = ownerId+'/'+marker+'/'+templateId+'.docx';
    const descriptor = () => ({kind:'rent-support',project:'hzulujxgonszuleqticb',organizationId,templateId,
      users:[[email,ownerId],[manager,null]],password:'fake-password',authorization:'fake-token',templatePath});
    const saveIncompleteFixture = vi.fn(record=>saveIncompleteBrowserFixture(record,output));
    try {
      await expect(withTestLock(context, async lease => {
        const completed=Symbol('completed'), unfinished=Symbol('unfinished');
        markTestCleanupRequired(lease,context.test,completed,()=>{throw new Error('completed owner reported');});
        markTestCleanupRequired(lease,context.test,unfinished,descriptor);
        await withTestCleanup(lease,context.test,async()=>{},completed);
        await withTestCleanup(lease,context.test,async()=>{throw new Error('cleanup interrupted');},unfinished);
      },{saveIncompleteFixture})).rejects.toThrow('Chưa xác minh dọn TEST');
      expect(saveIncompleteFixture).toHaveBeenCalledTimes(1);
      const files=await readdir(output);
      expect(files).toHaveLength(1);
      const record=JSON.parse(await readFile(join(output,files[0]),'utf8'));
      expect(record).toEqual({schemaVersion:1,kind:'rent-support',project:'hzulujxgonszuleqticb',
        organizationId,templateId,marker,templatePath,users:[{email,userId:ownerId},{email:manager,userId:null}]});
      expect(db.marker).not.toBeNull();
      await expect(saveIncompleteBrowserFixture({...descriptor(),users:[['shared@company.test',null]]},output))
        .rejects.toThrow('Unexpected synthetic fixture identity');
      await expect(saveIncompleteBrowserFixture({...descriptor(),templateId:'fake-token'},output))
        .rejects.toThrow('Invalid TEST fixture identifier');
      await expect(saveIncompleteBrowserFixture({...descriptor(),templatePath:'secret/path'},output))
        .rejects.toThrow('Invalid TEST fixture storage path');
      expect(await readdir(output)).toEqual(files);
    } finally { await rm(output,{recursive:true,force:true}); }
  });

  it('emits no recovery record when the test fails after verified cleanup', async () => {
    const saveIncompleteFixture=vi.fn();
    await expect(withTestLock(context,async lease=>{
      markTestCleanupRequired(lease,context.test,undefined,()=>({kind:'rent-support'}));
      await withTestCleanup(lease,context.test,async()=>{});
      throw new Error('assertion failed');
    },{saveIncompleteFixture})).rejects.toThrow('assertion failed');
    expect(saveIncompleteFixture).not.toHaveBeenCalled();
    expect(db.marker).toBeNull();
  });

  it('refuses a report reader outside the current disposable TEST batch before setup', async () => {
    const project = 'hzulujxgonszuleqticb';
    const target = {...context, cred:{testRef:project}, url:'https://' + project + '.supabase.co'};
    const run = vi.fn();
    const batch = randomUUID();
    for (const other of ['staff@example.invalid','ci-fleet-' + randomUUID() + '-ketoan@example.invalid']) {
      const env = {
        FLEET_TARGET_ENV:'TEST', FLEET_EMAIL_CHUNHA:'ci-fleet-' + batch + '-chunha@example.invalid',
        FLEET_EMAIL_QUANLY:'ci-fleet-' + batch + '-quanly@example.invalid', FLEET_USER_ID_QUANLY:randomUUID(),
        FLEET_EMAIL_KETOAN:other, FLEET_USER_ID_KETOAN:randomUUID(),
      };
      await expect(withTestLock(target, lease => withLiveBrowserFixtures({
        context:target, lease, files:['.e2e-fleet/specs/business-performance.spec.ts'], env,
      }, run))).rejects.toThrow('Disposable TEST reader must belong to this batch');
      expect(db.marker).toBeNull();
    }
    expect(run).not.toHaveBeenCalled();
  });

  it('keeps reservation recovery IDs and the durable TEST marker when the browser exits before cleanup', async () => {
    const directory=await mkdtemp(join(tmpdir(),'reservation-lock-'));
    const project='hzulujxgonszuleqticb', organizationId='dddd0000-0000-4000-8000-000000000001';
    const roomId='de9843a7-5944-4352-a81a-38fe916bad53', markerId='e1c31175-5bbc-4628-9b15-bc3cf31121ea';
    const ownerId='3e11543f-037f-42be-ae1a-de90dfbc746e', target={...context,cred:{testRef:project}};
    const recovery=join(directory,'recover');
    try {
      await expect(withTestLock(target,lease=>withLiveBrowserFixtures({context:target,lease,directory,
        files:['.e2e-fleet/specs/reservation-contract-recovery.spec.ts'],
        env:{FLEET_TARGET_ENV:'TEST',FLEET_USER_ID_CHUNHA:ownerId}},async (_files,env)=>{
        expect(env.FLEET_RESERVATION_OWNER_ID).toBe(ownerId);
        await writeFile(join(env.FLEET_RESERVATION_JOURNAL,roomId+'.'+markerId),ownerId);
        throw new Error('interrupted browser');
      }),{saveIncompleteFixture:entry=>saveIncompleteBrowserFixture(entry,recovery)})).rejects.toThrow('Chưa xác minh dọn TEST');
      expect(db.marker).not.toBeNull();
      const [file]=await readdir(recovery);
      const record=JSON.parse(await readFile(join(recovery,file),'utf8'));
      expect(record).toEqual({schemaVersion:1,project,organizationId,kind:'reservation-settlement',ownerId,rooms:[{roomId,markerId}]});
      await expect(saveIncompleteBrowserFixture({...record,rooms:[{roomId:'unsafe',markerId}]},recovery)).rejects.toThrow();
      await expect(saveIncompleteBrowserFixture({...record,organizationId:roomId},recovery)).rejects.toThrow();
      expect(await readdir(recovery)).toEqual([file]);
    } finally {await rm(directory,{recursive:true,force:true});}
  });

  it('preallocates voucher ownership before auth returns and keeps existing voucher data out of the recovery file', async () => {
    const directory=await mkdtemp(join(tmpdir(),'voucher-read-recovery-'));
    const project='hzulujxgonszuleqticb', org='04ee6c99-7395-484b-b72f-3ef0f574dd15';
    const existingOwner='8bf4a4c3-a4e5-4ea7-bc5f-2d357f93f861', actualActor='dbf59c4d-689c-4798-9e6b-23de148dbefe';
    try {
      const fixture=newVoucherReadFixture(project,org,existingOwner);
      expect(fixture.fixtureIds).toHaveLength(10);
      expect(new Set(fixture.fixtureIds).size).toBe(10);
      expect(fixture.describe(undefined).users).toEqual([[fixture.email,null]]);
      expect(fixture.describe(actualActor).users).toEqual([[fixture.email,actualActor]]);
      await saveIncompleteBrowserFixture({...fixture.describe(undefined),
        originalVoucher:{id:existingOwner,name:'historic detail'},authorization:'fake-jwt',setupSql:fixture.fees.setupSql},directory);
      const [file]=await readdir(directory);
      const record=JSON.parse(await readFile(join(directory,file),'utf8'));
      expect(record).toEqual({schemaVersion:1,kind:'voucher-read',project,organizationId:org,
        users:[{email:fixture.email,userId:null}],voucherIds:Object.values(fixture.fixtures),accountIds:fixture.accountIds,
        membershipId:fixture.membershipId,bindingId:fixture.bindingId,feeScopeId:fixture.fees.scope,
        feeBuildingIds:[fixture.fees.assigned,fixture.fees.other],feeOverrideIds:fixture.fees.permissionIds});
      expect(JSON.stringify(record)).not.toContain(existingOwner);
    } finally { await rm(directory,{recursive:true,force:true}); }
  });

  it('keeps only the identifiers needed to recover a disposable finance tenant', async () => {
    const directory=await mkdtemp(join(tmpdir(),'finance-fixture-recovery-'));
    const descriptor={kind:'contract-finance-org',project:'hzulujxgonszuleqticb',organizationId:randomUUID(),
      buildingId:randomUUID(),cashbookId:randomUUID(),ownerId:randomUUID(),makerId:randomUUID()};
    try {
      await expect(saveIncompleteBrowserFixture({...descriptor,project:'other-project'},directory)).rejects.toThrow('Unknown TEST fixture');
      await expect(saveIncompleteBrowserFixture({...descriptor,makerId:'invalid'},directory)).rejects.toThrow('Invalid TEST fixture identifier');
      await saveIncompleteBrowserFixture({...descriptor,password:'discard',access_token:'discard'},directory);
      const [file]=await readdir(directory);
      expect(JSON.parse(await readFile(join(directory,file),'utf8'))).toEqual({schemaVersion:1,...descriptor});
    } finally { await rm(directory,{recursive:true,force:true}); }
  });

  it('retiring CI actors preserves the durable lock when another fixture still needs cleanup', async () => {
    const actors = Symbol('CI actors');
    await expect(withTestLock(context, async lease => {
      markTestCleanupRequired(lease, context.test, actors);
      markTestCleanupRequired(lease, context.test);
      await expect(withTestCleanup(lease, context.test, async () => { throw new Error('fixture remains'); })).rejects.toThrow('fixture remains');
      await withTestCleanup(lease, context.test, async () => {}, actors);
    })).rejects.toThrow(/dọn/);
    expect(db.marker).not.toBeNull();
  });

  it('never cleans or deletes another owner token after session loss', async () => {
    let cleaned = false;
    await expect(withTestLock(context, async lease => {
      markTestCleanupRequired(lease, context.test); db.sessions[0].lose();
      db.marker = '00000000-0000-4000-8000-000000000099';
      await withTestCleanup(lease, context.test, async () => { cleaned = true; });
    })).rejects.toThrow(/token/i);
    expect(cleaned).toBe(false); expect(db.marker).toBe('00000000-0000-4000-8000-000000000099');
  });

  it('aborts future work on SIGINT but permits asynchronous cleanup under the held lock', async () => {
    await expect(withTestLock(context, async lease => {
      markTestCleanupRequired(lease, context.test);
      db.signal.abort(new Error('SIGINT'));
      await expect(assertTestLease(lease, context.test)).rejects.toThrow('SIGINT');
      await withTestCleanup(lease, context.test, async cleanupLease => {
        await assertTestLease(cleanupLease, context.test);
        await Promise.resolve(); db.events.push('cleanup');
      });
    })).rejects.toThrow('SIGINT');
    expect(db.marker).toBeNull(); expect(db.events.slice(-3)).toEqual(['cleanup', 'clear', 'unlock']);
  });

  it('validation failure before fixture writes releases marker without manual recovery', async () => {
    await expect(withTestLock(context, async () => { throw new Error('snapshot stale'); })).rejects.toThrow('snapshot stale');
    expect(db.marker).toBeNull();
    await withTestLock(context, async () => {});
  });
});
