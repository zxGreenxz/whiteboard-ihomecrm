import { describe,expect,it,vi } from 'vitest';
vi.mock('../lib/ctx.js',()=>({sb:{rpc:vi.fn()},log:vi.fn(),SUPABASE_URL:'https://example.invalid'}));
const {sb}=await import('../lib/ctx.js');
const {saleContentGuard,validateSaleContent}=await import('../lib/automation-content-guard.js');
const {docPhongTrong,mapPayloadSangToa}=await import('../lib/vacant-rooms.js');
const {readLockNotice}=await import('../lib/room-lock-notice.js');
const payload=()=>({pages:1,contact:{phone:'0900000000'},sale_policy:'Hoa hồng theo hợp đồng',
 buildings:[{id:'b',name:'Tòa A',address:'1 Đường A'}],
 rooms:[{id:'r',building_id:'b',name:'101',rent_price:3000000,status_public:'free',amenities:['Máy lạnh'],images:['a.jpg'],sale_note:'Wifi miễn phí'}]});
const template={roomTemplate:'{ma_phong} {gia} {khuyen_mai}'};
const guardFor=data=>saleContentGuard({buildings:mapPayloadSangToa(data),hotline:data.contact.phone,trangSale:data.pages},template);
const job={organization_id:'org',payload:{sale_content_guard:guardFor(payload())}};
describe('H4 revalidate public sale snapshot before provider side effect',()=>{
 it('gộp 10 lượt soạn đồng thời, cách ly theo tổ chức, không dùng lại cho đối chiếu và gửi', async () => {
  sb.rpc.mockReset().mockResolvedValue({ data: payload() });
  const drafts = Array.from({ length: 10 }, () => docPhongTrong('org', { draft: true }));
  expect(sb.rpc).toHaveBeenCalledTimes(1);
  const other = docPhongTrong('other', { draft: true });
  expect(sb.rpc).toHaveBeenLastCalledWith('zalo_phong_trong_cho_worker_v1', { p_organization_id: 'other' });
  const fresh = payload();
  fresh.rooms[0].rent_price += 100000;
  sb.rpc.mockResolvedValue({ data: fresh });
  const comparison = docPhongTrong('org');
  const check = validateSaleContent(job, sb, template);
  expect(sb.rpc).toHaveBeenCalledTimes(4);
  const [first, second] = await Promise.all(drafts);
  first.buildings[0].rooms.pop();
  expect(second.buildings[0].rooms).toHaveLength(1);
  expect((await other).rooms[0].price).toBe(3);
  expect((await comparison).rooms[0].price).toBe(3.1);
  expect(await check).toMatchObject({ ok: false, restartBatch: true });
  expect((await docPhongTrong('org', { draft: true })).rooms[0].price).toBe(3.1);
  expect(sb.rpc).toHaveBeenCalledTimes(5);
 });
 it('gỡ lượt đọc lỗi để lần sau truy vấn lại', async () => {
  sb.rpc.mockReset().mockResolvedValueOnce({ error: { message: 'offline' } }).mockResolvedValue({ data: payload() });
  const results = await Promise.allSettled([docPhongTrong('org', { draft: true }), docPhongTrong('org', { draft: true })]);
  expect(results.map(result => result.status)).toEqual(['rejected', 'rejected']);
  expect((await docPhongTrong('org', { draft: true })).rooms).toHaveLength(1);
  expect(sb.rpc).toHaveBeenCalledTimes(2);
 });
 it('tin Lock kiểm đúng phòng và tòa dù nội dung các phòng khác đổi', async () => {
  const sale = payload();
  let roomRow = { code: 'P.101', building: { name: 'Tòa Sen' } };
  const query = { select: () => query, eq: () => query, is: () => query,
    maybeSingle: async () => ({ data: roomRow, error: null }) };
  const db = { rpc: async () => ({ data: sale }), from: () => query };
  const notice = await readLockNotice(db, 'org', 'locked');
  const lock = { organization_id: 'org', payload: { tu_dong: true, automation_request_key: 'room-lock:locked:123:conv',
    body: notice.body, sale_content_guard: notice.contentGuard } };
  const check = () => validateSaleContent(lock, db, template);
  sale.rooms[0].sale_note = 'Đổi giá phòng khác';
  expect(await check()).toEqual({ ok: true });
  sale.rooms.push({ id: 'locked' });
  expect((await check()).ok).toBe(false);
  sale.rooms.pop(); sale.pages = 0;
  expect((await check()).ok).toBe(false);
  sale.pages = 1; roomRow.building.name = 'Tòa khác';
  expect((await check()).ok).toBe(false);
  roomRow = null;
  expect((await check()).ok).toBe(false);
  query.maybeSingle = async () => ({ error: { message: 'offline' } });
  expect(await check()).toMatchObject({ ok: false, reason: expect.stringContaining('UNVERIFIED') });
 });
 it('unchanged snapshot passes and RPC is scoped to the queued organization',async()=>{
  const rpc=vi.fn(async()=>({data:payload(),error:null}));
  expect(await validateSaleContent(job,{rpc},template)).toEqual({ok:true});
  expect(rpc).toHaveBeenCalledWith('zalo_phong_trong_cho_worker_v1',{p_organization_id:'org'});
 });
 it.each([
  ['lock/cọc removed room',p=>{p.rooms=[];}],
  ['price',p=>{p.rooms[0].rent_price=4000000;}],
  ['image',p=>{p.rooms[0].images=['new.jpg'];}],
  ['room policy',p=>{p.rooms[0].sale_note='Chính sách mới';}],
  ['company policy',p=>{p.sale_policy='Đã hết chương trình';}],
  ['pass policy',p=>{p.rooms[0].status_public='pass';p.rooms[0].pass_sale_policy='Hoa hồng pass';}],
  ['revoked public page',p=>{p.pages=0;p.rooms=[];p.buildings=[];}],
 ])('rejects a queued message after %s changes',async(_,change)=>{
  const fresh=payload();change(fresh);
  expect(await validateSaleContent(job,{rpc:async()=>({data:fresh,error:null})},template)).toMatchObject({ok:false,reason:expect.stringContaining('STALE_SALE_CONTENT')});
 });
 it('đổi chính sách ở tòa đã gửi cũng dừng các nhóm tòa khác trong cùng đợt', async()=>{
  const data=payload();
  data.buildings.push({id:'other',name:'Tòa B'});
  const phong={buildings:mapPayloadSangToa(data),hotline:data.contact.phone,trangSale:1};
  const group={organization_id:'org',payload:{sale_content_guard:saleContentGuard(phong,template,'other'),sale_batch_fingerprint:guardFor(data).fingerprint}};
  data.rooms[0].sale_note='Mới';
  expect(await validateSaleContent(group,{rpc:async()=>({data})},template,'other')).toMatchObject({ok:false,restartBatch:true});
 });
 it('template changed after enqueue blocks old text',async()=>{
  expect(await validateSaleContent(job,{rpc:async()=>({data:payload(),error:null})},{roomTemplate:'new'})).toMatchObject({ok:false,reason:expect.stringContaining('STALE')});
 });
 it('legacy metadata, malformed metadata, missing response and RPC outage all fail closed',async()=>{
  for(const guard of [undefined,{version:2,fingerprint:'a'.repeat(64)},{version:1,fingerprint:'a'}]){
   const rpc=vi.fn();expect((await validateSaleContent({organization_id:'org',payload:{sale_content_guard:guard}},{rpc},template)).ok).toBe(false);
   expect(rpc).not.toHaveBeenCalled();
  }
  for(const rpc of [async()=>({error:{message:'offline'}}),async()=>({data:{}}),async()=>{throw new Error('offline');}])
   expect(await validateSaleContent(job,{rpc},template)).toMatchObject({ok:false,reason:expect.stringContaining('UNVERIFIED')});
 });
 it('SQL row reordering is stable; per-room photo order is content',()=>{
  const p=payload();p.rooms.push({...p.rooms[0],id:'r2'});const a=guardFor(p);
  p.rooms.reverse();expect(guardFor(p)).toEqual(a);
  p.rooms[0].images=['b.jpg','a.jpg'];const b=guardFor(p);p.rooms[0].images.reverse();expect(guardFor(p)).not.toEqual(b);
 });
});
