import assert from 'node:assert/strict';
import {createHandler} from './index.ts';
import {JsonObject,sha256} from './http.ts';

const token='ab'.repeat(32);
const id='c'.repeat(64);
const deviceId='30000000-0000-4000-8000-000000000001';
const settings={version:1,enabled:true,applies:true,intervalMin:30,toleranceMin:10,windows:[['08:00','11:30']],skipSunday:true,offDates:[],tz:'Asia/Ho_Chi_Minh',serverNow:'2026-01-05T01:30:09.000Z'};
const device={batteryPct:64,charging:false,idle:false,powerSave:false,appVersion:'1.0.0',sdkInt:34,locationPermission:'always',batteryOptimizationIgnored:true};
const fresh={status:'fresh',lat:10,lng:106,accuracyM:12,provider:'fused',ageMs:800,mock:false};
const ping=(overrides:JsonObject={}):JsonObject=>({schemaVersion:1,event:'location.ping',id,deviceId,recordedAt:'2026-01-05T01:30:07Z',slotAt:'2026-01-05T01:30:00Z',settingsVersion:1,fix:fresh,reason:null,device,...overrides});
const pair=(overrides:JsonObject={}):JsonObject=>({schemaVersion:1,event:'device.pair',id,deviceId,recordedAt:'2026-01-05T01:00:00Z',pairCode:'ABCDEFGH23',device:{model:'Thu',sdkInt:34,appVersion:'1.0.0'},...overrides});
const state=(overrides:JsonObject={}):JsonObject=>({schemaVersion:1,event:'device.state',id,deviceId,recordedAt:'2026-01-05T01:00:00Z',device,...overrides});
const request=(payload:unknown,authorization=`Bearer ${token}`,key=id)=>new Request('https://example.test/ingest',{method:'POST',headers:{authorization,'content-type':'application/json','x-idempotency-key':key},body:JSON.stringify(payload)});
const receipt=(status='accepted')=>({status,externalId:id,acceptedAt:'2026-01-05T01:30:09.000+00:00',settings});
// Vector chung với test của app Android: một khối `diag` hợp lệ, JSON một dòng, đúng thứ tự khoá app ghi.
const DIAG_SAMPLE='{"v":1,"path":"service","end":"settled","alarmLateMs":1250,"startMs":310,"captureMs":8420,"awakeMs":9100,"procAgeMs":5400000,"screenOn":false,"bucket":10,"foreground":true,"lastKnownAgeMs":282000,"sources":{"fused":{"on":true,"n":3,"firstMs":2100,"bestM":18.5},"gps":{"on":true,"n":0,"firstMs":null,"bestM":null},"network":{"on":false,"n":0,"firstMs":null,"bestM":null}}}';
const diag=(overrides:JsonObject={}):JsonObject=>({...JSON.parse(DIAG_SAMPLE),...overrides});
const source=(overrides:JsonObject={}):JsonObject=>({on:true,n:3,firstMs:2100,bestM:18.5,...overrides});
const without=(input:JsonObject,key:string):JsonObject=>Object.fromEntries(Object.entries(input).filter(([k])=>k!==key));

Deno.test('dấu vị trí: chỉ gửi SHA-256 của bearer xuống SQL, trả biên nhận giờ Z',async()=>{
  let name='';let saved:JsonObject={};
  const handler=createHandler({rpc:async(n,args)=>{name=n;saved=args;return {data:receipt(),error:null};}});
  const response=await handler(request(ping()));
  assert.equal(response.status,201);
  assert.equal(name,'gps_checkin_ingest_v1');
  assert.equal(saved.p_digest,await sha256(token));
  assert.equal(JSON.stringify(saved).includes(token),false);
  assert.equal(saved.p_payload_hash,await sha256(JSON.stringify(ping())));
  const body=await response.json();
  assert.equal(body.ok,true);
  assert.equal(body.data.acceptedAt,'2026-01-05T01:30:09.000Z');
});

Deno.test('ghép nối: mã chỉ đi xuống SQL dưới dạng băm, không nằm trong sự kiện',async()=>{
  let name='';let saved:JsonObject={};
  const handler=createHandler({rpc:async(n,args)=>{name=n;saved=args;return {data:receipt('paired'),error:null};}});
  const response=await handler(request(pair()));
  assert.equal(response.status,201);
  assert.equal(name,'gps_checkin_pair_v1');
  assert.equal(saved.p_code_digest,await sha256('ABCDEFGH23'));
  assert.equal(saved.p_credential_digest,await sha256(token));
  assert.equal(JSON.stringify(saved).includes('ABCDEFGH23'),false);
});

Deno.test('mốc không có vị trí phải kèm lý do; có vị trí thì không được kèm lý do',async()=>{
  let calls=0;
  const handler=createHandler({rpc:async()=>{calls++;return {data:receipt('accepted'),error:null};}});
  assert.equal((await handler(request(ping({fix:{status:'none'},reason:'location_off'})))).status,201);
  assert.equal(calls,1);
  assert.equal((await handler(request(ping({fix:{status:'none'},reason:null})))).status,400);
  assert.equal((await handler(request(ping({reason:'timeout'})))).status,400);
  assert.equal(calls,1);
});

Deno.test('từ chối sai xác thực, sai hợp đồng trước khi chạm DB',async()=>{
  let calls=0;
  const handler=createHandler({rpc:async()=>{calls++;return {data:receipt(),error:null};}});
  for(const [payload,auth,key,status] of [
    [ping(),'',id,401],
    [ping(),'Bearer short',id,401],
    [ping(),`Bearer ${'A'.repeat(64)}`,id,401],
    [ping(),`Bearer ${token}`,'d'.repeat(64),400],
    [ping(),`Bearer ${token}`,'bad',400],
    [ping({organizationId:'forged'}),`Bearer ${token}`,id,400],
    [ping({recordedAt:'2026-02-30T01:02:03Z'}),`Bearer ${token}`,id,400],
    [ping({fix:{...fresh,lat:91}}),`Bearer ${token}`,id,400],
    [ping({fix:{...fresh,lng:'106'}}),`Bearer ${token}`,id,400],
    [ping({fix:{status:'lost'}}),`Bearer ${token}`,id,400],
    [ping({device:{...device,secret:'x'}}),`Bearer ${token}`,id,400],
    [ping({device:{...device,batteryPct:101}}),`Bearer ${token}`,id,400],
    [ping({device:{...device,constructor:'x'}}),`Bearer ${token}`,id,400],
    [ping({device:{...device,toString:'x'}}),`Bearer ${token}`,id,400],
    [ping({device:JSON.parse('{"__proto__":"x"}')}),`Bearer ${token}`,id,400],
    [ping({reason:'because'}),`Bearer ${token}`,id,400],
    [pair({pairCode:'abc'}),`Bearer ${token}`,id,400],
    [pair({pairCode:'IOIOIOIOIO'}),`Bearer ${token}`,id,400],
    [state({event:'device.unknown'}),`Bearer ${token}`,id,400],
  ] as const)assert.equal((await handler(request(payload,auth,key))).status,status,JSON.stringify(payload).slice(0,80));
  assert.equal(calls,0);
});

Deno.test('ánh xạ lỗi SQL sang mã HTTP',async()=>{
  for(const [code,status] of [['28000',401],['42501',403],['PT409',409],['PT429',429],['22023',400],['XX000',503]] as const){
    const handler=createHandler({rpc:async()=>({data:null,error:{code}})});
    assert.equal((await handler(request(ping()))).status,status);
  }
});

Deno.test('gọi RPC thật đúng schema public: PostgREST mặc định profile khác nên thiếu header là 503',async()=>{
  const realFetch=globalThis.fetch;
  let url='';let headers=new Headers();
  globalThis.fetch=(async(input:Request|URL|string,init?:RequestInit)=>{
    url=String(input);headers=new Headers(init?.headers);
    return new Response(JSON.stringify(receipt()),{status:200,headers:{'content-type':'application/json'}});
  }) as typeof fetch;
  try{
    const env:Record<string,string>={SUPABASE_URL:'https://x.supabase.test',SUPABASE_SERVICE_ROLE_KEY:'khoa-thu'};
    const response=await createHandler({env:(name)=>env[name]})(request(ping()));
    assert.equal(response.status,201);
    assert.equal(url,'https://x.supabase.test/rest/v1/rpc/gps_checkin_ingest_v1');
    assert.equal(headers.get('content-profile'),'public');
    assert.equal(headers.get('accept-profile'),'public');
    assert.equal(headers.get('authorization'),'Bearer khoa-thu');
  }finally{globalThis.fetch=realFetch;}
});

Deno.test('biên nhận DB sai dạng trả 502, không báo thành công giả',async()=>{
  for(const data of [null,{status:'accepted'},{...receipt(),externalId:'x'},{...receipt(),status:'weird'},{...receipt(),settings:null}]){
    const handler=createHandler({rpc:async()=>({data,error:null})});
    assert.equal((await handler(request(ping()))).status,502);
  }
});

Deno.test('chỉ nhận POST',async()=>{
  const handler=createHandler({rpc:async()=>({data:receipt(),error:null})});
  assert.equal((await handler(new Request('https://example.test/ingest',{method:'GET'}))).status,405);
  assert.equal((await handler(new Request('https://example.test/ingest',{method:'OPTIONS'}))).status,200);
});

Deno.test('dấu kèm chẩn đoán: `diag` xuống SQL nguyên vẹn, đứng cuối sự kiện và nằm trong chuỗi băm',async()=>{
  let saved:JsonObject={};
  const handler=createHandler({rpc:async(_name,args)=>{saved=args;return {data:receipt(),error:null};}});
  assert.equal(JSON.stringify(JSON.parse(DIAG_SAMPLE)),DIAG_SAMPLE);
  const response=await handler(request(ping({diag:diag()})));
  assert.equal(response.status,201);
  const event=saved.p_event as JsonObject;
  assert.deepEqual(event.diag,JSON.parse(DIAG_SAMPLE));
  assert.deepEqual(Object.keys(event),[...Object.keys(ping()),'diag']);
  assert.equal(saved.p_payload_hash,await sha256(JSON.stringify(ping({diag:diag()}))));

  // Dấu của app 1.0.0: sự kiện xuống SQL không mọc thêm khoá `diag`, chuỗi băm vẫn là chuỗi cũ.
  assert.equal((await handler(request(ping()))).status,201);
  assert.equal(Object.hasOwn(saved.p_event as JsonObject,'diag'),false);
  assert.equal(JSON.stringify(saved.p_event),JSON.stringify(ping()));
  assert.equal(saved.p_payload_hash,await sha256(JSON.stringify(ping())));
});

Deno.test('chẩn đoán ở biên hợp lệ: trống được thì nhận null, nguồn nào không có thì khỏi gửi',async()=>{
  let calls=0;
  const handler=createHandler({rpc:async()=>{calls++;return {data:receipt(),error:null};}});
  const valid:JsonObject[]=[
    diag({procAgeMs:null,lastKnownAgeMs:null,bucket:null,sources:{}}),
    diag({path:'direct',alarmLateMs:-86_400_000,startMs:0,captureMs:86_400_000,awakeMs:86_400_000,bucket:0}),
    diag({alarmLateMs:86_400_000,bucket:100,procAgeMs:0,lastKnownAgeMs:Number.MAX_SAFE_INTEGER}),
    diag({sources:{fused:source(),gps:source({n:0,firstMs:null,bestM:null}),network:source({on:false,n:100_000,firstMs:86_400_000,bestM:10_000_000}),passive:source({firstMs:0,bestM:0})}}),
    ...['good','settled','best','last_known','none','pre'].map(end=>diag({end})),
  ];
  for(const item of valid)assert.equal((await handler(request(ping({diag:item})))).status,201,JSON.stringify(item));
  assert.equal(calls,valid.length);
});

Deno.test('chẩn đoán sai hợp đồng bị từ chối trước khi chạm DB',async()=>{
  let calls=0;
  const handler=createHandler({rpc:async()=>{calls++;return {data:receipt(),error:null};}});
  const sources=(fused:unknown)=>diag({sources:{fused}});
  const invalid:unknown[]=[
    null,[],'x',1,{},
    without(diag(),'awakeMs'),
    without(diag(),'sources'),
    diag({note:'x'}),
    // Đủ 13 khoá nhưng một khoá bị thay bằng toạ độ.
    {...without(diag(),'bucket'),lat:10},
    diag({v:2}),diag({v:'1'}),
    diag({path:'worker'}),diag({path:null}),
    diag({end:'timeout'}),diag({end:1}),
    diag({alarmLateMs:86_400_001}),diag({alarmLateMs:-86_400_001}),diag({alarmLateMs:null}),
    diag({startMs:310.5}),diag({startMs:'310'}),
    diag({captureMs:-1}),
    diag({awakeMs:86_400_001}),
    diag({procAgeMs:-1}),diag({procAgeMs:1.5}),
    diag({lastKnownAgeMs:'282000'}),diag({lastKnownAgeMs:-1}),
    diag({bucket:101}),diag({bucket:-1}),diag({bucket:'active'}),
    diag({screenOn:'false'}),diag({screenOn:null}),
    diag({foreground:0}),
    diag({sources:null}),diag({sources:[]}),diag({sources:'fused'}),
    diag({sources:{wifi:source()}}),
    diag({sources:JSON.parse('{"__proto__":{"on":true,"n":0,"firstMs":null,"bestM":null}}')}),
    sources(null),sources([true,3,2100,18.5]),
    sources(without(source(),'bestM')),
    sources(source({lat:10})),
    sources(source({on:'true'})),
    sources(source({n:-1})),sources(source({n:100_001})),sources(source({n:1.5})),sources(source({n:null})),
    sources(source({firstMs:-1})),sources(source({firstMs:86_400_001})),sources(source({firstMs:'2100'})),
    sources(source({bestM:-0.1})),sources(source({bestM:10_000_000.5})),sources(source({bestM:'18.5'})),
  ];
  for(const item of invalid){
    const response=await handler(request(ping({diag:item})));
    assert.equal(response.status,400,JSON.stringify(item));
    assert.deepEqual(await response.json(),{error:'invalid_payload'});
  }
  assert.equal(calls,0);
});

// --- Nhật ký cuộc gọi (`call.log`) ---
const callId='e'.repeat(64);
const callEvent=(overrides:JsonObject={},call:JsonObject={}):JsonObject=>({schemaVersion:1,event:'call.log',id:callId,deviceId,recordedAt:'2026-01-05T01:30:07Z',
  call:{startedAt:'2026-01-05T01:20:00Z',type:'incoming',durationSec:42,number:'+84 901 234 567',...call},...overrides});
const callRequest=(payload:unknown)=>request(payload,`Bearer ${token}`,callId);
const callReceipt=(status='accepted')=>({status,externalId:callId,acceptedAt:'2026-01-05T01:30:09.000+00:00',settings:{...settings,callLog:{enabled:true}}});

Deno.test('nhật ký cuộc gọi: xuống hàm riêng, chỉ gửi SHA-256 của bearer, băm theo thứ tự khoá cố định',async()=>{
  let name='';let saved:JsonObject={};
  const handler=createHandler({rpc:async(n,args)=>{name=n;saved=args;return {data:callReceipt(),error:null};}});
  const response=await handler(callRequest(callEvent()));
  assert.equal(response.status,201);
  assert.equal(name,'staff_call_log_ingest_v1');
  assert.equal(saved.p_digest,await sha256(token));
  assert.equal(JSON.stringify(saved).includes(token),false);
  assert.deepEqual(Object.keys(saved).sort(),['p_digest','p_event','p_payload_hash']);
  assert.equal(JSON.stringify(saved.p_event),JSON.stringify(callEvent()));
  assert.equal(saved.p_payload_hash,await sha256(JSON.stringify(callEvent())));
  const body=await response.json();
  assert.deepEqual(body.data.settings.callLog,{enabled:true});
  assert.equal(body.data.acceptedAt,'2026-01-05T01:30:09.000Z');

  // App ghi khoá theo thứ tự khác, deviceId chữ hoa: sự kiện xuống SQL và chuỗi băm vẫn như bản chuẩn.
  const shuffled={call:{number:'+84 901 234 567',durationSec:42,type:'incoming',startedAt:'2026-01-05T01:20:00Z'},
    recordedAt:'2026-01-05T01:30:07Z',deviceId:deviceId.toUpperCase(),id:callId,event:'call.log',schemaVersion:1};
  assert.equal((await handler(callRequest(shuffled))).status,201);
  assert.equal(JSON.stringify(saved.p_event),JSON.stringify(callEvent()));
  assert.equal(saved.p_payload_hash,await sha256(JSON.stringify(callEvent())));
});

Deno.test('nhật ký cuộc gọi: trùng và bị bỏ qua trả 200, nhận mới trả 201',async()=>{
  for(const [status,code] of [['accepted',201],['duplicate',200],['ignored_disabled',200],['ignored_too_old',200]] as const){
    const handler=createHandler({rpc:async()=>({data:callReceipt(status),error:null})});
    const response=await handler(callRequest(callEvent()));
    assert.equal(response.status,code,status);
    assert.equal((await response.json()).data.status,status);
  }
});

Deno.test('nhật ký cuộc gọi ở biên hợp lệ: đủ 8 loại, 0 và 86400 giây, số ẩn, số đúng 64 ký tự in được',async()=>{
  let calls=0;
  const handler=createHandler({rpc:async()=>{calls++;return {data:callReceipt(),error:null};}});
  const valid:JsonObject[]=[
    ...['incoming','outgoing','missed','rejected','blocked','voicemail','answered_elsewhere','other'].map(type=>callEvent({},{type})),
    callEvent({},{durationSec:0}),callEvent({},{durationSec:86_400}),
    callEvent({},{number:null}),callEvent({},{number:'~'.repeat(64)}),callEvent({},{number:' '}),callEvent({},{number:'*31#'}),
    callEvent({},{startedAt:'2026-01-05T08:20:00.123+07:00'}),
  ];
  for(const item of valid)assert.equal((await handler(callRequest(item))).status,201,JSON.stringify(item));
  assert.equal(calls,valid.length);
});

Deno.test('nhật ký cuộc gọi sai hợp đồng bị từ chối trước khi chạm DB',async()=>{
  let calls=0;
  const handler=createHandler({rpc:async()=>{calls++;return {data:callReceipt(),error:null};}});
  const base=callEvent();
  const call=base.call as JsonObject;
  const invalid:unknown[]=[
    without(base,'call'),{...base,call:null},{...base,call:[]},{...base,call:'incoming'},
    without(base,'recordedAt'),{...base,device},{...base,organizationId:'forged'},{...base,schemaVersion:2},
    {...base,deviceId:'not-a-uuid'},{...base,recordedAt:'2026-02-30T01:02:03Z'},
    {...base,call:without(call,'number')},{...base,call:without(call,'type')},{...base,call:{...call,name:'Anh A'}},
    {...base,call:{...call,recordingUrl:'x'}},
    {...base,call:JSON.parse('{"__proto__":"x","startedAt":"2026-01-05T01:20:00Z","type":"incoming","durationSec":1}')},
    callEvent({},{type:'video'}),callEvent({},{type:null}),callEvent({},{type:'INCOMING'}),
    callEvent({},{durationSec:-1}),callEvent({},{durationSec:86_401}),callEvent({},{durationSec:1.5}),
    callEvent({},{durationSec:'42'}),callEvent({},{durationSec:null}),
    callEvent({},{number:''}),callEvent({},{number:'1'.repeat(65)}),callEvent({},{number:'Số'}),
    callEvent({},{number:'0901\n234'}),callEvent({},{number:901234567}),callEvent({},{number:['0901']}),
    callEvent({},{startedAt:'yesterday'}),callEvent({},{startedAt:'2026-02-30T00:00:00Z'}),callEvent({},{startedAt:null}),
  ];
  for(const item of invalid){
    const response=await handler(callRequest(item));
    assert.equal(response.status,400,JSON.stringify(item));
    assert.deepEqual(await response.json(),{error:'invalid_payload'});
  }
  // id lệch khoá luỹ đẳng.
  assert.equal((await handler(request(base,`Bearer ${token}`,'d'.repeat(64)))).status,400);
  assert.equal(calls,0);
});

Deno.test('nhật ký cuộc gọi: ánh xạ lỗi SQL sang mã HTTP như các sự kiện khác',async()=>{
  for(const [code,status] of [['28000',401],['42501',403],['PT409',409],['PT429',429],['22023',400],['22007',400],['XX000',503]] as const){
    const handler=createHandler({rpc:async()=>({data:null,error:{code}})});
    assert.equal((await handler(callRequest(callEvent()))).status,status,code);
  }
});

Deno.test('biên nhận sai loại sự kiện trả 502: cổng cuộc gọi không nhận trạng thái của điểm danh và ngược lại',async()=>{
  for(const status of ['state','paired','ignored_off_day','ignored_out_of_window']){
    const handler=createHandler({rpc:async()=>({data:callReceipt(status),error:null})});
    assert.equal((await handler(callRequest(callEvent()))).status,502,status);
  }
  for(const status of ['ignored_disabled','ignored_too_old']){
    const handler=createHandler({rpc:async()=>({data:receipt(status),error:null})});
    assert.equal((await handler(request(ping()))).status,502,status);
  }
});

Deno.test('khối tình trạng máy nhận thêm callLog: on, off, denied; giá trị khác bị từ chối',async()=>{
  let calls=0;let saved:JsonObject={};
  const handler=createHandler({rpc:async(_name,args)=>{calls++;saved=args;return {data:receipt('state'),error:null};}});
  for(const callLog of ['on','off','denied']){
    assert.equal((await handler(request(state({device:{...device,callLog}})))).status,200,callLog);
    assert.equal(((saved.p_event as JsonObject).device as JsonObject).callLog,callLog);
  }
  assert.equal((await handler(request(ping({device:{...device,callLog:'denied'}})))).status,200);
  assert.equal(calls,4);
  for(const callLog of ['yes','ON',true,null,1]){
    const response=await handler(request(state({device:{...device,callLog}})));
    assert.equal(response.status,400,String(callLog));
  }
  assert.equal(calls,4);
  // App cũ không gửi khoá này: sự kiện và chuỗi băm giữ nguyên như trước.
  await handler(request(state()));
  assert.equal(JSON.stringify(saved.p_event),JSON.stringify(state()));
  assert.equal(saved.p_payload_hash,await sha256(JSON.stringify(state())));
});

Deno.test('chẩn đoán chỉ đi kèm dấu vị trí: ở ghép nối và báo tình trạng nó là khoá lạ',async()=>{
  let calls=0;
  const handler=createHandler({rpc:async()=>{calls++;return {data:receipt('state'),error:null};}});
  for(const payload of [state({diag:diag()}),pair({diag:diag()})]){
    const response=await handler(request(payload));
    assert.equal(response.status,400);
    assert.deepEqual(await response.json(),{error:'invalid_payload'});
  }
  assert.equal(calls,0);
});
