// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {createRef,useState} from 'react';
import {CurrencyInput} from '../currency-input';
import {DateInput} from '../date-input';
import {NumberInput} from '../number-input';
afterEach(cleanup);
it.each(['-100','abc100','1.5','9007199254740992'])('keeps invalid amount %s, marks the actual input and prevents native/noValidate submit',raw=>{
 const save=vi.fn();const change=vi.fn();
 function Form(){const [value,setValue]=useState(800000);return <form noValidate onSubmit={e=>{e.preventDefault();save(value);}}><label htmlFor="amount">Số tiền</label><CurrencyInput id="amount" name="amount" value={value} onChange={n=>{change(n);setValue(n);}}/><button type="submit">Lưu</button></form>;}
 render(<Form/>);const input=screen.getByLabelText('Số tiền') as HTMLInputElement;
 fireEvent.change(input,{target:{value:raw}});fireEvent.blur(input);
 expect(input.value).toBe(raw);expect(input).toHaveProperty('validationMessage',expect.any(String));expect(input.getAttribute('aria-invalid')).toBe('true');
 expect(screen.getByRole('alert').textContent).toMatch(/Số tiền|Nhập số tiền/);expect(Number.isNaN(change.mock.calls[0][0])).toBe(true);
 fireEvent.submit(input.closest('form')!);expect(save).not.toHaveBeenCalled();expect(document.activeElement).toBe(input);
});
it('clears local amount error after correction and forwards the real ref and existing description',()=>{
 const ref=createRef<HTMLInputElement>();const change=vi.fn();
 render(<><CurrencyInput ref={ref} name="amount" value={0} onChange={change} aria-label="Tiền" aria-describedby="hint"/><p id="hint">Tiền phòng</p></>);
 fireEvent.change(ref.current!,{target:{value:'abc100'}});expect(ref.current?.getAttribute('aria-describedby')).toContain('hint');
 fireEvent.change(ref.current!,{target:{value:'1.200.000'}});expect(ref.current?.value).toBe('1.200.000');expect(change).toHaveBeenLastCalledWith(1200000);expect(screen.queryByRole('alert')).toBeNull();expect(ref.current?.validity.valid).toBe(true);
});
/** Writes what the browser would after one edit at the caret, bypassing React's value tracker like a real keystroke. */
function typeInto(input:HTMLInputElement,next:string,caret=next.length,inputType='insertText',data?:string|null){
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,next);input.setSelectionRange(caret,caret);fireEvent.input(input,{inputType,data});
}
function TypedAmount({initial=0,onValue=vi.fn()}:{initial?:number;onValue?:(n:number)=>void}){const [v,set]=useState(initial);return <CurrencyInput aria-label="Tiền" value={v} onChange={n=>{onValue(n);set(n);}}/>;}
it('regroups thousands on every keystroke instead of rejecting 1.0000',()=>{
 const change=vi.fn();render(<TypedAmount onValue={change}/>);const input=screen.getByLabelText('Tiền') as HTMLInputElement;input.focus();
 for(const digit of '1000000')typeInto(input,input.value+digit);
 expect(input.value).toBe('1.000.000');expect(change).toHaveBeenLastCalledWith(1000000);expect(screen.queryByRole('alert')).toBeNull();
});
it('keeps the caret after the same digit when a middle edit regroups the amount',async()=>{
 const change=vi.fn();render(<TypedAmount initial={100000} onValue={change}/>);const input=screen.getByLabelText('Tiền') as HTMLInputElement;input.focus();
 typeInto(input,'1500.000',2);await Promise.resolve();expect(input.value).toBe('1.500.000');expect(input.selectionStart).toBe(3);
 typeInto(input,'1.5500.000',4);await Promise.resolve();expect(input.value).toBe('15.500.000');expect(input.selectionStart).toBe(4);
 typeInto(input,'15.00.000',3);await Promise.resolve();expect(input.value).toBe('1.500.000');expect(input.selectionStart).toBe(3);
 expect(change).toHaveBeenLastCalledWith(1500000);expect(screen.queryByRole('alert')).toBeNull();
});
it.each([[1000000,'.000.000',2000000,'2.000.000'],[10000,'0.000',20000,'20.000']])('deleting the leading digit of %s keeps %s for the replacement digit instead of shrinking the amount',async(initial,afterDelete,expected,shown)=>{
 const change=vi.fn();render(<TypedAmount initial={initial} onValue={change}/>);const input=screen.getByLabelText('Tiền') as HTMLInputElement;input.focus();
 typeInto(input,afterDelete,0,'deleteContentBackward',null);await Promise.resolve();expect(input.value).toBe(afterDelete);
 typeInto(input,'2'+afterDelete,1,'insertText','2');await Promise.resolve();
 expect(input.value).toBe(shown);expect(change).toHaveBeenLastCalledWith(expected);expect(screen.queryByRole('alert')).toBeNull();
});
it('moves Delete past a thousands dot instead of sticking in front of it',async()=>{
 const change=vi.fn();render(<TypedAmount initial={1000} onValue={change}/>);const input=screen.getByLabelText('Tiền') as HTMLInputElement;input.focus();
 typeInto(input,'1000',1,'deleteContentForward',null);await Promise.resolve();expect(input.value).toBe('1.000');expect(input.selectionStart).toBe(2);
 typeInto(input,'1.00',2,'deleteContentForward',null);await Promise.resolve();expect(input.value).toBe('100');expect(input.selectionStart).toBe(1);
 expect(change).toHaveBeenLastCalledWith(100);
});
it('treats a leading zero as a placeholder or keeps the caret before it',async()=>{
 const change=vi.fn();render(<TypedAmount initial={100} onValue={change}/>);const input=screen.getByLabelText('Tiền') as HTMLInputElement;input.focus();
 typeInto(input,'0100',1,'insertText','0');await Promise.resolve();expect(input.value).toBe('100');expect(input.selectionStart).toBe(0);
 typeInto(input,'0',1,'deleteContentBackward',null);typeInto(input,'05',2,'insertText','5');await Promise.resolve();
 expect(input.value).toBe('5');expect(change).toHaveBeenLastCalledWith(5);
});
it.each([['1.5','insertFromPaste',undefined],['1.000.','insertText','.'],['1.000,5','insertText',',5'],['1.5','insertText','1.5'],['1.5','insertReplacementText',null]])('does not regroup separators the user supplied: %s via %s',(next,inputType,data)=>{
 const change=vi.fn();render(<TypedAmount initial={1000} onValue={change}/>);const input=screen.getByLabelText('Tiền') as HTMLInputElement;input.focus();
 typeInto(input,next,next.length,inputType,data);
 expect(input.value).toBe(next);expect(input.getAttribute('aria-invalid')).toBe('true');expect(Number.isNaN(change.mock.calls.at(-1)?.[0])).toBe(true);
});
it.each(['31/02/2026','01/13/2026','10/10/20','abc'])('keeps invalid date %s rather than restoring a previous date',raw=>{
 const save=vi.fn();const change=vi.fn();
 function Form(){const [value,setValue]=useState('2026-10-10');return <form noValidate onSubmit={e=>{e.preventDefault();save(value);}}><DateInput aria-label="Ngày" value={value} onChange={v=>{change(v);setValue(v);}}/><button type="submit">Lưu</button></form>;}
 render(<Form/>);const input=screen.getByLabelText('Ngày') as HTMLInputElement;
 fireEvent.change(input,{target:{value:raw}});fireEvent.blur(input);
 expect(input.value).toBe(raw);expect(input.getAttribute('aria-invalid')).toBe('true');expect(screen.getByRole('alert').textContent).toContain('ngày');expect(change).not.toHaveBeenCalledWith('2026-10-10');
 fireEvent.submit(input.closest('form')!);expect(save).not.toHaveBeenCalled();expect(document.activeElement).toBe(input);
});
it('accepts a complete valid date and preserves it through controlled rerender',()=>{
 const change=vi.fn();function Form(){const [v,set]=useState('');return <DateInput aria-label="Ngày" value={v} onChange={n=>{change(n);set(n);}}/>;}
 render(<Form/>);const input=screen.getByLabelText('Ngày') as HTMLInputElement;fireEvent.change(input,{target:{value:'29102026'}});fireEvent.blur(input);
 expect(change).toHaveBeenLastCalledWith('2026-10-29');expect(input.value).toBe('29/10/2026');expect(screen.queryByRole('alert')).toBeNull();
});

it('does not lose an invalid amount on blur when a parent rejects the emitted value',()=>{
 render(<CurrencyInput aria-label="Tiền" value={900} onChange={vi.fn()}/>);const input=screen.getByLabelText('Tiền');
 fireEvent.focus(input);fireEvent.change(input,{target:{value:'abc100'}});fireEvent.blur(input);
 expect((input as HTMLInputElement).value).toBe('abc100');expect(input.getAttribute('aria-invalid')).toBe('true');
});

it.each(['-1','1.5','abc2','0','241'])('does not clamp or strip invalid quantity %s before submitting',raw=>{
 const save=vi.fn();const change=vi.fn();function Form(){const [v,set]=useState(2);return <form noValidate onSubmit={e=>{e.preventDefault();save(v);}}><NumberInput aria-label="Số lần" min={1} max={240} value={v} onChange={n=>{change(n);set(n);}}/><button>Lưu</button></form>;}
 render(<Form/>);const input=screen.getByLabelText('Số lần') as HTMLInputElement;fireEvent.change(input,{target:{value:raw}});fireEvent.blur(input);
 expect(input.value).toBe(raw);expect(input.getAttribute('aria-invalid')).toBe('true');expect(Number.isNaN(change.mock.calls[0][0])).toBe(true);
 fireEvent.submit(input.closest('form')!);expect(save).not.toHaveBeenCalled();expect(document.activeElement).toBe(input);
});
it('retains existing decimal and signed-number rules when allowed by the field',()=>{
 const change=vi.fn();render(<NumberInput aria-label="Chỉ số" allowDecimal min={-2} value={0} onChange={change}/>);const input=screen.getByLabelText('Chỉ số');
 fireEvent.change(input,{target:{value:'-1,25'}});expect(change).toHaveBeenLastCalledWith(-1.25);expect(screen.queryByRole('alert')).toBeNull();
});

// Hộp lập hoá đơn trả ô về số đã gõ của kỳ trước: ô phải hiện đúng số sắp gửi, kể cả khi trùng số người dùng gõ lần cuối.
it.each([['NumberInput',NumberInput,'1190','1251'],['CurrencyInput',CurrencyInput,'1.190','1.251']] as const)('%s shows every value its parent sets, including the one typed last',(_name,Box,typed,other)=>{
 const change=vi.fn();const {rerender}=render(<Box aria-label="Ô" value={0} onChange={change}/>);const input=screen.getByLabelText('Ô') as HTMLInputElement;
 const outside=(value:number|undefined)=>{rerender(<Box aria-label="Ô" value={value} onChange={change}/>);return input.value;};
 fireEvent.focus(input);fireEvent.change(input,{target:{value:typed}});fireEvent.blur(input);
 expect(change).toHaveBeenLastCalledWith(1190);
 expect(outside(1190)).toBe(typed);expect(outside(1251)).toBe(other);expect(outside(1190)).toBe(typed);
 expect(outside(1251)).toBe(other);expect(outside(undefined)).toBe('');
});
it.each([['NumberInput',NumberInput],['CurrencyInput',CurrencyInput]] as const)('%s empties when its parent clears a number nobody typed',(_name,Box)=>{
 const {rerender}=render(<Box aria-label="Ô" value={7}/>);
 rerender(<Box aria-label="Ô" value={undefined}/>);expect((screen.getByLabelText('Ô') as HTMLInputElement).value).toBe('');
});

it('validates every RHF field and focuses an earlier missing field before a later malformed date',async()=>{
 const {useForm}=await import('react-hook-form');const {Form,FormField,FormItem,FormControl,FormMessage}=await import('../form');
 const {zodResolver}=await import('@hookform/resolvers/zod');const {z}=await import('zod');const {waitFor}=await import('@testing-library/react');
 const save=vi.fn();function Fixture(){const form=useForm({resolver:zodResolver(z.object({building:z.string().min(1,'Chọn tòa nhà.'),date:z.string()})),defaultValues:{building:'',date:'2026-10-10'}});
  return <Form {...form}><form noValidate onSubmit={form.handleSubmit(save)}><FormField control={form.control} name="building" render={({field})=><FormItem><FormControl><input {...field} aria-label="Tòa nhà"/></FormControl><FormMessage/></FormItem>}/><FormField control={form.control} name="date" render={({field})=><FormItem><FormControl><DateInput {...field} aria-label="Ngày"/></FormControl><FormMessage/></FormItem>}/><button>Lưu</button></form></Form>;}
 render(<Fixture/>);fireEvent.change(screen.getByLabelText('Ngày'),{target:{value:'31/02/2026'}});fireEvent.submit(screen.getByRole('button',{name:'Lưu'}).closest('form')!);
 await waitFor(()=>expect(document.activeElement).toBe(screen.getByLabelText('Tòa nhà')));expect(screen.getByLabelText('Tòa nhà').getAttribute('aria-invalid')).toBe('true');
 expect(screen.getByText('Chọn tòa nhà.')).toBeTruthy();expect(screen.getByLabelText('Ngày').getAttribute('aria-invalid')).toBe('true');expect(save).not.toHaveBeenCalled();
});
