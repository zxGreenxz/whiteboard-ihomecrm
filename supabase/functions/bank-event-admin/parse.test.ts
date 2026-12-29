import assert from 'node:assert/strict';
import {BankSummary,summarizeBankPayload} from '../_shared/bank-events-parse.ts';
// Mọi tin dưới đây là MẪU TỰ BỊA: tên, số tài khoản, số tiền đều giả.

const sms=(sender:string,body:string)=>({event:'sms.received',sender,body});
const notif=(packageName:string,appName:string,title:string,body:string)=>({event:'notification.received',packageName,appName,title,body});
const email=(from:string,subject:string,body:string)=>({event:'email.received',from,subject,body});
const expected=(o:Partial<BankSummary>):BankSummary=>({direction:null,amount:null,balance:null,account:null,description:null,bank:null,transactedAt:null,...o});
const check=(payload:Record<string,unknown>,want:Partial<BankSummary>)=>assert.deepEqual(summarizeBankPayload(payload),expected(want));

// --- SMS ---
Deno.test('SMS Vietcombank: SD TK… +tiền, SD, Ref; TK 0011004xxx789 chỉ có 3 số cuối nên account null',()=>check(
 sms('Vietcombank','SD TK 0011004xxx789 +500,000VND luc 09-10-2026 10:20:30. SD 12,345,678VND. Ref MBVCB.1234567890.NGUYEN VAN A chuyen tien phong 101'),
 {direction:'in',amount:500000,balance:12345678,account:null,description:'MBVCB.1234567890.NGUYEN VAN A chuyen tien phong 101',bank:'Vietcombank',transactedAt:'2026-10-09T10:20:30+07:00'}));

Deno.test('SMS Techcombank nhiều dòng: So tien GD:+…, So du:…, ND',()=>check(
 sms('TECHCOMBANK','TK 1903xxxx5847\nSo tien GD:+2,000,000\nSo du:15,000,000\nND: NGUYEN VAN A chuyen tien coc phong 305\n09/10/2026 08:30'),
 {direction:'in',amount:2000000,balance:15000000,account:'••5847',description:'NGUYEN VAN A chuyen tien coc phong 305',bank:'Techcombank',transactedAt:'2026-10-09T08:30:00+07:00'}));

Deno.test('SMS MB phân cách | với GD:/SD:/ND: và ngày dd/mm/yy hh:mm',()=>check(
 sms('MBBANK','TK 0xxx5847|GD: +3,500,000VND 09/10/26 07:45|SD: 10,000,000VND|ND: NGUYEN VAN B tien phong 202 thang 10'),
 {direction:'in',amount:3500000,balance:10000000,account:'••5847',description:'NGUYEN VAN B tien phong 202 thang 10',bank:'MB',transactedAt:'2026-10-09T07:45:00+07:00'}));

Deno.test('SMS ACB: "+ 2,000,000" dấu tách rời, giờ trước ngày, GD: là nội dung',()=>check(
 sms('ACB','ACB: TK 12345678(VND) + 2,000,000 luc 10:20 09/10/2026. So du 7,000,000. GD: NGUYEN VAN A CK tien phong'),
 {direction:'in',amount:2000000,balance:7000000,account:'••5678',description:'NGUYEN VAN A CK tien phong',bank:'ACB',transactedAt:'2026-10-09T10:20:00+07:00'}));

Deno.test('SMS BIDV: TK dính số, "vao hh:mm dd/mm/yyyy", trường ngăn bằng ;',()=>check(
 sms('BIDV','TK12010000xxx5847 tai BIDV +500,000VND vao 10:20 09/10/2026; So du: 3,500,000VND; ND: NGUYEN VAN C chuyen tien dien nuoc'),
 {direction:'in',amount:500000,balance:3500000,account:'••5847',description:'NGUYEN VAN C chuyen tien dien nuoc',bank:'BIDV',transactedAt:'2026-10-09T10:20:00+07:00'}));

Deno.test('SMS VietinBank tiền ra: GD:-…, SDC:',()=>check(
 sms('VietinBank','VietinBank:09/10/2026 10:20|TK:1080xxxx5847|GD:-1,000,000VND|SDC:2,500,000VND|ND:THANH TOAN HOA DON DIEN THANG 9'),
 {direction:'out',amount:1000000,balance:2500000,account:'••5847',description:'THANH TOAN HOA DON DIEN THANG 9',bank:'VietinBank',transactedAt:'2026-10-09T10:20:00+07:00'}));

Deno.test('SMS TPBank: PS:+…, hai dòng số dư lấy dòng đầu, SO GD không phải số tiền',()=>check(
 sms('TPBank','(TPBank): 09/10/26;10:20\nTK: xxxx5847\nPS:+500,000VND\nSD: 3,000,000VND\nSD KHA DUNG: 3,000,000VND\nND: NGUYEN VAN A CK tien phong 101\nSO GD: 123456789'),
 {direction:'in',amount:500000,balance:3000000,account:'••5847',description:'NGUYEN VAN A CK tien phong 101',bank:'TPBank',transactedAt:'2026-10-09T10:20:00+07:00'}));

Deno.test('SMS Agribank: nội dung trong ngoặc; "10h20p 09/10" thiếu năm nên transactedAt null',()=>check(
 sms('Agribank','Agribank: 10h20p 09/10 TK 1500xxxx5847: +2,000,000VND (NGUYEN VAN A CK tien phong). SD: 5,123,000VND.'),
 {direction:'in',amount:2000000,balance:5123000,account:'••5847',description:'NGUYEN VAN A CK tien phong',bank:'Agribank',transactedAt:null}));

Deno.test('SMS VPBank tiền ra: -350,000VND, "luc hh:mm dd/mm/yyyy"',()=>check(
 sms('VPBank','TK 12345xxx5847 tai VPBank -350,000VND luc 08:15 09/10/2026. So du 1,650,000VND. ND: THANH TOAN QR CUA HANG ABC'),
 {direction:'out',amount:350000,balance:1650000,account:'••5847',description:'THANH TOAN QR CUA HANG ABC',bank:'VPBank',transactedAt:'2026-10-09T08:15:00+07:00'}));

Deno.test('SMS Sacombank định dạng dấu chấm: PS: -1.500.000 VND, So du kha dung',()=>check(
 sms('Sacombank','Sacombank 09/10/2026 10:20\nTK: 0201xxxx5847\nPS: -1.500.000 VND\nSo du kha dung: 8.500.000 VND\nND: CHUYEN TIEN THUE NHA THANG 10'),
 {direction:'out',amount:1500000,balance:8500000,account:'••5847',description:'CHUYEN TIEN THUE NHA THANG 10',bank:'Sacombank',transactedAt:'2026-10-09T10:20:00+07:00'}));

Deno.test('SMS HDBank: số không phân cách (1234567), nhãn GD không có dấu hai chấm',()=>check(
 sms('HDBank','HDBank: TK xxxx5847 GD -1234567VND luc 09/10/2026 15:00. SD 765433VND. ND: RUT TIEN MAT TAI ATM'),
 {direction:'out',amount:1234567,balance:765433,account:'••5847',description:'RUT TIEN MAT TAI ATM',bank:'HDBank',transactedAt:'2026-10-09T15:00:00+07:00'}));

Deno.test('SMS Eximbank: 14,000,000.00 VNĐ, Phát sinh:, Số dư cuối:, giờ:phút:giây trước ngày',()=>check(
 sms('Eximbank','Eximbank: TK xxxx5847 Phát sinh: +14,000,000.00 VNĐ lúc 16:45:00 09/10/2026. Số dư cuối: 15,250,000.00 VNĐ. Nội dung giao dịch: NGUYEN VAN A CHUYEN TIEN COC'),
 {direction:'in',amount:14000000,balance:15250000,account:'••5847',description:'NGUYEN VAN A CHUYEN TIEN COC',bank:'Eximbank',transactedAt:'2026-10-09T16:45:00+07:00'}));

Deno.test('SMS SHB: mã GD/số GD/FT/MBVCB dài không bị nhầm thành số tiền',()=>check(
 sms('SHB','SHB: TK 1012xxxx5847. Ma GD 202610091234567. So GD: 88776655. So tien: +700,000 VND luc 11:11:11 09/10/2026. SD: 900,000 VND. ND: FT26282123456789 NGUYEN VAN A CK MBVCB.11223344556 phong 303'),
 {direction:'in',amount:700000,balance:900000,account:'••5847',description:'FT26282123456789 NGUYEN VAN A CK MBVCB.11223344556 phong 303',bank:'SHB',transactedAt:'2026-10-09T11:11:11+07:00'}));

Deno.test('ngày giờ không hợp lệ (25:61 31/02) → transactedAt null, phần còn lại vẫn tách',()=>check(
 sms('ACB','ACB: TK 12345678(VND) + 1,000,000 luc 25:61 31/02/2026. So du 2,000,000. GD: NGUYEN VAN A CK'),
 {direction:'in',amount:1000000,balance:2000000,account:'••5678',description:'NGUYEN VAN A CK',bank:'ACB',transactedAt:null}));

Deno.test('"So du TK <số TK đầy đủ> giam …": số TK không bị lấy làm số dư, chiều lấy từ "giam"',()=>check(
 sms('Vietcombank','So du TK 0123456789 giam 50,000 VND luc 10:20 09/10/2026. SD: 1,000,000 VND. ND: PHI SMS BANKING'),
 {direction:'out',amount:50000,balance:1000000,account:'••6789',description:'PHI SMS BANKING',bank:'Vietcombank',transactedAt:'2026-10-09T10:20:00+07:00'}));

// --- Thông báo app ---
Deno.test('App Vietcombank: tiêu đề "Biến động số dư", Số dư TK VCB … +1.200.000 VND',()=>check(
 notif('com.VCB','VCB Digibank','Biến động số dư','Số dư TK VCB 0011xxxx5847 +1.200.000 VND lúc 09-10-2026 19:05:00. Số dư 3.450.000 VND. Ref 5123IBT1aW7Q9XYZ.NGUYEN VAN A tra tien phong'),
 {direction:'in',amount:1200000,balance:3450000,account:'••5847',description:'5123IBT1aW7Q9XYZ.NGUYEN VAN A tra tien phong',bank:'Vietcombank',transactedAt:'2026-10-09T19:05:00+07:00'}));

Deno.test('App Techcombank tiền ra: Số tiền: -250,000 VND, Nội dung:, ngày ở dòng cuối',()=>check(
 notif('vn.com.techcombank.bb.app','Techcombank','Biến động số dư','Tài khoản 1903xxxx5847\nSố tiền: -250,000 VND\nSố dư: 4,750,000 VND\nNội dung: THANH TOAN HOA DON NUOC\n09/10/2026 08:00'),
 {direction:'out',amount:250000,balance:4750000,account:'••5847',description:'THANH TOAN HOA DON NUOC',bank:'Techcombank',transactedAt:'2026-10-09T08:00:00+07:00'}));

Deno.test('App MB tiền ra',()=>check(
 notif('com.mbmobile','MB Bank','Thông báo biến động số dư','TK 0xxx5847|GD: -120,000VND 09/10/26 12:30|SD: 880,000VND|ND: THANH TOAN QR CUA HANG XYZ'),
 {direction:'out',amount:120000,balance:880000,account:'••5847',description:'THANH TOAN QR CUA HANG XYZ',bank:'MB',transactedAt:'2026-10-09T12:30:00+07:00'}));

Deno.test('App BIDV: không dấu +/-, chiều lấy từ từ khoá "tăng"',()=>check(
 notif('com.vnpay.bidv','BIDV SmartBanking','BIDV','Tài khoản 12010000xxx5847 tăng 1.000.000 VND vào 21:05 09/10/2026. Số dư: 2.000.000 VND. Nội dung: NGUYEN VAN C chuyen khoan'),
 {direction:'in',amount:1000000,balance:2000000,account:'••5847',description:'NGUYEN VAN C chuyen khoan',bank:'BIDV',transactedAt:'2026-10-09T21:05:00+07:00'}));

Deno.test('App Cake: thiếu tài khoản, đơn vị "đ", tiêu đề "Biến động số dư" không bị coi là nhãn số dư',()=>check(
 notif('xyz.be.cake','Cake','Biến động số dư','+200.000đ vào tài khoản. Nội dung: NGUYEN VAN D gui tien. Số dư: 1.200.000đ'),
 {direction:'in',amount:200000,balance:1200000,account:null,description:'NGUYEN VAN D gui tien',bank:'Cake',transactedAt:null}));

Deno.test('App VPBank: số dư âm',()=>check(
 notif('com.vnpay.vpbankonline','VPBank NEO','VPBank','TK 12345xxx5847 | -2,000,000 VND | 09/10/2026 13:30 | SD: -500,000 VND | ND: RUT TIEN ATM'),
 {direction:'out',amount:2000000,balance:-500000,account:'••5847',description:'RUT TIEN ATM',bank:'VPBank',transactedAt:'2026-10-09T13:30:00+07:00'}));

Deno.test('App Timo: "-1.000.000" không đơn vị',()=>check(
 notif('vn.timo.app','Timo','Biến động số dư','TK xxxx5847: -1.000.000 lúc 20:00 09/10/2026. SD: 4.000.000. ND: CHUYEN TIEN NHA'),
 {direction:'out',amount:1000000,balance:4000000,account:'••5847',description:'CHUYEN TIEN NHA',bank:'Timo',transactedAt:'2026-10-09T20:00:00+07:00'}));

Deno.test('App lạ: nhận ngân hàng theo appName; "Noi dung:" cắt trước ", SD:"',()=>check(
 notif('com.example.bankapp','OCB OMNI','Biến động số dư','OCB: TK xxxx5847 +500,000 VND, Noi dung: NGUYEN VAN A CK, SD: 1,500,000 VND'),
 {direction:'in',amount:500000,balance:1500000,account:'••5847',description:'NGUYEN VAN A CK',bank:'OCB',transactedAt:null}));

Deno.test('App SeABank: "Giao dịch: +500,000VND", Mô tả:, không có số dư',()=>check(
 notif('vn.com.seabank.mb1','SeAMobile','Biến động số dư','Giao dịch: +500,000VND\nTài khoản: 0011004xxx789\nThời gian: 09-10-2026 06:00:00\nMô tả: NGUYEN VAN E CK tien dien'),
 {direction:'in',amount:500000,balance:null,account:null,description:'NGUYEN VAN E CK tien dien',bank:'SeABank',transactedAt:'2026-10-09T06:00:00+07:00'}));

Deno.test('App: nội dung không nhãn ở dòng sau dòng số dư; dừng ở dòng trống',()=>check(
 notif('vn.com.techcombank.bb.app','Techcombank','Biến động số dư','TK 1903xxxx5847\nSố tiền: +2,000,000 VND\nSố dư: 15,000,000 VND\nNGUYEN VAN A chuyen tien\n\nBấm để xem chi tiết'),
 {direction:'in',amount:2000000,balance:15000000,account:'••5847',description:'NGUYEN VAN A chuyen tien',bank:'Techcombank',transactedAt:null}));

// --- Email ---
const footer='Thông tin trong email này chỉ dành cho người nhận và được gửi tự động, vui lòng không trả lời. '.repeat(40);
Deno.test('Email ACB: nội dung là dòng ngay sau dòng số tiền; chân trang quảng cáo dài bị bỏ qua',()=>{
 const body=['Kính gửi Quý khách NGUYEN VAN A,','ACB xin thông báo tài khoản của Quý khách vừa phát sinh giao dịch như sau:',
  'Tài khoản: xxxx5847','Ghi có +14,000,000 VND','NGUYEN VAN A CHUYEN TIEN PHONG 101 FT26076123456789','17/03/2026 14:09:11','Số dư: 20,500,000 VND','',
  'Cảm ơn Quý khách đã sử dụng dịch vụ của ACB.','ƯU ĐÃI THÁNG 10: Hoàn tiền đến 500.000đ khi thanh toán bằng thẻ ACB Visa. Chi tiết tại acb.com.vn',
  'Hotline: 1900 5454 86 | Địa chỉ: 442 Nguyễn Thị Minh Khai, Quận 3, TP.HCM',footer].join('\n');
 assert.ok(body.length>3000);
 check(email('"ACB" <mailalert@acb.com.vn>','ACB - Thông báo giao dịch tài khoản',body),
  {direction:'in',amount:14000000,balance:20500000,account:'••5847',description:'NGUYEN VAN A CHUYEN TIEN PHONG 101 FT26076123456789',bank:'ACB',transactedAt:'2026-03-17T14:09:11+07:00'});
});

Deno.test('Email dạng bảng (Techcombank): Số tiền 1.234.567,00 không dấu, chiều lấy từ "Loại giao dịch: Ghi nợ"',()=>{
 const body=['Kính gửi Quý khách,','Techcombank trân trọng thông báo tài khoản của Quý khách đã thay đổi như sau:',
  'Số tài khoản: 1903xxxx5847','Loại giao dịch: Ghi nợ','Số tiền: 1.234.567,00 VND','Số dư khả dụng: 8.765.433,00 VND',
  'Thời gian: 09/10/2026 08:15:00','Nội dung: THANH TOAN TIEN DIEN THANG 9 MA KH PE0123456789','Trân trọng,','Techcombank',
  'Để được hỗ trợ, vui lòng liên hệ 1800 588 822.'].join('\n');
 check(email('Techcombank <alert@techcombank.com.vn>','Thông báo biến động số dư tài khoản',body),
  {direction:'out',amount:1234567,balance:8765433,account:'••5847',description:'THANH TOAN TIEN DIEN THANG 9 MA KH PE0123456789',bank:'Techcombank',transactedAt:'2026-10-09T08:15:00+07:00'});
});

Deno.test('Email bảng mỗi ô một dòng (nhãn không dấu hai chấm, giá trị ở dòng dưới)',()=>check(
 email('BIDV <thongbao@bidv.com.vn>','BIDV - Biến động số dư','Số tài khoản\n12010000xxx5847\nSố tiền\n+5.000.000 VND\nSố dư\n9.000.000 VND\nNội dung\nNGUYEN VAN F CHUYEN TIEN'),
 {direction:'in',amount:5000000,balance:9000000,account:'••5847',description:'NGUYEN VAN F CHUYEN TIEN',bank:'BIDV',transactedAt:null}));

Deno.test('Email biên lai: "Người nhận/Tài khoản nhận" không đảo chiều Ghi nợ, không lấy TK bên nhận; ngày ISO',()=>{
 const lines=['Tài khoản nguồn: 0011xxxx5847','Loại giao dịch: Ghi nợ','Người nhận: NGUYEN VAN B','Tài khoản nhận: 9999xxxx1234',
  'Số tiền: 500,000 VND','Nội dung: NGUYEN VAN A tra tien dien','Thời gian: 2026-10-09 21:30:15'];
 const from='Vietcombank <VCBDigibank@info.vietcombank.com.vn>';
 const want={direction:'out' as const,amount:500000,account:'••5847',description:'NGUYEN VAN A tra tien dien',bank:'Vietcombank',transactedAt:'2026-10-09T21:30:15+07:00'};
 check(email(from,'Biên lai chuyển tiền',lines.join('\n')),want);
 check(email(from,'Biên lai chuyển tiền',lines.slice(1).join('\n')),{...want,account:null});
});

// --- Chuẩn hoá ---
Deno.test('NFD + khoảng trắng/xuống dòng thừa cho cùng kết quả NFC',()=>{
 const body='Tài khoản   1903xxxx5847\n  Số tiền:   +3.000.000 VNĐ  \n\nSố dư:  5.000.000 VNĐ\nNội dung:   Nguyễn Văn A   chuyển   tiền phòng 101 ';
 const want={direction:'in' as const,amount:3000000,balance:5000000,account:'••5847',description:'Nguyễn Văn A chuyển tiền phòng 101',bank:'Techcombank',transactedAt:null};
 check(notif('vn.com.techcombank.bb.app','Techcombank','Biến động số dư',body),want);
 const decomposed=summarizeBankPayload(notif('vn.com.techcombank.bb.app','Techcombank','Biến động số dư'.normalize('NFD'),body.normalize('NFD')));
 assert.deepEqual(decomposed,expected(want));
 assert.equal(decomposed?.description,decomposed?.description?.normalize('NFC'));
});

Deno.test('nội dung tối đa 300 ký tự, không lấy nguyên body',()=>{
 const out=summarizeBankPayload(sms('MBBANK','TK 0xxx5847|GD: +100,000VND|SD: 200,000VND|ND: '+'NGUYEN VAN A CHUYEN TIEN PHONG 101 '.repeat(20)));
 assert.equal(out?.amount,100000);
 const length=Array.from(out?.description??'').length;
 assert.ok(length<=300&&length>=290,String(length)); // cắt ở 300 rồi bỏ khoảng trắng cuối
 assert.ok(out?.description?.startsWith('NGUYEN VAN A CHUYEN TIEN PHONG 101'));
});

Deno.test('giao dịch thật nhưng ND có câu OTP: mô tả cắt trước câu OTP, không chứa mã',()=>{
 const out=summarizeBankPayload(sms('MBBANK','TK 0xxx5847|GD: -150,000VND 09/10/26 12:00|SD: 850,000VND|ND: THANH TOAN DON HANG 8899. Ma OTP 112233 khong chia se'));
 assert.equal(out?.amount,150000);assert.equal(out?.direction,'out');
 assert.equal(out?.description,'THANH TOAN DON HANG 8899');
 assert.ok(!out?.description?.includes('112233'));assert.ok(!/otp/i.test(out?.description??''));
});

Deno.test('nhận ngân hàng theo sender / package / appName / tên miền email / đầu body',()=>{
 const tx='TK 1903xxxx5847 +100,000 VND';
 const cases:[Record<string,unknown>,string|null][]=[
  [sms('VCB',tx),'Vietcombank'],[sms('MBBANK',tx),'MB'],[sms('8149','Agribank: '+tx),'Agribank'],[sms('Unknown',tx),null],
  [notif('com.vietinbank.ipay','iPay','Biến động số dư',tx),'VietinBank'],[notif('com.tpb.mb.gprsandroid','TPBank Mobile','',tx),'TPBank'],
  [notif('com.vnpay.Agribank3g','Agribank E-Mobile Banking','',tx),'Agribank'],[notif('com.sacombank.ewallet','Sacombank Pay','',tx),'Sacombank'],
  [notif('com.example.x','Cake by VPBank','',tx),'Cake'],[notif('com.example.x','LPBank','',tx),'LPBank'],
  [email('VIB <noreply@mail.vib.com.vn>','Thông báo giao dịch',tx),'VIB'],[email('alert@sacombank.com','GD',tx),'Sacombank'],
  [email('x@hdbank.com.vn','',tx),'HDBank'],[email('x@tpb.vn','',tx),'TPBank'],[email('x@vpbank.com.vn','',tx),'VPBank'],
  [email('x@timo.vn','',tx),'Timo'],[email('"Ngan hang" <x@unknown.example>','Shinhan Bank - Thông báo',tx),'Shinhan'],
 ];
 for(const [payload,bank] of cases)assert.equal(summarizeBankPayload(payload)?.bank,bank,JSON.stringify(payload));
});

// --- Chiều khi không có dấu +/- ---
Deno.test('"nhận (được) thanh toán" / "nhận tiền" là tiền vào, không bị "thanh toán" kéo thành tiền ra',()=>{
 for(const body of['TK xxxx5847: Quý khách đã nhận thanh toán 500,000 VND từ NGUYEN VAN A. SD: 1,500,000 VND',
  'TK xxxx5847: Quý khách nhận được thanh toán 500,000 VND. SD: 1,500,000 VND',
  'TK xxxx5847: Quý khách nhận tiền 500,000 VND từ NGUYEN VAN A. SD: 1,500,000 VND'])
  assert.equal(summarizeBankPayload(sms('VCB',body))?.direction,'in',body);
});

Deno.test('"… đã chuyển <tiền> cho bạn / quý khách / QK" là tiền vào; "chuyển … cho <người khác>" vẫn là tiền ra',()=>{
 for(const who of['bạn','quý khách','QK'])
  assert.equal(summarizeBankPayload(sms('VCB',`NGUYEN VAN A đã chuyển 500,000 VND cho ${who}. TK xxxx5847. SD: 2,000,000 VND`))?.direction,'in',who);
 assert.equal(summarizeBankPayload(sms('VCB','TK xxxx5847: Quý khách đã chuyển 500,000 VND cho NGUYEN VAN B. SD: 1,000,000 VND'))?.direction,'out');
});

Deno.test('không dấu +/- mà có từ khoá vào lẫn ra ngang nhau → direction null, không đoán',()=>{
 const weak=summarizeBankPayload(sms('VCB','TK xxxx5847 thanh toan hoan tien 200,000 VND. SD: 1,200,000 VND'));
 assert.equal(weak?.amount,200000);assert.equal(weak?.direction,null);
 const strong=summarizeBankPayload(sms('VCB','TK xxxx5847 ghi no/ghi co 200,000 VND. SD: 1,200,000 VND'));
 assert.equal(strong?.amount,200000);assert.equal(strong?.direction,null);
});

// --- Hiệu năng & an toàn ---
Deno.test('8 KB mẫu xấu (ref/nd:/tk/số/otp lặp) mỗi tin < 20 ms',()=>{
 const bad=['ref ','nd: x ','gd: a ','tk 1234 ','1.','so du ','otp 1234 ','noi dung\n','x'.repeat(7)+'1234 '];
 for(const unit of bad)for(const prefix of['','TK xxxx5847 +500,000VND '])for(const make of[sms,(_s:string,b:string)=>email('a@acb.com.vn','s',b)]){
  const payload=make('ACB',prefix+unit.repeat(Math.ceil(8192/unit.length)));
  let best=Infinity;
  for(let i=0;i<5;i++){const t0=performance.now();summarizeBankPayload(payload);best=Math.min(best,performance.now()-t0);}
  assert.ok(best<20,`${JSON.stringify(unit)} ${prefix?'+tx':''}: ${best.toFixed(1)} ms`);
 }
});

Deno.test('"mã bảo mật / passcode / mật khẩu / PIN" trong nội dung: mã không lọt vào description',()=>{
 const cases:[string,string][]=[['ND: ma bao mat 654321 THANH TOAN DON HANG','654321'],['ND: THANH TOAN DON HANG. Mã bảo mật 654321','654321'],
  ['ND: THANH TOAN DON HANG. Passcode 778899','778899'],['ND: CK tien phong. Mat khau: 445566','445566'],['ND: NAP TIEN. PIN 9081','9081']];
 for(const [nd,code] of cases){
  const out=summarizeBankPayload(sms('MBBANK',`TK 0xxx5847|GD: -150,000VND 09/10/26 12:00|SD: 850,000VND|${nd}`));
  assert.equal(out?.amount,150000,nd);
  assert.ok(!(out?.description??'').includes(code),`${nd} → ${out?.description}`);
  assert.ok(!/bao mat|bảo mật|passcode|mat khau|pin/i.test(out?.description??''),`${nd} → ${out?.description}`);
 }
});

Deno.test('payload bất kỳ (getter/Proxy ném lỗi, chuỗi hỏng UTF-16) → null hoặc kết quả, không bao giờ ném',()=>{
 const throwing=new Proxy({},{get(){throw new Error('boom');},has(){throw new Error('boom');},ownKeys(){throw new Error('boom');}});
 const getter=Object.defineProperty({event:'sms.received'},'body',{get(){throw new Error('boom');}});
 for(const p of[throwing,getter])assert.equal(summarizeBankPayload(p as Record<string,unknown>),null);
 assert.doesNotThrow(()=>summarizeBankPayload(sms('VCB','\ud800 TK xxxx5847 +500,000VND \udfff ND: \ud83d')));
});

// --- Không phải biến động → null ---
Deno.test('OTP thuần → null',()=>assert.equal(summarizeBankPayload(
 sms('Vietcombank','Ma OTP cua Quy khach la 123456, hieu luc trong 3 phut. Tuyet doi KHONG cung cap OTP cho bat ky ai.')),null));

Deno.test('mã xác thực kèm số tiền chưa giao dịch (không dấu, không số dư) → null',()=>assert.equal(summarizeBankPayload(
 sms('TPBank','Ma xac thuc giao dich cua Quy khach la 654321 de thanh toan so tien 1,500,000 VND tai CUA HANG ABC. Tuyet doi khong chia se ma nay.')),null));

Deno.test('email quảng cáo → null (kể cả số tiền có dấu +)',()=>{
 assert.equal(summarizeBankPayload(email('ACB <news@acb.com.vn>','Ưu đãi tháng 10: hoàn tiền đến 500.000đ',
  'Mở thẻ ACB Visa ngay hôm nay để nhận ưu đãi hoàn tiền đến 500.000đ và miễn phí thường niên năm đầu. Chi tiết tại acb.com.vn. Hotline 1900 5454 86.')),null);
 assert.equal(summarizeBankPayload(sms('VPBank','VPBank uu dai: nhan ngay +50.000d khi gioi thieu ban be mo tai khoan VPBank NEO. Chi tiet: vpbank.com.vn')),null);
});

Deno.test('tin ngoại tệ (USD) → null toàn bộ (chỉ nhận VND)',()=>assert.equal(summarizeBankPayload(
 sms('Vietcombank','SD TK 1234xxxx5847 -25.00 USD luc 09-10-2026 10:20:30. SD 1,000.00 USD. Ref POS CUA HANG ABC SINGAPORE')),null));

Deno.test('tin thử → null; gateway.test luôn null dù body có số tiền',()=>{
 assert.equal(summarizeBankPayload(sms('iHome','Tin nhắn thử từ iHome Gateway lúc 10:20 09/10/2026')),null);
 assert.equal(summarizeBankPayload({event:'gateway.test',sender:'VCB',body:'TK xxxx5847 +500,000VND'}),null);
 assert.equal(summarizeBankPayload({event:'gateway.heartbeat',smsEnabled:true}),null);
});

Deno.test('payload rỗng / thiếu khoá / sai kiểu → null, không ném lỗi',()=>{
 const bad:unknown[]=[{},{event:'sms.received'},{event:'sms.received',sender:123,body:['TK xxxx5847 +500,000VND']},
  {event:'notification.received',packageName:null,title:null,body:{x:1}},{event:42,body:'TK xxxx5847 +500,000VND'},
  {event:'email.received',from:7,subject:false,body:12345},null,'sms.received',[]];
 for(const p of bad)assert.equal(summarizeBankPayload(p as Record<string,unknown>),null,JSON.stringify(p));
});

Deno.test('Bốn số cuối không lấy từ người chuyển, đối tác hoặc lời nhắn trong giao dịch', () => {
 for(const body of [
  'Nhận tiền từ TK 1234567891 +250000 VND',
  'Ghi có +250000 VND từ số tài khoản 1234xxxx7891',
  'Ghi có +250000 VND. TK nguồn: 1234xxxx7891',
  'Ghi có +250000 VND. Tài khoản người chuyển: 1234xxxx7891',
  'Ghi có +250000 VND. ND: Chuyển từ TK 1234567891',
  'Ghi có +250000 VND. ND: thanh toán hộ xxxx7891',
  'Ghi nợ -250000 VND đến số tài khoản 1234xxxx7891',
  'Ghi nợ -250000 VND. TK thụ hưởng: 1234xxxx7891',
  'Ghi có +250000 VND từ TK VCB 0000xxxx7891',
  'Ghi nợ -250000 VND. TK thụ hưởng: VCB 0000xxxx7891',
  'Ghi có +250000 VND từ TK MB Bank 0000xxxx7891',
  'Ghi có +250000 VND từ VCB TK 0000xxxx7891',
  'Ghi có +250000 VND. TK chuyển: 0000xxxx7891',
  'Ghi có +250000 VND. TK người gửi: 0000xxxx7891',
  'Ghi nợ -250000 VND. TK nhận tiền: 0000xxxx7891',
 ]) {
  const result = summarizeBankPayload(sms('ACB',body));
  assert.equal(result?.amount,250000,body);
  assert.equal(result?.account,null,body);
 }
});

Deno.test('Giữ tài khoản của chủ tin khi có cả hai bên và bỏ trường mâu thuẫn', () => {
 const ambiguous = summarizeBankPayload(sms('ACB','TK 12345678 và TK 98767891. 250000 VND'));
 assert.equal(ambiguous?.account,null);
 assert.equal(ambiguous?.amount,250000);
 const incoming = 'Nhận tiền từ TK 1234xxxx7891. TK 1234xxxx5678 +250000 VND';
 const outgoing = 'Chuyển từ TK 1234xxxx5678 đến TK 1234xxxx7891 -250000 VND';
 for(const body of [incoming, outgoing, 'TK 1234.5678 +250000 VND. ND: TK 1234xxxx7891']) {
  assert.equal(summarizeBankPayload(sms('ACB',body))?.account,'••5678',body);
 }
 assert.equal(summarizeBankPayload(sms('ACB','TK 12345678 +250000 VND. TK 98767891'))?.account,null);
 assert.equal(summarizeBankPayload(sms('ACB','Biến động số dư xxxx5678 +250000 VND'))?.account,'••5678');
});

Deno.test('Chọn tài khoản theo chiều của tin, không phụ thuộc thứ tự, dấu tách hoặc ngân hàng', () => {
 const from = ['TK nguồn: ACB - 1111xxxx1234', 'Từ TK tại VCB 1111xxxx1234', 'TK người chuyển tiền: 1111xxxx1234', 'TK gửi tiền: 1111xxxx1234'];
 const to = ['TK nhận: VCB 2222xxxx5678', 'Số tài khoản thụ hưởng: MB Bank - 2222xxxx5678', 'đến TK 2222xxxx5678', 'TK đích: 2222xxxx5678'];
 for (const sender of from) for (const recipient of to) {
  for (const fields of [sender + '. ' + recipient, recipient + '\n' + sender]) {
   for (const [prefix, account] of [['Ghi có +', '••5678'], ['Ghi nợ -', '••1234']]) {
    const body = prefix + '250000 VND. ' + fields;
    for (const payload of [sms('ACB',body),email('alert@acb.com.vn','Thông báo giao dịch',body),notif('com.vcb','VCB','Giao dịch',body)]) {
     const summary = summarizeBankPayload(payload);
     assert.equal(summary?.account,account,body);
     assert.equal(summary?.amount,250000,body);
    }
   }
  }
 }
});

Deno.test('dòng đầu Thay đổi số dư không che số tiền có dấu ở dòng sau',()=>{
 for(const [sign,direction] of [['+','in'],['-','out']]){
  const payload=notif('com.mb','MB','Thay đổi số dư',sign+'120.000 VND. SD: 880.000 VND');
  const event=summarizeBankPayload(payload);
  assert.equal(event?.amount,120000);
  assert.equal(event?.direction,direction);
  assert.equal(event?.balance,880000);
 }
});

Deno.test('Không lấy số của đối tác, số tiền, mã tham chiếu hoặc tài khoản chưa rõ vai trò', () => {
 assert.equal(summarizeBankPayload(sms('ACB','Ghi có vào TK +250000 VND')),null);
 for (const body of [
  'Ghi có +250000 VND. TK người chuyển tiền: 1111xxxx1234',
  'Ghi nợ -250000 VND. Số tài khoản thụ hưởng: VCB - 2222xxxx5678',
  'Ghi nợ -250000 VND. TK đích: 2222xxxx5678',
  'Ghi có +250000 VND. TK đối tác: 1111xxxx1234',
  'Ghi có +250000 VND. TK nguồn số 1111xxxx1234',
  'Ghi nợ -250000 VND. TK nhận tiền số: 2222xxxx5678',
  'Ghi nợ -250000 VND. TK thụ hưởng: Ngân hàng VCB - 2222xxxx5678',
  'Ghi có +250000 VND. TK người chuyển tiền (VND): 1111xxxx1234',
  'Ghi có +250000 VND. Mã giao dịch: 1111xxxx1234',
  'TK nhận +250000 VND',
  'Số tiền 250000 VND. TK nguồn: 1111xxxx1234. TK thụ hưởng: 2222xxxx5678',
 ]) {
  const summary = summarizeBankPayload(sms('ACB',body));
  assert.equal(summary?.amount,250000,body);
  assert.equal(summary?.account,null,body);
 }
});

Deno.test('Nội dung rỗng sau khi bỏ OTP vẫn không cung cấp số tài khoản', () => {
 for (const label of ['', 'TK 0000xxxx5678. ']) for (const detail of ['Mã OTP 674283. TK 1111xxxx1234', 'TK người nhận 1111xxxx1234. OTP 674283', 'Mã OTP 674283. TK 674283']) {
  const body = label + '-250000 VND. ND: ' + detail;
  const summary = summarizeBankPayload(email('alert@acb.com.vn','Xác thực giao dịch',body));
  assert.equal(summary?.account,label ? '••5678' : null,body);
  assert.equal(summary?.amount,250000,body);
  assert.ok(!summary?.description?.includes('674283'));
 }
});

Deno.test('Yêu cầu OTP còn chờ xác thực không phải thông báo tiền vào, tiền ra', () => {
 for (const body of [
  'OTP 674283 để xác nhận GD -250000 VND.',
  'OTP 674283 để xác thực CK +250000 VND.',
  'OTP 674283 cho giao dịch chuyển tiền -250000 VND. Hiệu lực trong 2 phút.',
  'Mã OTP: 674283. Giao dịch -250000 VND đang chờ duyệt.',
  'Vui lòng xác nhận giao dịch -250000 VND bằng OTP 674283',
  'Mã OTP 674283. Chờ xác nhận chuyển tiền. Số tiền -250000 VND.',
  'Mã xác thực: 674283. Chờ xác nhận. TK 0000xxxx5678 -250000 VND.',
  'OTP 674283 để xác nhận giao dịch ghi có 250000 VND.',
  'Mã OTP 674283. Xác nhận chuyển tiền tới TK 1111xxxx1234. Số tiền 250000 VND. Số dư 2000000 VND.',
 ]) assert.equal(summarizeBankPayload(sms('ACB',body)),null,body);
 const posted = summarizeBankPayload(sms('ACB','TK 0000xxxx5678 +250000 VND. ND: Chờ xác nhận giao dịch. OTP 674283'));
 assert.equal(posted?.account,'••5678');
 assert.equal(posted?.amount,250000);
});

Deno.test('Giữ tin đã hoàn tất hoặc kèm cảnh báo, bỏ mã ở dòng sau và trước nhãn', () => {
 for (const body of [
  'TK 0000xxxx5678 +250000 VND. Mã xác nhận giao dịch 123456. Liên hệ ngân hàng để xác nhận thông tin.',
  'Không cần nhập OTP để nhận tiền. TK 12345678 +250000 VND. Số dư 2000000 VND.',
  'TK 0000xxxx5678 +250000 VND. ND: Mua hàng. | Không chia sẻ OTP để nhận tiền. SD: 12345678',
  'TK 0000xxxx5678 ghi nợ -250000 VND thành công. Số dư 2000000 VND. Xác nhận chuyển tiền thành công bằng OTP 674283.',
  'TK 0000xxxx5678 -250000 VND. OTP của bạn là\n674283',
  'TK 0000xxxx5678 -250000 VND. ND: 674283. Mã OTP của bạn.',
  'TK 0000xxxx5678 -250000 VND. ND: 674283, mã xác nhận giao dịch.',
  'TK 0000xxxx5678 -250000 VND. ND: 674283. Đây là mã OTP của bạn.',
 ]) {
  const summary = summarizeBankPayload(sms('ACB',body));
  assert.equal(summary?.amount,250000,body);
  assert.equal(summary?.account,'••5678',body);
  assert.ok(!summary?.description?.includes('674283'),body);
 }
});

Deno.test('Tin có mã xác thực không lấy mã xuống dòng hay tách cụm làm mô tả', () => {
 for (const label of ['Mã OTP giao dịch của bạn là', 'Mã xác thực', 'Mã bảo mật', 'Mã kích hoạt', 'Verification code', 'One-time code', 'PIN']) {
  for (const digits of ['674283', '674 283', '674-283']) {
   for (const detail of [label + '\n' + digits, 'ND: ' + digits + '. ' + label, 'ND: ' + digits + '\n' + label]) {
    const body = 'TK 0000xxxx5678 -250000 VND. ' + detail;
    const summary = summarizeBankPayload(sms('ACB',body));
    assert.equal(summary?.amount,250000,body);
    assert.equal(summary?.account,'••5678',body);
    assert.equal(summary?.description,null,body);
   }
  }
 }
});

Deno.test('Nhãn số dư tài khoản có đơn vị tiền không tạo tài khoản giả hoặc giao dịch mới', () => {
 const app = (body: string) => notif('com.mbmobile','MB Bank','Thông báo biến động số dư',body);
 for (const label of ['Số dư tài khoản', 'Số dư TK', 'SD TK']) {
  for (const value of ['12.345.678 VND', '12,345,678VND', '12345678 đ', '12345678 đồng', '12345678 ₫']) {
   const balance = label + ': ' + value;
   assert.equal(summarizeBankPayload(app(balance)), null, balance);
   for (const account of ['', 'TK 0xxx5847|']) {
    const body = account + 'GD: +120,000VND 09/10/26 12:30|' + balance + '|ND: PHONG 101';
    const s = summarizeBankPayload(app(body));
    assert.equal(s?.account, account ? '••5847' : null, body);
    assert.equal(s?.amount, 120000, body);
    assert.equal(s?.balance, 12345678, body);
    assert.equal(s?.direction, 'in', body);
   }
  }
 }
});

Deno.test('Phân biệt số tài khoản đứng trước dấu hai chấm và tiền nằm sau nó', () => {
 for (const account of ['12345', '001122334455', '0xxx5847']) {
  const balance = 'Số dư TK ' + account + ': 880.000 VND';
  assert.equal(summarizeBankPayload(sms('MBBANK',balance)),null,balance);
  const s = summarizeBankPayload(sms('MBBANK','GD: -120,000 VND | ' + balance));
  assert.equal(s?.account,'••' + account.slice(-4),balance);
  assert.equal(s?.balance,880000,balance);
  assert.equal(s?.amount,120000,balance);
  assert.equal(s?.direction,'out',balance);
 }
 for (const label of ['Số dư TK: 12345678','Số dư tài khoản: 12.345.678','SD TK: VND 12345678']) {
  const s = summarizeBankPayload(sms('VCB','GD: +120,000VND | ' + label));
  assert.equal(s?.account,null,label);
  assert.equal(s?.amount,120000,label);
 }
 const original = summarizeBankPayload(sms('VCB','Số dư TK 001122334455 +120,000VND. SD: 880,000VND'));
 assert.equal(original?.amount,120000);
 assert.equal(original?.account,'••4455');
 assert.equal(original?.balance,880000);
});

Deno.test('Giữ tiền biến động có dấu sau tài khoản khi có số dư riêng phía sau', () => {
 for (const [body,direction,account] of [
  ['Số dư TK 0xxx5847: +120.000 VND SD: 880.000 VND','in','••5847'],
  ['Số dư TK 0xxx5847:+120.000 VND SD TK: 880.000 VND','in','••5847'],
  ['Số dư TK 0011223344: -120.000 VND. Số dư sau GD: 880.000 VND','out','••3344'],
 ] as const) {
  const s = summarizeBankPayload(sms('VCB',body));
  assert.equal(s?.direction,direction,body);
  assert.equal(s?.amount,120000,body);
  assert.equal(s?.balance,880000,body);
  assert.equal(s?.account,account,body);
 }
 assert.equal(summarizeBankPayload(sms('VCB','Số dư TK 0011223344: -120.000 VND')),null);
});

Deno.test('Số dư sau nội dung, thiếu dấu hai chấm hoặc xuống dòng không lộ tài khoản hay số tiền', () => {
 const nested = summarizeBankPayload(sms('VCB','GD: +120.000 VND|Ref REF1 Ref REF2 ND: PHONG 101. Số dư TK: 880.000 VND'));
 assert.equal(nested?.description,'PHONG 101');
 for (const [label,account] of [
  ['Số dư tài khoản 12.345.678 VND',null],
  ['SD TK:\n12.345.678 VND',null],
  ['Số dư tài khoản 0011223344: 12.345.678 VND','••3344'],
  ['SD TK 0xxx5847: 12.345.678 VND','••5847'],
 ] as const) {
  for (const description of ['','ND: PHONG 101. ']) {
   const body = 'GD: +120.000 VND|' + description + label;
   const s = summarizeBankPayload(sms('VCB',body));
   assert.equal(s?.amount,120000,body);
   assert.equal(s?.balance,12345678,body);
   assert.equal(s?.account,account,body);
   assert.equal(s?.description,description ? 'PHONG 101' : null,body);
  }
 }
});

Deno.test('Không cộng giao dịch lỗi, đang chờ hay nạp thuê bao. Giữ tin thật kể cả ngân hàng lạ và ND trùng từ khóa', () => {
 for (const state of ['thất bại','không thành công','đang xử lý','đang chờ duyệt','đã hủy','pending','failed']) {
  const body = 'Giao dịch ' + state + '. Ghi nợ 2.500.000 VND. TK 0xxx5847. Số dư TK: 880.000 VND';
  assert.equal(summarizeBankPayload(sms('MBBANK',body)),null,body);
 }
 assert.equal(summarizeBankPayload(sms('MBBANK','GD: thất bại | Ghi nợ 2.500.000 VND | Số dư TK: 880.000 VND')),null);
 assert.equal(summarizeBankPayload(sms('TELCO','Nạp tiền +50.000đ. Số dư thuê bao 100.000đ')),null);
 for (const [amount,direction] of [['+120.000','in'],['-120.000','out']] as const) {
  const body = 'TK 0xxx5847 ' + amount + ' VND. SD: 880.000 VND. ND: Nạp tiền số dư thuê bao, giao dịch thất bại đang xử lý';
  const s = summarizeBankPayload(sms('NganHangMoi',body));
  assert.equal(s?.direction,direction,body);
  assert.equal(s?.amount,120000,body);
  assert.equal(s?.bank,null,body);
  assert.equal(s?.description,'Nạp tiền số dư thuê bao, giao dịch thất bại đang xử lý',body);
 }
});

Deno.test('Không dùng số dư trần làm số TK, giữ TK đứng trước biến động có dấu', () => {
 for (const field of ['Số dư TK 12.345.678','SD TK 12345678','Số dư tài khoản 12,345,678 | ND: PHONG 101','Số dư TK 12.345.678\nND: PHONG 101']) {
  const body = 'GD +500.000 VND | ' + field;
  const s = summarizeBankPayload(sms('VCB',body));
  assert.equal(s?.amount,500000,body);
  assert.equal(s?.account,null,body);
  assert.equal(s?.balance,null,body);
 }
 for (const direction of ['+','-']) {
  const body = 'SD TK 1234567890 ' + direction + '120.000 VND. SD: 880.000 VND';
  const s = summarizeBankPayload(sms('VCB',body));
  assert.equal(s?.account,'••7890',body);
  assert.equal(s?.amount,120000,body);
  assert.equal(s?.direction,direction === '+' ? 'in' : 'out',body);
  assert.equal(s?.balance,880000,body);
 }
});

Deno.test('Trạng thái từ chối của ngân hàng khác với lời nhắn trong giao dịch thật', () => {
 const info = summarizeBankPayload(sms('VCB','GD: +500.000 VND. Liên hệ ngân hàng để từ chối nhận tin.'));
 assert.equal(info?.amount,500000);
 for (const state of [
  'Trạng thái: từ chối','Tình trạng: bị từ chối','Giao dịch đã bị từ chối','GD: từ chối',
  'Trạng thái GD: bị từ chối','Giao dịch chưa thành công','GD không được chấp nhận','Giao dịch bị hủy',
 ]) {
  const body = 'GD: +500.000 VND. ' + state;
  assert.equal(summarizeBankPayload(sms('VCB',body)),null,body);
  const posted = summarizeBankPayload(sms('VCB','GD: +500.000 VND | ND: Hoàn tiền. ' + state));
  assert.equal(posted?.amount,500000,state);
  assert.equal(posted?.direction,'in',state);
  assert.equal(posted?.description,'Hoàn tiền. ' + state,state);
 }
});

Deno.test('Bỏ thông báo cộng tiền điện thoại, giữ giao dịch trả cước thật và tiền vào ngân hàng', () => {
 for (const body of [
  'Quý khách được cộng +50000đ vào tài khoản di động',
  'Bạn vừa được cộng 50.000 VNĐ vào TK điện thoại',
  'Quý khách đã được cộng +50,000 VND vào tài khoản thuê bao',
  'Bạn được cộng: + 50.000 ₫ vào tài khoản di động',
 ]) assert.equal(summarizeBankPayload(sms('Viettel',body)),null,body);
 for (const body of [
  'Ghi nợ 50.000 VND. TK 0xxx5847. ND: Trả cước tài khoản di động Viettel',
  'Ghi nợ 50.000 VND để nạp tiền vào tài khoản di động. TK 0xxx5847',
  'TK 0xxx5847 -50.000 VND. ND: Quý khách được cộng +50000đ vào tài khoản di động',
 ]) {
  const posted = summarizeBankPayload(sms('VCB',body));
  assert.equal(posted?.amount,50000,body);
  assert.equal(posted?.direction,'out',body);
 }
 const credit = summarizeBankPayload(sms('VCB','Quý khách được cộng +50000đ vào tài khoản ngân hàng'));
 assert.equal(credit?.direction,'in');
 assert.equal(credit?.amount,50000);
});

Deno.test('tiêu đề báo số dư chung không biến quảng cáo thành tiền vào',()=>{
 for(const title of ['Biến động số dư','Thay đổi số dư','Thông báo biến động số dư']){
  for(const text of ['Khuyến mãi +50.000 đ','Ưu đãi +50.000 VND khi giới thiệu bạn','Giảm giá +50.000 VND']){
   assert.equal(summarizeBankPayload(notif('com.mb','MB',title,text)),null,title+' '+text);
   assert.equal(summarizeBankPayload(email('MB',title,text)),null,title+' '+text);
  }
  for(const text of ['TK 0xxx5847 +120.000 VND. ND: Ưu đãi phòng 33',
    'Ghi có +120.000 VND. Khuyến mãi khách mới', '+120.000 VND. SD: 880.000 VND. Ưu đãi tháng 10',
    '+120.000 VND. ND: Thanh toan voucher', 'Hoàn tiền +120.000 VND']){
   const posted=summarizeBankPayload(notif('com.mb','MB',title,text));
   assert.equal(posted?.direction,'in',title+' '+text);assert.equal(posted?.amount,120000,text);
  }
 }
});

Deno.test('Không coi điều kiện nhận quà là tiền vào dù ngân hàng gửi thông báo', () => {
 const offers = [
  ['🎁 Tặng đến 20 cổ phiếu!', '📲 Mở app - Nhận 2 cổ phiếu\n💸 Giao dịch 15 triệu - Nhận thêm 18 cổ phiếu\n👉 Tham gia ngay!'],
  ['🔥 Tặng bạn cổ phiếu', '✅ Mở mới tặng 3 cổ phiếu, giao dịch 7 triệu tặng thêm 12 cổ phiếu\n🚀 MỞ TÀI KHOẢN ngay'],
  ['Biến động số dư', 'Nhan 2 co phieu, giao dich 7.000.000 VND tang them 5 co phieu'],
  ['MB', 'Nhận quà khi giao dịch 500.000 VND. Tham gia ngay!'],
  ['MB', 'Nhận ngay 60.000đ khi giao dịch 800.000 VND'],
  ['MB', 'Nhận ngay 60.000đ cho mỗi giao dịch 800.000 VND'],
  ['MB', 'Nhận ngay quà trị giá 60.000 VND khi giao dịch 800.000 VND'],
  ['Nhận thưởng', 'Giao dịch +800.000 VND để nhận thêm 2 cổ phiếu'],
  ['MB', 'Tặng 60.000 VND khi giao dịch 800.000 VND'],
  ['MB', 'Giao dịch 800.000 VND nhận thưởng 60.000 VND'],
  ['MB', 'Giao dịch 3 lần để nhận thưởng'],
  ['MB', 'Nhận tới 20 cổ phiếu khi giao dịch 15 triệu trở lên'],
  ['Tặng tới 20 cổ phiếu', 'Giao dịch 15 triệu trở lên'],
  ['MB', 'Nhận 2 CP MBB khi giao dịch 15 triệu trong tháng 12'],
  ['MB', 'Nhận lên tới 20 cổ phiếu khi giao dịch 15.000.000 VND trở lên'],
  ['MB', 'Nhận 2 CP MBB khi giao dịch 15.000.000 VND trong tháng 12'],
 ];
 for (const [title, body] of offers) {
  for (const payload of [notif('com.mbmobile','MB',title,body), sms('MB',title+'\n'+body),
   email('news@mbbank.com.vn',title,body.normalize('NFD'))]) {
   assert.equal(summarizeBankPayload(payload),null,body);
  }
 }
});

Deno.test('Không đọc phần số trước chữ triệu hay số lượt thành số đồng', () => {
 for (const text of ['Giao dịch 15 triệu', 'Giao dich 2,5 trieu dong', 'GD: 4 lượt', 'Giao dịch 2 cổ phiếu',
  'Giao dịch 15 triệu trở lên', 'Giao dịch 15 triệu trong tháng 12', 'Giao dich 9 trieu moi tuan']) {
  assert.equal(summarizeBankPayload(sms('MB',text)),null,text);
 }
});

Deno.test('Giữ tiền và số dư trước tên người, không thay khoản báo có bằng phí', () => {
 for (const note of ['TRIEU VAN AN CHUYEN TIEN', 'LAN TRA TIEN PHONG', 'NGAN NGUYEN CK']) {
  const body = 'TK ****5678 | Ghi có 120000 '+note+' | Phí 5000 VND | SD: 880000 '+note;
  const summary = summarizeBankPayload(sms('MB',body));
  assert.equal(summary?.amount,120000,note);
  assert.equal(summary?.balance,880000,note);
  assert.equal(summary?.direction,'in',note);
 }
 for (const [title,body] of [
  ['Bạn đã nhận thưởng!', 'Ghi có TK ****5678 +120.000 VND'],
  ['MB', 'TK ****5678 | Số dư tăng 120.000 VND khi giao dịch thành công. SD: 880000 VND'],
 ]) {
  const summary = summarizeBankPayload(notif('com.mbmobile','MB',title,body));
  assert.equal(summary?.amount,120000,body);
  assert.equal(summary?.direction,'in',body);
 }
});

Deno.test('Giữ báo có, báo nợ khi lời nhắn hay chân thư nhắc tới quà', () => {
 for (const sign of ['+', '-']) {
  const note = 'Tặng bạn cổ phiếu. Mở tài khoản ngay';
  const tx = 'TK 0xxx5847|GD: '+sign+'120.000 VND|SD: 880.000 VND|ND: '+note;
  const s = summarizeBankPayload(notif('com.mbmobile','MB','Biến động số dư',tx));
  assert.equal(s?.direction,sign === '+' ? 'in' : 'out');
  assert.equal(s?.amount,120000);
  assert.equal(s?.description,note);
 }
 const letter = 'Ghi có +120.000 VND. SD: 880.000 VND\nTặng bạn cổ phiếu. Tham gia ngay!';
 const s = summarizeBankPayload(email('alert@mbbank.com.vn','Thông báo',letter));
 assert.equal(s?.direction,'in');
 assert.equal(s?.amount,120000);
 const reward = summarizeBankPayload(notif('com.mbmobile','MB','Bạn đã nhận thưởng!',
  'TK ****5678 +120.000 VND. SD: 880.000 VND'));
 assert.equal(reward?.amount,120000);
 assert.equal(reward?.direction,'in');
 assert.equal(reward?.balance,880000);
 const small = summarizeBankPayload(sms('MB','TK ****5678 | GD: +500 LAN TRA TIEN | SD: 880000 VND'));
 assert.equal(small?.amount,500);
 for (const body of ['GD: +120000\nLAN CHUYEN KHOAN', 'GD: +120000 LAN CK', 'GD: +120000 NGAN CK',
  'Ghi có 120000 LAN CK', 'Ghi có 120000 NGAN CHUYEN KHOAN', 'Ghi có 120000 TRIEU CHUYEN TIEN',
  'GD: +120.000 VND\nTham gia ngay!',
  'Ghi có TK ****5678 +120000 VND. Giao dịch 900.000 VND nhận 7 cổ phiếu. Tham gia ngay!']) {
  const posted = summarizeBankPayload(sms('MB',body));
  assert.equal(posted?.amount,120000,body);
  assert.equal(posted?.direction,'in',body);
 }
});

Deno.test('biến động trên tài khoản ghi ở tiêu đề và tiền ở dòng sau',()=>{
 for(const title of ['Biến động số dư TK 1234567890','Thay đổi số dư tài khoản 1234567890']){
  for(const body of ['GD: +500.000 VND. SD: 880.000 VND','Ghi có +500.000 VND. SD: 880.000 VND']){
   const posted=summarizeBankPayload(notif('com.mb','MB',title,body));
   assert.equal(posted?.account,'••7890');
   assert.equal(posted?.direction,'in');
   assert.equal(posted?.amount,500000);
   assert.equal(posted?.balance,880000);
  }
 }
});
