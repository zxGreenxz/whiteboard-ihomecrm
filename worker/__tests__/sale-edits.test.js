import { it, expect } from 'vitest';
import { changedPosts, pendingPost, ROOM_DIVIDER } from '../lib/sale-edits.js';

const conv = { id: 'g', account_id: 'a' };
const post = (part,extra = {}) => ({ id:part, conv:'g', account:'a', part, ...extra });
const plan = {
  khoi:['link','room_details','table_image'], vanBanMoDau:'Liên hệ\n@all', anhBang:{path:'new'},
  tinPhong:[{roomId:'r',body:'Giá mới',anh:[{path:'a'},{path:'b'}]}],
};
const sent = [
  post('room:r',{body:'Giá cũ'}), post('room:r:album',{paths:['a','b']}),
  post('room:r:divider',{body:ROOM_DIVIDER}),post('link',{body:'Liên hệ'}),
];
it('chỉ đổi giá thì giữ nguyên album, vạch ngăn và link, không tag lại',()=>{
  expect(changedPosts(sent,conv,plan,new Set(['r']))).toEqual(['room:r']);
  const update = pendingPost(plan,sent.slice(1),'g');
  expect(update.tinPhong[0].parts).toEqual([{key:'room:r',body:'Giá mới'}]);
  expect(update.khoi).toEqual(['room_details','table_image']);
});
it('đổi ảnh không rút chữ, xóa phòng chỉ rút các phần của phòng đó',()=>{
  const same = [{...sent[0],body:'Giá mới'},{...sent[1],paths:['b','a']},...sent.slice(2)];
  expect(changedPosts(same,conv,plan,new Set(['r']))).toEqual(['room:r:album']);
  expect(changedPosts(same,conv,{...plan,tinPhong:[]},new Set())).toEqual(['room:r','room:r:album','room:r:divider']);
});
it('không coi phòng ngoài giới hạn, lỗi tải ảnh hoặc biên nhận chưa rõ là nội dung cần gỡ',()=>{
  expect(changedPosts(sent,conv,{...plan,tinPhong:[]},new Set(['r']))).toEqual([]);
  expect(changedPosts(sent,conv,{...plan,tinPhong:[{roomId:'r',loiAnh:true}]},new Set(['r']))).toEqual([]);
  const uncertain = [sent[0],{...sent[1],uncertain:true}];
  expect(changedPosts(uncertain,conv,plan,new Set(['r']))).toEqual([]);
  expect(pendingPost(plan,uncertain,'g').tinPhong).toEqual([]);
  expect(pendingPost(plan,uncertain,'other').tinPhong[0].parts).toHaveLength(3);
});
