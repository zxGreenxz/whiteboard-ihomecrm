// @vitest-environment jsdom
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
const h = vi.hoisted(()=>({rpc:vi.fn(),bonus:vi.fn(),tick:vi.fn(),complete:vi.fn(),close:vi.fn(),session:{session_id:'session-demo',type:'QUICK',started_at:'2026-09-30T01:00:00Z',slot_counts:{},dwell_seconds:0,reqs:{dwell_min_seconds:0,photos_min:2},photos_count:0,checklist:[]}}));
// Dùng bộ đọc URL thật, chỉ giả biên ký và truy vấn ảnh được phép xem.
const files = vi.hoisted(() => ({ from: vi.fn(), sign: vi.fn(), paths: vi.fn() }));
vi.mock('@/lib/signedUrlBatcher', () => ({ createSignedUrlBatched: files.sign }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  rpc: h.rpc, from: files.from,
  storage: { from: (bucket: string) => ({
    getPublicUrl: (path: string) => ({ data: { publicUrl: publicBase + bucket + '/' + path } }),
  }) },
} }));
const publicBase = (import.meta.env.VITE_SUPABASE_URL || 'https://qa-test.supabase.co') + '/storage/v1/object/public/';
const saved = publicBase + 'job-attachments/00000000-0000-4000-8000-000000000001/123-test-saved.jpg';
const signed = (path: string) => publicBase.replace('/public/', '/sign/') + 'job-attachments/' + path + '?token=demo';
const assertPhoto = async (src: string) => {
  const photo = await screen.findByAltText('Ảnh công việc');
  expect(photo.getAttribute('src')).toBe(src);
  expect(photo.closest('a')?.getAttribute('href')).toBe(src);
};
beforeEach(() => {
  files.from.mockReset().mockReturnValue({ select: () => ({ eq: files.paths }) });
  files.paths.mockReset();
  files.sign.mockReset().mockImplementation(async (bucket: string, path: string) =>
    bucket === 'job-attachments' ? signed(path) : null);
});
vi.mock('@/hooks/useAuth',()=>({useAuth:()=>({data:{id:'user-demo'}})}));
vi.mock('@/hooks/use-mobile',()=>({useIsMobile:()=>false}));
vi.mock('@/hooks/useJobs',()=>({useCompleteJob:()=>({mutateAsync:h.complete})}));
vi.mock('@/components/tasks/JobCaptureCamera',()=>({default:({open,onCaptured}:{open:boolean;onCaptured:(v:unknown,stored:unknown)=>void})=>open?<button onClick={()=>onCaptured({file:new File(['x'],'capture.jpg'),capturedAt:new Date().toISOString()},{url:'done.jpg'})}>Dùng ảnh thử</button>:null}));
vi.mock('@/components/ui/storage-image',()=>({StorageImage:({value}: {value:string})=><img alt="Ảnh đã lưu" src={value}/>}));
vi.mock('@/lib/salaryBonusNotify',()=>({awardAndNotifyJobBonus:h.bonus}));
vi.mock('@/hooks/useV5TickFromJob',()=>({v5TickFromJob:h.tick}));
vi.mock('@/lib/authSession',()=>({getSessionUserId:async()=> 'user-demo'}));
vi.mock('@/hooks/useMyDay',()=>({useStartInspection:()=>({mutateAsync:async()=>h.session}),useSubmitInspectionPhoto:()=>({mutateAsync:vi.fn()}),useCompleteInspection:()=>({mutateAsync:vi.fn()}),useReportDeviceIssue:()=>({mutateAsync:vi.fn()}),fetchGeoOkCount:async()=>0,sha256File:vi.fn(),useMyMissions:()=>({data:[]}),useMyOpenInspections:()=>({data:[]})}));
vi.mock('@/components/materials/MaterialUsageSection',()=>({default:({jobId}:{jobId:string})=><span>Vật tư của {jobId}</span>}));
import { useAcceptanceGeofenceConfig } from '../useAcceptanceGeofence';
import TaskCompleteDialog from '@/components/tasks/TaskCompleteDialog';
import InspectionRunner from '@/components/inspections/InspectionRunner';
let client:QueryClient;
beforeEach(()=>{h.rpc.mockReset();h.close.mockReset();client=new QueryClient({defaultOptions:{queries:{retry:false,gcTime:0}}});});
afterEach(()=>{cleanup();client.clear();});
const wrapper=({children}:{children:ReactNode})=><QueryClientProvider client={client}>{children}</QueryClientProvider>;
it('RPC error stays an error instead of becoming a saved default configuration',async()=>{
 const original={code:'42501',message:'permission denied for table settings'};
 h.rpc.mockResolvedValue({data:null,error:original});
 const {result}=renderHook(()=>useAcceptanceGeofenceConfig(),{wrapper});
 await waitFor(()=>expect(result.current.isError).toBe(true));
 expect(result.current.error).toBe(original);expect(result.current.data).toBeUndefined();
});
it.each([null, {}, {enabled:true,radius_m:null}])('missing configuration %j is not treated as loaded default',async data=>{
 h.rpc.mockResolvedValue({data,error:null});
 const {result}=renderHook(()=>useAcceptanceGeofenceConfig(),{wrapper});
 await waitFor(()=>expect(result.current.isError).toBe(true));
});
it.each([{enabled:true,radius_m:70},{enabled:false,radius_m:120}])('valid SQL configuration %j remains valid',async data=>{
 h.rpc.mockResolvedValue({data,error:null});
 const {result}=renderHook(()=>useAcceptanceGeofenceConfig(),{wrapper});
 await waitFor(()=>expect(result.current.isSuccess).toBe(true));
 expect(result.current.data).toEqual({enabled:data.enabled,radiusM:data.radius_m});
});
it('task completion keeps photos and shows configuration retry on read failure',async()=>{
 h.rpc.mockResolvedValueOnce({data:null,error:new Error('Failed to fetch')});
 render(<TaskCompleteDialog open onOpenChange={h.close} onSuccess={()=>{}} job={{id:'job-demo',title:'Kiểm tra phòng',code:'CV1',attachments:[saved],buildings:null} as never}/>,{wrapper});
 await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('Chưa tải được cấu hình kiểm tra vị trí'));
 await assertPhoto(signed(saved.split('job-attachments/')[1]!));
 expect(h.close).not.toHaveBeenCalled();
 h.rpc.mockResolvedValueOnce({data:{enabled:true,radius_m:70},error:null});
 fireEvent.click(screen.getByRole('button',{name:'Tải lại'}));
 await waitFor(()=>expect(screen.queryByRole('alert')).toBeNull());
 await assertPhoto(signed(saved.split('job-attachments/')[1]!));
 expect(files.from).not.toHaveBeenCalled();
});
const jobId = '00000000-0000-4000-8000-000000000002';
const key = '00000000-0000-4000-8000-000000000001/jobs/' + jobId + '/x.jpg';
function openPhotos(attachments: string[]) {
  h.rpc.mockResolvedValue({data:{enabled:true,radius_m:70},error:null});
  render(<TaskCompleteDialog open onOpenChange={h.close} onSuccess={()=>{}}
    job={{id:jobId,title:'Kiểm tra phòng',code:'CV1',attachments,buildings:null} as never}/>,{wrapper});
}
it('đọc chung một lần, chỉ ký khoá trùng ảnh của việc, gửi nguyên giá trị cũ khi hoàn thành', async () => {
  h.complete.mockClear();
  files.paths.mockResolvedValue({data:[{storage_path:key}],error:null});
  const attachments = [key, key.replace('x.jpg','missing.jpg')];
  openPhotos(attachments);
  await assertPhoto(signed(key));
  expect(files.from).toHaveBeenCalledExactlyOnceWith('job_photos');
  expect(files.paths).toHaveBeenCalledExactlyOnceWith('job_id', jobId);
  expect(files.sign).toHaveBeenCalledExactlyOnceWith('job-attachments', key, expect.any(Number));
  expect(screen.getByText('Không xác định được tệp công việc.')).toBeTruthy();
  fireEvent.click(screen.getByText('Chụp ảnh & hoàn thành'));
  fireEvent.click(screen.getByText('Dùng ảnh thử'));
  await screen.findByText('Thêm / sửa vật tư');
  expect(h.complete).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    id:jobId, completion_attachments:[...attachments,'done.jpg'],
  }));
});
it('tên trần, khoá sai việc hoặc đường dẫn không hợp lệ không được ký và không có nút thử lại', async () => {
  const bad = ['saved.jpg', key.replace(jobId,'00000000-0000-4000-8000-000000000003'),
    key.replace('x.jpg','..'), key.replace('x.jpg','../x.jpg'), 'javascript:demo'];
  openPhotos(bad);
  expect(screen.getAllByText('Không xác định được tệp công việc.')).toHaveLength(bad.length);
  expect(screen.queryByRole('button',{name:/Thử lại/})).toBeNull();
  expect(screen.queryByRole('link')).toBeNull();
  expect(files.from).not.toHaveBeenCalled();
  expect(files.sign).not.toHaveBeenCalled();
});
it('thử lại khi truy vấn ảnh lỗi, chỉ ký sau khi đối chiếu được', async () => {
  files.paths.mockResolvedValueOnce({data:null,error:new Error('timeout')})
    .mockResolvedValueOnce({data:[{storage_path:key}],error:null});
  openPhotos([key]);
  const retry = await screen.findByRole('button',{name:'Không kiểm tra được ảnh · Thử lại'});
  expect(files.sign).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await assertPhoto(signed(key));
  expect(files.paths).toHaveBeenCalledTimes(2);
});
it('inspection session remains visible beside configuration error',async()=>{
 h.rpc.mockResolvedValue({data:null,error:new Error('Failed to fetch')});
 render(<InspectionRunner open onOpenChange={h.close} buildingId="building-demo" buildingName="Tòa Demo" type="QUICK"/>,{wrapper});
 await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('Chưa tải được cấu hình kiểm tra vị trí'));
 expect(screen.getByRole('button',{name:'Hoàn tất'})).toBeTruthy();
 expect(h.close).not.toHaveBeenCalled();
});
it.each([true,false])('vật tư tách khỏi nghiệm thu, kể cả khi chưa xác nhận được ngày công (tick=%s)',async ok=>{
 vi.clearAllMocks();
 h.rpc.mockResolvedValue({data:{enabled:true,radius_m:70},error:null});
 if(!ok)h.tick.mockRejectedValueOnce(new Error('timeout'));
 const refresh=vi.fn();
 render(<TaskCompleteDialog open onOpenChange={h.close} onSuccess={refresh} job={{id:'job-demo',title:'Kiểm tra phòng',code:'CV1',attachments:['saved.jpg'],buildings:null} as never}/>,{wrapper});
 expect(screen.queryByText('Thêm / sửa vật tư')).toBeNull();
 fireEvent.click(screen.getByText('Chụp ảnh & hoàn thành'));fireEvent.click(screen.getByText('Dùng ảnh thử'));
 const add=await screen.findByText('Thêm / sửa vật tư');
 await waitFor(()=>expect(add.hasAttribute('disabled')).toBe(false));
 if(!ok)expect(screen.getByRole('alert').textContent).toContain('Chưa xác nhận được ngày công');
 expect(h.complete).toHaveBeenCalledWith(expect.objectContaining({id:'job-demo',completion_attachments:['saved.jpg','done.jpg']}));
 expect(refresh).not.toHaveBeenCalled();
 fireEvent.click(add);expect(await screen.findByText('Vật tư của job-demo')).toBeTruthy();
 fireEvent.click(screen.getByText('Đóng'));fireEvent.click(screen.getByText('Xong'));
 expect(refresh).toHaveBeenCalledOnce();
 for(const fn of [h.complete,h.bonus,h.tick])expect(fn).toHaveBeenCalledOnce();
});
