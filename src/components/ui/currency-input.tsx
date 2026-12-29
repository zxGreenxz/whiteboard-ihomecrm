import * as React from "react";
import {cn} from "@/lib/utils";
import {Input} from "@/components/ui/input";
import {parseCurrencyAmount,typedAmountText} from '@/lib/currencyAmountInput';
import {useInputDraftGuard} from '@/lib/inputDraftValidation';

interface CurrencyInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>,"value"|"onChange"|"type">{
 value?:number|null;onChange?:(value:number)=>void;suffix?:boolean;className?:string;
 /** Only set where the existing business rule permits signed amounts. */
 allowNegative?:boolean;
 /** Optional amounts can distinguish clearing the field from entering zero. */
 onClear?:()=>void;
 showZero?:boolean;
}
function display(value?:number|null,showZero=false){return value!=null&&Number.isFinite(value)&&(showZero||value!==0)?value.toLocaleString('vi-VN'):'';}
export const CurrencyInput=React.forwardRef<HTMLInputElement,CurrencyInputProps>(function CurrencyInput(
 {value,onChange,onClear,onBlur,suffix=true,className,placeholder,allowNegative=false,showZero=false,...rest},ref){
 const [text,setText]=React.useState(()=>display(value,showZero));const [error,setError]=React.useState<string>();
 const [focused,setFocused]=React.useState(false);const lastEmitted=React.useRef(Number.NaN);
 const inputRef=React.useRef<HTMLInputElement|null>(null);const errorId=React.useId()+'-currency-error';
 const setRef=React.useCallback((node:HTMLInputElement|null)=>{inputRef.current=node;if(typeof ref==='function')ref(node);else if(ref)ref.current=node;},[ref]);
 useInputDraftGuard(inputRef,error);
 React.useEffect(()=>{
  if(Object.is(value,lastEmitted.current)||focused||Number.isNaN(value)||error)return;
  // Ô nay theo số nơi gọi đặt: quên số vừa gõ, không thì lần nơi gọi đặt lại đúng số đó ô vẫn đứng ở số cũ.
  setText(display(value,showZero));setError(undefined);lastEmitted.current=Number.NaN;
 },[value,focused,showZero]);
 const handleChange=(e:React.ChangeEvent<HTMLInputElement>)=>{
  const raw=e.target.value;const parsed=parseCurrencyAmount(typedAmountText(text,e,{allowNegative}),{allowNegative,emptyAsZero:true});
  setText(parsed.value==null?raw:raw.trim()===''?'':parsed.value.toLocaleString('vi-VN'));setError(parsed.error);
  if(onClear && !raw.trim()){lastEmitted.current=Number.NaN;onClear();return;}
  const next=parsed.value??Number.NaN;lastEmitted.current=next;onChange?.(next);
 };
 const describedBy=[rest['aria-describedby'],error?errorId:undefined].filter(Boolean).join(' ')||undefined;
 return <div className="relative w-full">
  <div className="relative"><Input {...rest} ref={setRef} inputMode="numeric" placeholder={placeholder??'0'} value={text}
   aria-invalid={error?true:rest['aria-invalid']} aria-describedby={describedBy} data-input-error={error?'true':undefined}
   onChange={handleChange} onFocus={e=>{setFocused(true);rest.onFocus?.(e);}} onBlur={e=>{setFocused(false);onBlur?.(e);}}
   className={cn(suffix?'pr-8':undefined,className)}/>
   {suffix&&<span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">đ</span>}
  </div>
  {error&&<p id={errorId} role="alert" className="mt-1 text-sm font-medium text-destructive">{error}</p>}
 </div>;
});
