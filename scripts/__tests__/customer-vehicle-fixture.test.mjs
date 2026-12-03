import { beforeAll, beforeEach, afterAll, describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { customerVehicleScope, archiveCustomerVehicleSql, readCustomerVehicleJournal } from '../test-env/customer-vehicle-fixture.mjs';
import { saveIncompleteBrowserFixture } from '../lib/ci-live-browser-recovery.mjs';

describe('reconcile the customer and vehicle independently of HTTP responses', () => {
  const db = new PGlite();
  afterAll(()=>db.close());
  const scope = customerVehicleScope(randomUUID(),randomUUID());
  const customerId = randomUUID();
  const vehicleId = randomUUID();
  beforeAll(()=>db.exec(`CREATE TABLE customers(id uuid PRIMARY KEY,organization_id uuid,user_id uuid,full_name text,phone text,status_v2 text,deleted_at timestamptz);
    CREATE TABLE vehicles(id uuid PRIMARY KEY,customer_id uuid REFERENCES customers,organization_id uuid,user_id uuid,license_plate text,vehicle_name text,color text,vehicle_type text,deleted_at timestamptz);
    CREATE TABLE contract_customers(customer_id uuid);
    CREATE FUNCTION public.soft_delete_customer(p_id uuid) RETURNS void LANGUAGE sql AS $$
      UPDATE customers SET deleted_at=now() WHERE id=p_id AND current_setting('request.jwt.claim.sub')::uuid=user_id;
    $$;`));
  beforeEach(()=>db.exec('TRUNCATE contract_customers, vehicles, customers'));
  const current = async () => (await db.query(`SELECT EXISTS(SELECT FROM customers WHERE deleted_at IS NULL) AS customer,
    EXISTS(SELECT FROM vehicles WHERE deleted_at IS NULL) AS vehicle`)).rows[0];
  const cleanup = sent=>db.exec(archiveCustomerVehicleSql(scope,customerId,sent));
  const rejected = async (fn,pattern) => { await assert.rejects(fn,pattern); await db.exec('ROLLBACK'); };
  const seedCustomer=()=>db.query('INSERT INTO customers VALUES ($1,$2,$3,$4,$5,\'WALK_IN\',NULL)',
    [customerId,scope.organizationId,scope.ownerId,scope.name,scope.phone]);
  const seedVehicle=()=>db.query('INSERT INTO vehicles VALUES ($1,$2,$3,$4,$5,\'SH Mode\',\'Nâu\',\'MOTORBIKE\',NULL)',
    [vehicleId,customerId,scope.organizationId,scope.ownerId,scope.plate]);
  it('an unconfirmed customer insert that is not visible yet remains pending',async()=>{
    await rejected(()=>cleanup(false),/no rows/);
  });
  it('a known committed customer can be retired if no vehicle POST was sent',async()=>{
    await seedCustomer();
    await cleanup(false); assert.deepEqual(await current(),{customer:false,vehicle:false});
  });
  it('a vehicle whose request was sent but whose outcome is not visible keeps the customer alive',async()=>{
    await seedCustomer();
    await rejected(()=>cleanup(true),/no rows/); assert.deepEqual(await current(),{customer:true,vehicle:false});
  });
  it('rejects unjournaled vehicles, wrong actor and an unrelated contract without archiving rows',async()=>{
    await seedCustomer(); await seedVehicle();
    await rejected(()=>cleanup(false),/Unjournaled/);
    await db.query('UPDATE vehicles SET user_id=$1',[randomUUID()]);
    await rejected(()=>cleanup(true),/vehicle scope/);
    await db.query('UPDATE vehicles SET user_id=$1',[scope.ownerId]);
    await db.query('INSERT INTO contract_customers VALUES ($1)',[customerId]);
    await rejected(()=>cleanup(true),/linked contract/);
    await db.exec('DELETE FROM contract_customers');
    assert.deepEqual(await current(),{customer:true,vehicle:true});
  });
  it('archives after the committed POST loses its connection or returns HTTP 502',async()=>{
    await seedCustomer(); await seedVehicle();
    const server=createServer(async(request,response)=>{
      await db.exec('BEGIN; UPDATE customers SET deleted_at=NULL; UPDATE vehicles SET deleted_at=NULL; COMMIT;');
      if (request.url==='/lost') return response.destroy();
      response.writeHead(502); response.end();
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    try {
      const origin='http://127.0.0.1:'+server.address().port;
      for(const outcome of ['lost','gateway']) {
        const response=fetch(origin+'/'+outcome,{method:'POST'});
        if(outcome==='lost') await assert.rejects(response,/fetch failed/);
        else assert.equal((await response).status,502);
        assert.deepEqual(await current(),{customer:true,vehicle:true});
        await cleanup(true);
        assert.deepEqual(await current(),{customer:false,vehicle:false});
      }
      await cleanup(true); assert.deepEqual(await current(),{customer:false,vehicle:false});
    } finally { await new Promise(resolve=>server.close(resolve)); }
  });
});

it('journal recovers only owned IDs before POST, including when the browser exits',async ({onTestFinished})=>{
  const dir=await mkdtemp(join(tmpdir(),'customer-vehicle-'));
  onTestFinished(()=>rm(dir,{recursive:true,force:true}));
  const scope=customerVehicleScope(randomUUID(),randomUUID());
  const customerId=randomUUID();
  await writeFile(join(dir,'scope.json'),JSON.stringify(scope));
  assert.deepEqual(readCustomerVehicleJournal(dir),{customerIds:[],vehicleCustomers:[]});
  await writeFile(join(dir,'vehicle.'+customerId),'');
  assert.throws(()=>readCustomerVehicleJournal(dir),/without a journaled customer/);
  await writeFile(join(dir,'customer.'+customerId),'');
  const record={kind:'customer-vehicle',project:'hzulujxgonszuleqticb',organizationId:scope.organizationId,
    ownerId:scope.ownerId,markerId:scope.marker,...readCustomerVehicleJournal(dir),password:'ignored',name:scope.name};
  await assert.rejects(saveIncompleteBrowserFixture({...record,organizationId:randomUUID()},dir),/organization/);
  const saved=join(dir,'recovery');
  await saveIncompleteBrowserFixture(record,saved);
  const [file]=await readdir(saved);
  const evidence=JSON.parse(await readFile(join(saved,file),'utf8'));
  assert.deepEqual(evidence,{schemaVersion:1,project:record.project,kind:record.kind,organizationId:scope.organizationId,
    ownerId:scope.ownerId,markerId:scope.marker,customerIds:[customerId],vehicleCustomers:[customerId]});
});
