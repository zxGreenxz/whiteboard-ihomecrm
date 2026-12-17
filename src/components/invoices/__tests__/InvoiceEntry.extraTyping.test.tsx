// @vitest-environment jsdom
// Khoản thu thêm: gõ liên tục vào Mô tả / Số lượng / Đơn giá không được làm dòng dựng lại
// (mất con trỏ sau mỗi phím). Dòng giữ nguyên ô DOM và giá trị vẫn vào form.
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {useForm} from 'react-hook-form';
import {zodResolver} from '@hookform/resolvers/zod';
import {invoiceEntrySchema,makeEntryValues,type InvoiceEntryValues} from '@/lib/invoiceEntry';
import {useInvoiceEntry} from '../invoice-entry/useInvoiceEntry';
import {InvoiceEntryShell} from '../invoice-entry/InvoiceEntryShell';

const device=vi.hoisted(()=>({phone:false}));
vi.mock('@/hooks/use-mobile',()=>({usePhoneViewport:()=>device.phone}));
const submit=vi.fn();

function Form(){
  const defaults=makeEntryValues({billing_month:'2026-09',issue_date:'2026-09-01',due_date:'2026-09-05',custom_items:[{type:'OTHER',accounting_class:'REVENUE',description:'',quantity:1,unit_price:0}]});
  const form=useForm<InvoiceEntryValues>({defaultValues:defaults,resolver:zodResolver(invoiceEntrySchema) as never});
  const pricing={elec:0,water:0,pdv:0,waterApplicable:false,pdvApplicable:false,hasContractServices:false};
  const ctl=useInvoiceEntry(form,{baseline:defaults,pricing});
  return <InvoiceEntryShell open onOpenChange={()=>{}} onSubmit={form.handleSubmit(submit)} mode="create" ctl={ctl} header={{title:'Tạo hoá đơn',invoiceNo:'Mới',building:'A',room:'101',rep:'Khách',lockNote:''}} pricing={pricing} meterId="m1" debt={{sources:[],loading:false,canReload:false,onReload:()=>{}}} creditBalance={0} defaultDepositAmount={0} ready onResetAll={()=>{}} onCancel={()=>{}} footNote="" submit={{label:'Lưu hoá đơn',pendingLabel:'Đang lưu',pending:false,disabled:false}}/>;
}

afterEach(()=>{cleanup();vi.clearAllMocks();});

describe.each([false,true])('gõ liên tục khoản thu thêm mobile=%s',phone=>{
  it('ô Mô tả, Số lượng, Đơn giá giữ nguyên sau mỗi phím và giá trị vào form',async()=>{
    device.phone=phone;
    render(<Form/>);
    const desc=screen.getByRole('textbox',{name:'Mô tả khoản thu'}) as HTMLInputElement;
    const qty=screen.getByRole('textbox',{name:'Số lượng'}) as HTMLInputElement;
    const price=screen.getByRole('textbox',{name:'Đơn giá'}) as HTMLInputElement;

    desc.focus();
    for(const s of ['p','ph','phí',"phí gửi xe"]){
      fireEvent.change(desc,{target:{value:s}});
      expect(screen.getByRole('textbox',{name:'Mô tả khoản thu'})).toBe(desc);
      expect(document.activeElement).toBe(desc);
    }
    expect(desc.value).toBe('phí gửi xe');

    qty.focus();
    fireEvent.change(qty,{target:{value:'2'}});
    expect(screen.getByRole('textbox',{name:'Số lượng'})).toBe(qty);
    expect(document.activeElement).toBe(qty);

    price.focus();
    for(const s of ['7','70','700','7000','70000','350000']){
      fireEvent.change(price,{target:{value:s}});
      expect(screen.getByRole('textbox',{name:'Đơn giá'})).toBe(price);
      expect(document.activeElement).toBe(price);
    }

    fireEvent.click(screen.getByRole('button',{name:'Lưu hoá đơn'}));
    await vi.waitFor(()=>expect(submit).toHaveBeenCalledTimes(1));
    const saved=submit.mock.calls[0][0] as InvoiceEntryValues;
    expect(saved.custom_items).toHaveLength(1);
    expect(saved.custom_items[0]).toMatchObject({description:'phí gửi xe',quantity:2,unit_price:350000,accounting_class:'REVENUE'});
  });
});
