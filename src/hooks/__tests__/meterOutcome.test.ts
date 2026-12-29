// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const io = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('@tanstack/react-query', () => ({ useQuery: (config: unknown) => config, useMutation: (config: unknown) => config, useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: io }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: vi.fn().mockResolvedValue({ id: 'user-1' }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org-1' }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
import { useUnrecordedMeters, useCreateMeter, useUpdateMeter, useDeleteMeter } from '../useMeters';
beforeEach(()=>{localStorage.clear();localStorage.setItem('ihomecrm.selectedOrganizationId','org-1');});
afterEach(() => { io.from.mockReset(); io.rpc.mockReset(); });

it('không coi RPC công tơ chưa chốt null là không có công tơ', async () => {
  io.rpc.mockResolvedValue({ data: null, error: null });
  await expect((useUnrecordedMeters({ month: '2026-09' }) as unknown as { queryFn: () => Promise<unknown> }).queryFn()).rejects.toThrow('Chưa xác nhận');
});

it('giữ đúng mã hiển thị của công tơ khi lọc ở form ghi chỉ số', async () => {
  io.rpc.mockResolvedValue({ error: null, data: [{
    meter_id: 'mid', code: 'CTD-A-L03', name: 'Điện A', room_name: 'L03',
    meter_type: 'ELECTRICITY', last_reading: 12, last_reading_date: '2026-11-30',
  }] });
  const query = useUnrecordedMeters({ buildingId: 'a', roomId: 'r', meterType: 'ELECTRICITY', month: '2026-12' });
  const rows = await (query as unknown as { queryFn: () => Promise<unknown> }).queryFn();
  expect(io.rpc).toHaveBeenCalledWith('get_meters_without_readings_v2', {
    p_building_id: 'a', p_room_id: 'r', p_meter_type: 'ELECTRICITY', p_month: '2026-12',
  });
  expect(rows).toEqual([expect.objectContaining({ meter_id: 'mid', meter_code: 'CTD-A-L03', last_reading: 12 })]);
});

it('xóa công tơ cần hàng trả về đúng ID', async () => {
  const chain = { update: vi.fn(), eq: vi.fn(), select: vi.fn(), single: vi.fn().mockResolvedValue({ data: null, error: null }) };
  chain.update.mockReturnValue(chain); chain.eq.mockReturnValue(chain); chain.select.mockReturnValue(chain); io.from.mockReturnValue(chain);
  await expect((useDeleteMeter() as unknown as { mutationFn: (id: string) => Promise<unknown> }).mutationFn('meter-1')).rejects.toThrow('Chưa xác nhận');
});

it('cập nhật công tơ cần hàng trả về đúng ID', async () => {
  const chain = { update: vi.fn(), eq: vi.fn(), select: vi.fn(), single: vi.fn().mockResolvedValue({ data: null, error: null }) };
  chain.update.mockReturnValue(chain); chain.eq.mockReturnValue(chain); chain.select.mockReturnValue(chain); io.from.mockReturnValue(chain);
  await expect((useUpdateMeter() as unknown as { mutationFn: (x: unknown) => Promise<unknown> }).mutationFn({ id: 'meter-1', updates: { code: 'CT-01' } })).rejects.toThrow('Chưa xác nhận');
});

it('tạo công tơ cần bản ghi mới được xác nhận sau khi tìm dịch vụ', async () => {
  const services = { select: vi.fn(), is: vi.fn(), order: vi.fn(), limit: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn().mockResolvedValue({ data: { id: 'service-1' }, error: null }) };
  services.select.mockReturnValue(services); services.is.mockReturnValue(services); services.order.mockReturnValue(services); services.limit.mockReturnValue(services); services.eq.mockReturnValue(services);
  const meter = { insert: vi.fn(), select: vi.fn(), single: vi.fn().mockResolvedValue({ data: null, error: null }) };
  meter.insert.mockReturnValue(meter); meter.select.mockReturnValue(meter);
  io.from.mockImplementation((table: string) => table === 'services' ? services : meter);
  await expect((useCreateMeter() as unknown as { mutationFn: (x: unknown) => Promise<unknown> }).mutationFn({ room_id: 'room-1', meter_type: 'ELECTRICITY', code: 'CT-01' })).rejects.toThrow('Chưa xác nhận');
  expect(services.eq).toHaveBeenCalledWith('organization_id', 'org-1');
});

// Đợt 9 (luật 5): tạo công tơ không giữ dấu nữa. Thiếu biên nhận vẫn là chưa rõ; lần sau gửi lại ĐÚNG mã công tơ cũ (khoá chính
// chặn công tơ thứ hai). Trước đợt 9: «missing created meter ID is durable and cannot replay after remount».
it('missing created meter ID stays unknown and the retry after remount re-sends the same client ID',async()=>{
 const service={select:vi.fn(),is:vi.fn(),order:vi.fn(),limit:vi.fn(),eq:vi.fn(),maybeSingle:vi.fn().mockResolvedValue({data:{id:'s1'},error:null})};for(const method of ['select','is','order','limit','eq'] as const)service[method].mockReturnValue(service);
 const writer={insert:vi.fn(),select:vi.fn(),single:vi.fn().mockResolvedValue({data:null,error:null})};writer.insert.mockReturnValue(writer);writer.select.mockReturnValue(writer);io.from.mockImplementation(table=>table==='services'?service:writer);
 const input={room_id:'r1',meter_type:'ELECTRICITY',code:'CT-1'};const useMeterMutation=()=>useCreateMeter() as unknown as {mutationFn:(input:unknown)=>Promise<unknown>};
 await expect(useMeterMutation().mutationFn(input)).rejects.toMatchObject({outcome:'unknown'});await expect(useMeterMutation().mutationFn(input)).rejects.toMatchObject({outcome:'unknown'});expect(writer.insert).toHaveBeenCalledTimes(2);expect(writer.insert.mock.calls[1][0].id).toBe(writer.insert.mock.calls[0][0].id);expect(Object.keys(localStorage).filter(key=>key.startsWith('ihome:financial-pending:'))).toEqual([]);
});
