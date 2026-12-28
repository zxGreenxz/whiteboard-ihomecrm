// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContractMeterBoundaryFields } from '../ContractMeterBoundaryFields';
import { ContractMeterBoundaryPanel } from '../ContractMeterBoundaryPanel';
const state=vi.hoisted(()=>({data:[{id:'meter-a',status:'ACTIVE',meter_type:'ELECTRICITY',code:'D01'}],isPending:false,isError:false}));
vi.mock('@/hooks/useMeters',()=>({useMeters:()=>({...state,refetch:vi.fn()})}));
const server=vi.hoisted(()=>({isError:false,data:null as unknown,save:vi.fn()}));
vi.mock('@/hooks/useContractMeterBoundaries',()=>({
  useContractMeterBoundaries:()=>({isPending:false,isError:server.isError,data:server.data,refetch:vi.fn()}),
  useReviseContractMeterBoundaries:()=>({isPending:false,mutateAsync:server.save}),
}));
afterEach(cleanup);
describe('physical handover fields',()=>{
  it('allows missing outgoing readings without inventing zero',async()=>{
    const changed=vi.fn();render(<ContractMeterBoundaryFields roomId="room-a" allowMissing onChange={changed} />);
    await waitFor(()=>expect(changed).toHaveBeenLastCalledWith({state:'MISSING',reason:expect.any(String)},false));
    expect(screen.queryByRole('spinbutton')).toBeNull();
  });
  it('requires an explicit incoming reading and treats zero as a real value',async()=>{
    const changed=vi.fn();render(<ContractMeterBoundaryFields roomId="room-a" onChange={changed} />);
    await waitFor(()=>expect(changed).toHaveBeenLastCalledWith(null,false));
    fireEvent.change(screen.getByRole('spinbutton'),{target:{value:'0'}});
    await waitFor(()=>expect(changed).toHaveBeenLastCalledWith({state:'VERIFIED',readings:[{meterId:'meter-a',reading:0,measuredAt:expect.any(String)}]},false));
    fireEvent.change(screen.getByRole('spinbutton'),{target:{value:''}});
    await waitFor(()=>expect(changed).toHaveBeenLastCalledWith(null,false));
  });
  // Codex soát lượt 4 (29/12/2026): ô giờ đo điền sẵn giờ hiện tại, nên chỉ báo «đã gõ giờ» khi người dùng sửa đúng ô đó.
  it('chỉ báo đã gõ giờ đo khi người dùng sửa ô giờ, xoá số nhập lại vẫn nhớ',async()=>{
    const changed=vi.fn();render(<ContractMeterBoundaryFields roomId="room-a" onChange={changed} />);
    fireEvent.change(screen.getByRole('spinbutton'),{target:{value:'120'}});
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({state:'VERIFIED'}),false);
    fireEvent.change(screen.getByLabelText('Thời điểm đo thực tế'),{target:{value:'2026-09-28T11:00'}});
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({state:'VERIFIED'}),true);
    fireEvent.change(screen.getByRole('spinbutton'),{target:{value:''}});
    expect(changed).toHaveBeenLastCalledWith(null,true);
  });
  // Codex soát lượt 5 (29/12/2026): mốc tải lại bị lỗi thì bộ ô được dựng lại với giờ hiện tại, mà khung ngoài vẫn nhớ là đã gõ giờ.
  it('gõ giờ rồi mốc tải lại bị lỗi, nhập lại số mà không gõ giờ: đối soát giữ nguyên giờ và bằng chứng đang ghi',async()=>{
    const measured_at='2026-09-28T03:00:30.000Z';
    server.save.mockReset().mockResolvedValue({});
    server.data={id:'set-1',revision:4,state:'REVIEW',history:[],effective_on:'2026-09-28',readings:[{id:'r1',meter_id:'meter-a',meter_code:'D01',meter_type:'ELECTRICITY',reading:1890,measured_at,evidence:'Ảnh đồng hồ'}]};
    const panel=()=><ContractMeterBoundaryPanel contractId="c1" roomId="room-a" canEdit exit={{state:'FINALIZED',current_kind:'EARLY_RETURN'}} />;
    const view=render(panel());
    fireEvent.click(screen.getByRole('button',{name:'Bổ sung / sửa chỉ số'}));
    fireEvent.change(screen.getByRole('spinbutton'),{target:{value:'1890'}});
    fireEvent.change(screen.getByLabelText('Thời điểm đo thực tế'),{target:{value:'2026-09-28T11:00'}});
    server.isError=true;view.rerender(panel());
    expect(screen.getByRole('alert').textContent).toContain('Không tải được chỉ số bàn giao');
    server.isError=false;view.rerender(panel());
    fireEvent.change(screen.getByRole('spinbutton'),{target:{value:'1890'}});
    fireEvent.change(screen.getByLabelText('Lý do bổ sung / sửa'),{target:{value:'Đọc lại đồng hồ'}});
    fireEvent.click(screen.getByRole('button',{name:'Lưu chỉ số đã kiểm tra'}));
    fireEvent.click(await screen.findByRole('button',{name:'Đã đối soát, giữ số này'}));
    fireEvent.change(screen.getByLabelText('Đã đối soát thế nào'),{target:{value:'Đã thu đủ'}});
    fireEvent.click(screen.getByRole('button',{name:'Xác nhận đã đối soát'}));
    await waitFor(()=>expect(server.save).toHaveBeenCalledTimes(1));
    expect(server.save.mock.calls[0][0].boundary.readings).toEqual([{meterId:'meter-a',reading:1890,measuredAt:measured_at,evidence:'Ảnh đồng hồ'}]);
  });
});
