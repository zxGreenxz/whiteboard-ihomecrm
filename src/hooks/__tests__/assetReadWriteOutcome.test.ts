// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const io = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('@tanstack/react-query', () => ({ useQuery: (config: unknown) => config, useMutation: (config: unknown) => config, useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: io }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: vi.fn().mockResolvedValue({ id: 'user-1' }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org-1' }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
import { useAssetHandovers, useAssetMovements, useAssetMaintenance, useCreateAsset, useUpdateAsset, useCreateAssetHandover, useCreateAssetMovement, useCreateAssetMaintenance, useUpdateAssetMaintenance } from '../useAssets';

beforeEach(()=>{localStorage.clear();localStorage.setItem('ihomecrm.selectedOrganizationId','org-1');});
afterEach(() => io.from.mockReset());
it.each([['bàn giao', useAssetHandovers], ['di chuyển', useAssetMovements], ['bảo trì', useAssetMaintenance]])('không coi dữ liệu %s null là chưa có bản ghi', async (_label, hook) => {
  const chain = { select: vi.fn(), order: vi.fn(), range: vi.fn(), eq: vi.fn() };
  chain.select.mockReturnValue(chain); chain.order.mockReturnValue(chain); chain.range.mockReturnValue(chain); chain.eq.mockReturnValue(chain);
  Object.assign(chain, { then: (resolve: (value: unknown) => void) => resolve({ data: null, error: null }) });
  io.from.mockReturnValue(chain);
  await expect((hook() as unknown as { queryFn: () => Promise<unknown> }).queryFn()).rejects.toThrow('Chưa xác nhận');
});

it.each([
  ['tạo tài sản', useCreateAsset, { name: 'Ghế' }],
  ['sửa tài sản', useUpdateAsset, { id: 'asset-1', name: 'Ghế' }],
  ['tạo bàn giao', useCreateAssetHandover, { contract_id: 'contract-1' }],
  ['ghi di chuyển', useCreateAssetMovement, { asset_id: 'asset-1' }],
  ['tạo bảo trì', useCreateAssetMaintenance, { asset_id: 'asset-1' }],
  ['sửa bảo trì', useUpdateAssetMaintenance, { id: 'maintenance-1', status: 'DONE' }],
])('%s cần response có ID trước success', async (_label, hook, input) => {
  const chain = { insert: vi.fn(), update: vi.fn(), eq: vi.fn(), select: vi.fn(), single: vi.fn().mockResolvedValue({ data: null, error: null }) };
  chain.insert.mockReturnValue(chain); chain.update.mockReturnValue(chain); chain.eq.mockReturnValue(chain); chain.select.mockReturnValue(chain);
  io.from.mockReturnValue(chain);
  await expect((hook() as unknown as { mutationFn: (value: unknown) => Promise<unknown> }).mutationFn(input)).rejects.toThrow('Chưa xác nhận');
});

// Đợt 9 (luật 5): tạo tài sản / bàn giao / di chuyển / bảo trì dùng mã do trình duyệt sinh, không giữ dấu. Trước đợt 9 test
// này tên «%s unknown receipt is durable and cannot be created again by a new hook» và chốt lần tạo sau bị chặn. Hàng rào
// giữ: biên nhận thiếu mã vẫn là chưa rõ (không báo xong); nay không khoá, hook mới gửi lại ĐÚNG mã cũ (khoá chính chặn trùng).
it.each([
 ['asset',useCreateAsset,{name:'Ghế'}],['handover',useCreateAssetHandover,{contract_id:'c1'}],['movement',useCreateAssetMovement,{asset_id:'a1'}],['maintenance',useCreateAssetMaintenance,{asset_id:'a1'}],
])('%s unknown receipt is not a success, does not lock, and a new hook resends the same client ID',async(_name,hook,input)=>{
 const writer={insert:vi.fn(),select:vi.fn(),single:vi.fn().mockResolvedValue({data:null,error:null})};writer.insert.mockReturnValue(writer);writer.select.mockReturnValue(writer);io.from.mockReturnValue(writer);
 const mutation=()=>hook() as unknown as {mutationFn:(input:unknown)=>Promise<unknown>};
 await expect(mutation().mutationFn(input)).rejects.toMatchObject({outcome:'unknown',repeatable:true});await expect(mutation().mutationFn(input)).rejects.toMatchObject({outcome:'unknown',repeatable:true});
 expect(writer.insert).toHaveBeenCalledTimes(2);
 const ids=writer.insert.mock.calls.map(call=>(call[0] as {id?:unknown}).id);
 expect(typeof ids[0]).toBe('string');expect(ids[1]).toBe(ids[0]);
 expect(localStorage.length).toBe(1);
});
it("đổi trạng thái bảo trì theo công ty và trạng thái trước đó, kiểm tra cả biên nhận", async () => {
  const old = { id: "mt-1", organization_id: "org-1", status: "PENDING" };
  const chain = { update: vi.fn(), eq: vi.fn(), select: vi.fn(), single: vi.fn() };
  for (const fn of [chain.update, chain.eq, chain.select]) fn.mockReturnValue(chain);
  io.from.mockReturnValue(chain);
  const { mutationFn } = useUpdateAssetMaintenance() as unknown as { mutationFn: (x: unknown) => Promise<unknown> };
  const input = { id: old.id, status: "COMPLETED", previousStatus: old.status };
  chain.single.mockResolvedValueOnce({ data: old, error: null });
  await expect(mutationFn(input)).rejects.toThrow("Chưa xác nhận");
  expect(chain.update).toHaveBeenCalledWith({ status: input.status });
  expect(chain.eq).toHaveBeenCalledWith("organization_id", old.organization_id);
  expect(chain.eq).toHaveBeenCalledWith("status", old.status);
  chain.single.mockResolvedValueOnce({ data: { ...old, status: "COMPLETED" }, error: null });
  await expect(mutationFn(input)).resolves.toMatchObject({ status: "COMPLETED" });
});
