import assert from 'node:assert/strict';
import { test } from 'node:test';
import { roomPhotoCommand } from '../../worker/lib/hermes-native-photo-command.js';

test('Chỉnh sáng trong chat hiện tại: chọn N ảnh đầu, cả nhóm hoặc vị trí từ 1', () => {
  for (const [line, count, indices] of [
    ['Làm sáng đẹp giữ nguyên ảnh gốc cho tôi 5 ảnh', 5, null],
    ['Làm sáng đẹp giữ nguyên ảnh gốc cho tôi 5 tấm ảnh đầu tiên', 5, null],
    ['Làm sáng 5 ảnh trên', 5, null],
    ['Làm sáng 5 ảnh này giữ nguyên ảnh gốc gửi lại cho anh', 5, null],
    ['làm sáng ảnh', null, null],
    ['làm sáng đẹp ảnh tự nhiên không thay đổi chi tiết', null, null],
    ['Làm sáng đẹp 3 ảnh đầu, tự nhiên, giữ nguyên chi tiết', 3, null],
    ['làm sáng tất cả ảnh', null, null],
    ['làm sáng ảnh số 1, 3, 5', null, [1, 3, 5]],
    ['chỉnh sáng đẹp tự nhiên giữ nguyên bố cục', null, null],
    ['Nathan ơi, làm sáng giúp anh 10 ảnh phòng này, giữ nguyên ảnh gốc và bố cục, gửi lại nhé!', 10, null],
    ['CHINH SANG 1 HINH GUI LAI CHO TOI', 1, null],
    ['  Chỉnh  sáng hình thứ 10,2 và 1.  '.normalize('NFD'), null, [10, 2, 1]],
    ['Làm sáng ảnh số 5', null, [5]],
    ['làm sáng ảnh số 1,2,3,4,5,6,7,8,9,10', null, [1,2,3,4,5,6,7,8,9,10]],
  ]) assert.deepEqual(roomPhotoCommand(line), { count, indices }, line);
});

test('Phân biệt chỉnh nệm, cân bằng màu và yêu cầu ngoài phạm vi', () => {
  for (const line of ['làm sáng đẹp ảnh tự nhiên , không ám vàng nệm làm cho gọn gàng lại dày dặn', 'tạo ảnh mới theo hướng: ánh sáng tự nhiên, màu trung tính không ám vàng, nệm phẳng gọn và dày dặn hơn giữ lại các chi tiết gốc của phòng']) {
    assert.deepEqual(roomPhotoCommand(line), { count:null, indices:null, neutral:true, bedding:true });
    for (const extra of [' gửi cho khách', ' tạo phiếu chi',' nếu có thể','?',' không gửi'])
      assert.equal(roomPhotoCommand(line+extra),null);
  }
  assert.deepEqual(roomPhotoCommand('Làm sáng 3 ảnh, không ám vàng'),{count:3, indices:null, neutral:true});
  assert.equal(roomPhotoCommand('Tạo ảnh mới theo hướng: ánh sáng tự nhiên, màu trung tính'),null);
  assert.equal(roomPhotoCommand('Tạo ảnh mới theo hướng: ánh sáng hơn'),null);
});
test('Chỉ nhận lệnh tăng sáng rõ ràng, không kèm người nhận hay thao tác khác', () => {
  for (const line of ['Làm sáng thêm', 'Chỉnh sáng hơn nữa nhé', 'Làm sáng hơn!'])
    assert.deepEqual(roomPhotoCommand(line), { count: null, indices: null, more: true });
  for (const line of ['Làm sáng thêm?', 'Làm sáng thêm gửi cho khách', 'Không làm sáng thêm', 'Làm sáng hơn và lập phiếu'])
    assert.equal(roomPhotoCommand(line), null);
});

test('Từ chối số lượng sai, trùng hoặc nhiều cách chọn trong cùng lệnh', () => {
  for (const tail of ['0 ảnh', '11 ảnh', '01 ảnh', '5.5 ảnh', 'ảnh số 0', 'ảnh số 11', 'ảnh số 2, 2',
    'ảnh số 1, 12', 'ảnh số 1,', 'ảnh số 1, 3 5', 'ảnh số 1-5', '5 ảnh số 2', '5 ảnh 3 ảnh',
    '5 ảnh và 3 ảnh', 'tất cả ảnh số 1', 'ảnh số 3, 1, 5 ảnh', 'ảnh số 1 hoặc 2', 'ảnh số 1,2,3,4,5,6,7,8,9,10,1'])
    assert.equal(roomPhotoCommand('Làm sáng ' + tail), null, tail);
});

test('Không nhận lời kể, phủ định, trích dẫn, câu hỏi, gửi ra ngoài hay lệnh tài chính', () => {
  for (const line of [null, {}, '', 'Làm sáng', 'Chỉnh sáng giúp anh', 'Hôm qua em làm sáng ảnh', 'Đã làm sáng ảnh',
    '“Làm sáng ảnh”', '"Làm sáng ảnh"', '> làm sáng ảnh', 'Làm sáng ảnh?', 'Làm sáng ảnh được không',
    'nếu được làm sáng ảnh', 'Làm sáng ảnh nếu được', 'Không làm sáng ảnh', 'đừng làm sáng ảnh',
    'làm sáng ảnh, không gửi', 'Làm sáng ảnh\nchỉ xem trước', 'Làm sáng ảnh gửi cho khách',
    'Làm sáng ảnh gửi lại cho anh Nam', 'làm sáng ảnh gửi lại cho nhóm', 'Làm sáng ảnh đăng Sale',
    'Làm sáng ảnh rồi chuyển cho môi giới', 'Làm sáng ảnh và tạo phiếu chi', 'Tạo phiếu chi kèm ảnh',
    'Làm sáng đẹp ảnh tự nhiên không thay đổi chi tiết gửi cho khách', 'Làm sáng ảnh không thay đổi chi tiết, không gửi',
    'Làm sáng ảnh không thay đổi chi tiết và tạo phiếu chi', 'Làm sáng đẹp ảnh đẹp', 'Làm sáng tự nhiên ảnh tự nhiên',
    'Làm sáng ảnh đầu', 'Làm sáng ảnh 500k', 'Làm sáng ảnh xoá bản gốc', 'Làm sáng ảnh\u200b', 'Làm sáng ảnh' + ' '.repeat(300)])
    assert.equal(roomPhotoCommand(line), null, String(line));
});
