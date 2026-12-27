import type {ComponentProps} from 'react';
// @vitest-environment jsdom
import {cleanup,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
const history=vi.hoisted(()=>({current:{data:undefined as unknown,isError:true,isLoading:false,error:{code:'42501'} as unknown,refetch:()=>{}}}));
vi.mock('@/hooks/useInvoiceHistory',()=>({useInvoiceHistory:()=>history.current}));
vi.mock('@/hooks/useAccounts',()=>({useAccounts:()=>({data:[],isError:false,isLoading:false})}));
import InvoiceHistoryDialog from '../InvoiceHistoryDialog';
afterEach(cleanup);
const invoice={id:'i1',invoice_number:'HD01'} as unknown as ComponentProps<typeof InvoiceHistoryDialog>['invoice'];
it('lỗi đọc lịch sử không thành Chưa có lịch sử',()=>{render(<InvoiceHistoryDialog open onOpenChange={()=>{}} invoice={invoice}/>);expect(screen.queryByText('Chưa có lịch sử chỉnh sửa.')).toBeNull();expect(screen.getByRole('alert')).toBeTruthy();});

// Lập phiếu thu rồi vài giây sau record_payment_gps ghi bốn cột collect_* (trigger
// _invoice_audit_income_expenses ghi nguyên dòng, bỏ updated_at). Toạ độ là số giả.
const receipt={code:'PT-QA',type:'INCOME',total_amount:1000,collect_lat:null,collect_lng:null,collect_distance_m:null,collect_geofence_status:null};
const gpsEntries=(gps:Record<string,unknown>)=>[
  {id:'a1',invoice_id:'i1',entity:'receipt',entity_id:'v1',action:'INSERT',actor_id:'u1',actor_name:'QA',before:null,after:receipt,changed_fields:null,created_at:'2026-12-18T02:00:00Z'},
  {id:'a2',invoice_id:'i1',entity:'receipt',entity_id:'v1',action:'UPDATE',actor_id:'u1',actor_name:'QA',before:receipt,after:{...receipt,...gps},changed_fields:Object.keys(gps),created_at:'2026-12-18T02:00:03Z'},
];
const showHistory=(gps:Record<string,unknown>)=>{
  history.current={data:gpsEntries(gps),isError:false,isLoading:false,error:null,refetch:()=>{}};
  render(<InvoiceHistoryDialog open onOpenChange={()=>{}} invoice={invoice}/>);
  return document.body.textContent??'';
};
it('ghi vị trí lúc thu: nhãn tiếng Việt, toạ độ không in số, phiếu vẫn đứng đầu nhóm',()=>{
  const text=showHistory({collect_lat:1.234567,collect_lng:2.345678,collect_distance_m:35,collect_geofence_status:'ok'});
  expect(screen.getByText('Lập phiếu thu')).toBeTruthy();
  expect(screen.getByText('Ghi vị trí lúc thu tiền')).toBeTruthy();
  expect(screen.getByText('Vị trí lúc thu tiền')).toBeTruthy();
  expect(screen.getByText('Tại toà nhà')).toBeTruthy();
  expect(screen.getByText('Cách toà nhà')).toBeTruthy();
  expect(screen.getByText('35 m')).toBeTruthy();
  expect(screen.getByText('Toạ độ lúc thu')).toBeTruthy();
  expect(screen.getByText('Đã ghi')).toBeTruthy();
  const rows=[...document.querySelectorAll('tbody tr')].map((r)=>r.querySelector('td')?.textContent);
  expect(rows).toEqual(['Cách toà nhà','Vị trí lúc thu tiền','Toạ độ lúc thu']);
  expect(text).not.toMatch(/1[.,]23|2[.,]34|collect_|trường kỹ thuật/);
  expect(text).not.toContain('Sửa phiếu thu');
});
it('toà chưa có toạ độ (ok, không khoảng cách) không nói là Tại toà nhà; ngoài phạm vi / bị từ chối ra chữ',()=>{
  showHistory({collect_lat:1.234567,collect_lng:2.345678,collect_geofence_status:'ok'});
  expect(screen.getByText('Đã lấy vị trí — toà chưa có toạ độ để đối chiếu')).toBeTruthy();
  expect(screen.queryByText('Tại toà nhà')).toBeNull();
  cleanup();
  showHistory({collect_lat:1.234567,collect_lng:2.345678,collect_distance_m:1250,collect_geofence_status:'out_of_range'});
  expect(screen.getByText('Ngoài phạm vi toà')).toBeTruthy();
  expect(screen.getByText('1.250 m')).toBeTruthy();
  cleanup();
  showHistory({collect_geofence_status:'gps_denied'});
  expect(screen.getByText('Máy không cho lấy vị trí')).toBeTruthy();
});
