import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,test} from 'vitest';
import {officialResult} from '../e2e-fleet-bien-nhan.mjs';
import {createLocalE2eReceipt,TEST_SUPABASE_REF,VOUCHER_DETAIL_SPEC,VOUCHER_JWT_CASES} from '../lib/gate-e2e-local-evidence.mjs';

let directory;
afterEach(()=>{if(directory) rmSync(directory,{recursive:true,force:true});});
test('voucher receipt requires terminal fixture result, exact files and JWT suite',()=>{
  const dir=mkdtempSync(join(tmpdir(),'voucher-browser-receipt-'));
  directory=dir;
  const suite='voucher-detail-read-test', sha='a'.repeat(40);
  const run={suite,files:[VOUCHER_DETAIL_SPEC]}, name=randomUUID()+'.json';
  const terminal=join(dir,suite+'-finished.json');
  const summary={suite,testedSha:sha,targetOrigin:'http://127.0.0.1:5197',targetSupabaseRef:TEST_SUPABASE_REF,
    jwtCases:VOUCHER_JWT_CASES,reports:[name]};
  writeFileSync(join(dir,name),JSON.stringify({config:{version:'fixture'},errors:[],suites:[{specs:[
    {file:'voucher-detail-read-scope.spec.ts',tests:[{status:'expected',results:[{status:'passed'}]}]},
  ]}]}));
  writeFileSync(join(dir,'voucher-jwt.md'),'private JWT fixture report');
  assert.throws(()=>officialResult(dir,run,sha));
  writeFileSync(terminal,JSON.stringify({...summary,jwtCases:0}));
  assert.throws(()=>officialResult(dir,run,sha));
  writeFileSync(terminal,JSON.stringify({...summary,targetSupabaseRef:'unverified'}));
  assert.throws(()=>officialResult(dir,run,sha));
  writeFileSync(terminal,JSON.stringify(summary));
  assert.throws(()=>officialResult(dir,{...run,files:['.e2e-fleet/specs/other.spec.ts']},sha));
  const result=officialResult(dir,run,sha);
  assert.equal(result.jwtCases,VOUCHER_JWT_CASES);
  assert.deepEqual(result.specs.map(s=>[s.file,s.tests,s.passed]),[[VOUCHER_DETAIL_SPEC,1,1]]);
  assert.match(result.reportSha256,/^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(result),/private JWT fixture report/);
});

test('confirmed JWT failure records red for the required voucher spec with zero browser cases',()=>{
  const dir=mkdtempSync(join(tmpdir(),'voucher-jwt-failed-'));
  directory=dir;
  const suite='voucher-detail-read-test', sha='b'.repeat(40), run={suite,files:[VOUCHER_DETAIL_SPEC]};
  writeFileSync(join(dir,suite+'-finished.json'),JSON.stringify({suite,testedSha:sha,targetOrigin:'http://127.0.0.1:5197',
    targetSupabaseRef:TEST_SUPABASE_REF,jwtCases:VOUCHER_JWT_CASES-1,jwtFailed:1,reports:[]}));
  writeFileSync(join(dir,'voucher-jwt.md'),'private failed authorization case');
  const result=officialResult(dir,run,sha);
  const receipt=createLocalE2eReceipt({...result,suiteId:suite,actor:{gitUser:'fixture',agent:'codex'},commit:sha,runOk:false});
  assert.equal(receipt.status,'failed');
  assert.deepEqual(receipt.specs,[{file:VOUCHER_DETAIL_SPEC,tests:0,passed:0,failed:0,skipped:0,flaky:0}]);
});
