// @vitest-environment node
import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { handle } from '../../supabase/functions/sale-deposit-inbox/index.ts';

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const org = id(43);
function fixture() {
  const secret = randomBytes(32).toString('base64');
  const objects = new Map();
  const data = {
    buildings: [{id:id(1),name:'Tòa kiểm thử'}],
    rooms: [
      {id:id(2),building_id:id(1),name:'101',status_public:'free'},
      {id:id(3),building_id:id(1),name:'102',status_public:'rented'},
    ],
  };
  const env = name => ({SUPABASE_URL:'https://example.invalid', SUPABASE_SERVICE_ROLE_KEY:'service',
    SALE_DEPOSIT_AES_V1:secret})[name];
  const send = async (href, init) => {
    const path = new URL(href).pathname;
    const auth = init.headers.Authorization;
    if (path.endsWith('/list_building_duties_v1')) {
      const requested = JSON.parse(init.body).p_org;
      return Response.json({can_edit: auth === 'Bearer owner' && requested === org, organization_id:requested});
    }
    expect(auth).toBe('Bearer service');
    if (path.endsWith('/get_public_available_rooms')) return Response.json(JSON.parse(init.body).p_token === 'test' ? data : null);
    if (path.endsWith('/public_room_share_tokens')) return Response.json([{organization_id:org}]);
    if (path.endsWith('/rooms')) return Response.json([{id:id(2)}]);
    if (path.includes('/object/list/')) {
      const {prefix,search} = JSON.parse(init.body);
      const rows = [...objects.keys()].filter(k => k.startsWith(prefix) && k.includes(search))
        .map(key => ({name:key.slice(prefix.length),created_at:new Date().toISOString()}));
      return Response.json(rows);
    }
    const key = path.split('/sale-deposit-inbox-v1/')[1];
    if (path.includes('/object/authenticated/')) return new Response(objects.get(key));
    if (path.includes('/object/') && init.method === 'POST') {
      if (objects.has(key)) return Response.json({}, {status:409});
      objects.set(key, init.body);
      return Response.json({Key:key});
    }
    return Response.json({}, {status:404});
  };
  const call = (value, user='anon') => handle(new Request('https://example.invalid', {
    method:'POST', body:value instanceof FormData ? value : JSON.stringify(value),
    headers:{Authorization:'Bearer '+user, ...(value instanceof FormData ? {} : {'Content-Type':'application/json'})},
  }), send, env);
  function form() {
    const input = new FormData();
    const fields = {token:'test', action:'submit', roomId:id(2), requestId:id(101), orgId:id(99),
      amount:'1500000', customer:'Khách mẫu', customerPhone:'0900000000', identity:'000000000001', moveIn:'2027-03-20',
      account:'00001234', holder:'NGUYEN VAN MAU', bank:'Ngân hàng mẫu'};
    for(const [k,v] of Object.entries(fields)) input.set(k,v);
    input.set('proofs', new Blob(['%PDF-example'],{type:'application/pdf'}),'secret.pdf');
    return input;
  }
  return {objects,data,call,form};
}

it('mã link và phòng được kiểm trên máy chủ, không chấp nhận phòng ẩn hay vừa ngừng sale',async()=>{
  const {objects,data,call,form}=fixture();
  const result = await call({action:'rooms',token:'test'});
  const rooms = await result.json();
  expect(rooms[0].rooms.map(r=>r.id)).toEqual([id(2)]);
  expect(rooms[0]).not.toHaveProperty('id');
  expect((await call({action:'rooms',token:'revoked'})).status).toBe(403);
  const hidden = form();
  hidden.set('roomId',id(3));
  expect((await call(hidden)).status).toBe(409);
  data.rooms[0].status_public='rented';
  expect((await call(form())).status).toBe(409);
  expect(objects.size).toBe(0);
});

it('mã hóa hồ sơ đúng công ty theo link, không ghi đè khi gửi lại và chỉ chủ đúng công ty mở được',async()=>{
  const {objects,call,form}=fixture();
  const send = await call(form());
  expect(await send.json()).toEqual({received:true,requestId:id(101)});
  expect((await call(form())).status).toBe(200);
  const edited = form();
  edited.set('holder','ĐÃ ĐỔI');
  expect((await call(edited)).status).toBe(409);
  expect(objects.size).toBe(1);
  const [path,file]=[...objects][0];
  expect(path.startsWith(org+'/')).toBe(true);
  expect(path).not.toContain('secret.pdf');
  expect(await file.text()).not.toContain('NGUYEN VAN MAU');
  const list={action:'list',orgId:org,offset:0};
  const {items} = await (await call(list,'owner')).json();
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({building:'Tòa kiểm thử',room:'101'});
  expect(items[0]).not.toHaveProperty('identity');
  expect(items[0]).not.toHaveProperty('amount');
  const read = {action:'read',orgId:org,id:items[0].id};
  for(const req of [list,read]){
    for(const user of ['anon','staff'])expect((await call(req,user)).status).toBe(403);
    expect((await call({...req,orgId:id(99)},'owner')).status).toBe(403);
  }
  expect((await call({...read,id:'../other/private'},'owner')).status).toBe(400);
  const detail = await (await call(read,'owner')).formData();
  expect(detail.get('identity')).toBe('000000000001');
  expect(detail.get('amount')).toBe('1500000');
  expect(detail.get('account')).toBe('00001234');
  expect(await detail.get('proofs').text()).toBe('%PDF-example');
});

it('nhận lại đúng hồ sơ sau mất mạng kể cả khi đổi tên hoặc ngừng sale', async () => {
  const {objects, data, call, form} = fixture();
  expect((await call(form())).status).toBe(200);
  data.buildings[0].name = 'Đã đổi tên';
  expect((await call(form())).status).toBe(200);
  data.rooms[0].status_public = 'rented';
  expect((await call(form())).status).toBe(200);
  expect(objects.size).toBe(1);
  objects.set(org + '/invalid', new Blob());
  const list = await call({action:'list',orgId:org,offset:0}, 'owner');
  expect((await list.json()).items).toMatchObject([{building:'Tòa kiểm thử',room:'101'}]);
});

it('giảm gửi dồn cùng phòng và nhận diện cả phiếu cũ', async () => {
  const {objects, call, form} = fixture();
  for (let i = 0; i < 9; i++) {
    const next = form();
    next.set('requestId', id(100+i));
    expect((await call(next)).status).toBe(i < 8 ? 200 : 429);
  }
  expect((await call(form())).status).toBe(200);
  expect(objects.size).toBe(8);
});
