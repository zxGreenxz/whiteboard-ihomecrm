import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, UserRound, Wallet } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { useQuery } from '@tanstack/react-query';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DepositApiError, roomsForDeposit, submitSaleDeposit } from '@/lib/saleDepositApi';
import { commissionNote, requestSchema, type SaleDeposit } from './saleDepositRequest';
import DepositProofPicker from './DepositProofPicker';
import DepositRoomPicker from './DepositRoomPicker';
import SaleBankQR from './SaleBankQR';
import './saleDeposit.css';

interface Props {
  token: string;
  onClose: () => void;
  initialRoomId?: string;
  backRequested?: boolean;
  onKeep?: () => void;
}

const confirmDiscard = () => window.confirm('Rời trang sẽ xóa thông tin và giấy cọc đang nhập. Bạn muốn rời trang?');

function feedback(error: unknown) {
  const status = error instanceof DepositApiError ? error.status : 0;
  if (status === 403) return 'Link sale không còn hiệu lực. Hãy liên hệ quản lý.';
  if (status === 409) return 'Phòng không còn trong danh sách sale. Hãy kiểm tra lại.';
  if (status === 413) return 'Tổng tệp vượt giới hạn. Hãy chọn ảnh nhỏ hơn.';
  if (status === 429) return 'Phòng này vừa nhận nhiều hồ sơ. Hãy liên hệ quản lý.';
  if (status === 400) return 'Hãy kiểm tra lại thông tin và các tệp đính kèm.';
  return 'Chưa xác nhận được CRM đã nhận hồ sơ. Hãy thử gửi lại.';
}

export default function SaleDepositPage({ token, initialRoomId, onClose, backRequested, onKeep }: Props) {
  const top = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [readingProof, setReadingProof] = useState(false);
  const [readingTransfer, setReadingTransfer] = useState(false);
  const [readingQR, setReadingQR] = useState(false);
  const busy = readingProof || readingTransfer || readingQR;
  const [sent, setSent] = useState('');
  const requestId = useRef('');
  const [pendingLabel, setPendingLabel] = useState('');
  const sending = useRef(false);
  const { register, watch, setValue, setError, clearErrors, handleSubmit, reset,
    formState: { errors, isSubmitting, isDirty } } = useForm<SaleDeposit>({
    resolver: zodResolver(requestSchema),
    shouldFocusError: false,
    defaultValues: {
      roomId: initialRoomId ?? '', customer: '', customerPhone: '', identity: '', amount: '', topup: '', moveIn: '',
      holder: '', bank: '', account: '', note: '', files: [], transfers: [],
    },
  });
  const amount = register('amount');
  const query = useQuery({
    queryKey: ['sale-deposit-offers', token],
    queryFn: () => roomsForDeposit(token),
    enabled: !!token && !sent,
    retry: false, refetchOnWindowFocus: 'always', refetchInterval: 60000, gcTime: 0,
  });
  const buildings = query.isError ? [] : query.data ?? [];
  const [roomId, files, transfers, qr] = watch(['roomId', 'files', 'transfers', 'qr']);
  const building = buildings.find(b => b.rooms.some(r => r.id === roomId));
  const room = building?.rooms.find(r => r.id === roomId);
  const notes = commissionNote(building);
  const dirty = !sent && (isDirty || busy || isSubmitting);
  useEffect(() => {
    // Nếu mạng mất sau khi gửi, chỉ tạo mã yêu cầu mới khi sửa nội dung.
    const listener = watch(() => {
      if (!sending.current) {
        requestId.current = '';
        setPendingLabel('');
      }
    });
    return () => listener.unsubscribe();
  }, [watch]);

  useEffect(() => {
    top.current?.scrollTo?.(0, 0);
    top.current?.querySelector('h1')?.focus({ preventScroll: true });
  }, [sent]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const handledBack = useRef(false);
  useEffect(() => {
    if (!backRequested) { handledBack.current = false; return; }
    if (handledBack.current) return;
    handledBack.current = true;
    if (isSubmitting || (dirty && !confirmDiscard())) {
      onKeep?.();
    } else onClose();
  }, [backRequested, isSubmitting, dirty, onKeep, onClose]);


  const leave = () => {
    if (!dirty || confirmDiscard()) onClose();
  };
  const submit = handleSubmit(async values => {
    if (busy || sending.current || sent) return;
    // Nếu lần gửi trước chưa rõ kết quả, vẫn có thể đối chiếu đúng mã cũ sau khi phòng ngừng sale.
    const label = room && building && room.id === values.roomId
      ? 'Phòng ' + room.code + ' · ' + building.name
      : requestId.current && pendingLabel;
    if (!label) return;
    sending.current = true;
    try {
      requestId.current ||= crypto.randomUUID();
      await submitSaleDeposit(token, requestId.current, values);
      setSent(label);
      reset();
    } catch (error) {
      const rejected = error instanceof DepositApiError && error.status >= 400 && error.status < 500;
      setPendingLabel(rejected ? '' : label);
      setError('root', { message: feedback(error) });
      if (error instanceof DepositApiError && [409, 403].includes(error.status)) void query.refetch();
    } finally { sending.current = false; }
  }, () => {
    requestAnimationFrame(() => {
      const invalid = form.current?.querySelector<HTMLElement>('[aria-invalid="true"], [data-proof-error="true"] button');
      invalid?.focus();
      invalid?.scrollIntoView?.({ block: 'center' });
    });
  });

  function field(name: keyof SaleDeposit, label: string, children: ReactNode, full = false) {
    return <div className={full ? 'sd-full' : undefined}>
      <label className="sd-label" htmlFor={'sd-' + name}>{label}</label>
      {children}
      {errors[name] && <p role="alert" className="sd-error" id={'sd-err-' + name}>{errors[name]?.message}</p>}
    </div>;
  }
  function attrs(name: keyof SaleDeposit) {
    return { id: 'sd-' + name, 'aria-invalid': !!errors[name], 'aria-describedby': errors[name] ? 'sd-err-' + name : undefined };
  }

  return <div className="sd-page" ref={top}>
    <div className="sd-shell">
      <header className="sd-header">
        <button type="button" onClick={leave} className="sd-back" disabled={isSubmitting}
          aria-label="Phòng trống"><ArrowLeft size={19} /></button>
        <h1 tabIndex={-1}>{sent ? 'Đã gửi giấy cọc' : 'Gửi giấy cọc'}</h1>
      </header>
      {sent ? <section className="sd-card sd-received" role="status">
        <h2>{sent}</h2>
        <p>CRM đã nhận hồ sơ để quản lý kiểm tra hoa hồng.</p>
        <Button type="button" className="sd-submit" onClick={onClose}>Về Phòng trống</Button>
      </section> : <form ref={form} onSubmit={submit} autoComplete="off" noValidate>
        <fieldset className="sd-grid" disabled={isSubmitting}>

          <section className="sd-card sd-room">
            {query.isLoading ? <p role="status">Đang tải phòng đang sale…</p> :
              query.isError ? <div role="alert">Chưa tải được phòng đang sale.
                <button type="button" className="sd-link" onClick={() => void query.refetch()}>Thử lại</button></div> :
              <DepositRoomPicker buildings={buildings} roomId={roomId} onSelect={next => {
                clearErrors('roomId');
                clearErrors('root');
                setValue('roomId', next.id, { shouldDirty: true });
              }} error={roomId && !room ? 'Phòng đã ngừng sale. Hãy chọn lại phòng.' : errors.roomId?.message} disabled={isSubmitting} />}
            {room && <div className="sd-rates" role="note" aria-label="Hoa hồng tham khảo">
              <b>Hoa hồng</b>
              {notes.length ? notes.map((text, index) => <span key={index}>{text}</span>) :
                <span>Hỏi quản lý</span>}
            </div>}
          </section>
          <section className="sd-card sd-customer">
            <h2><UserRound />Khách đặt cọc</h2>
            <div className="sd-fields">
              {field('customer', 'Họ tên khách', <Input {...attrs('customer')} {...register('customer')} maxLength={100} placeholder="Họ và tên" />)}
              {field('customerPhone', 'Điện thoại khách', <Input {...attrs('customerPhone')} {...register('customerPhone')} type="tel" placeholder="Số điện thoại" />)}
              {field('identity', 'CCCD khách', <Input {...attrs('identity')} {...register('identity')} inputMode="numeric" maxLength={20} placeholder="12 chữ số" />)}
              {field('amount', 'Số tiền khách đã cọc', <div className="relative">
                <Input {...attrs('amount')} {...amount} inputMode="numeric" className="pr-7 tabular-nums" placeholder="0"
                  onPaste={event => {
                    const text = event.clipboardData.getData('text');
                    if (/^(?:\d{1,15}|[1-9]\d{0,2}(?:\.\d{3}){1,4})$/.test(text)) return;
                    event.preventDefault();
                    setValue('amount', '', { shouldDirty: true });
                    setError('amount', { message: 'Dán số tiền nguyên, ví dụ 1.500.000.' });
                  }}
                  onChange={event => {
                    const input = event.currentTarget;
                    const digits = input.value.replace(/\./g, '').replace(/^0+(?=\d)/, '');
                    if (/^\d{0,15}$/.test(digits)) {
                      const trailing = input.value.slice(input.selectionStart ?? input.value.length).replace(/\./g, '').length;
                      input.value = digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
                      const position = Math.max(0, input.value.length - trailing - Math.floor(trailing / 3));
                      input.setSelectionRange(position, position);
                    }
                    void amount.onChange(event);
                  }} />
                <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-sm text-stone-500">đ</span>
              </div>)}
              {field('topup', 'Ngày bổ sung cọc', <Input {...attrs('topup')} {...register('topup')} type="date" />)}
              {field('moveIn', 'Ngày vào ở', <Input {...attrs('moveIn')} {...register('moveIn')} type="date" />)}
            </div>
            <p className="sd-hint">Đã cọc đủ thì để trống ngày bổ sung.</p>
          </section>
          <section className="sd-card sd-proof" data-proof-error={!!errors.files || !!errors.transfers}>
            <div className="sd-fields">
              <DepositProofPicker files={files} disabled={isSubmitting} onBusy={setReadingProof} error={errors.files?.message}
                onChange={next => setValue('files', next, { shouldValidate: true, shouldDirty: true })} />
              <DepositProofPicker files={transfers} disabled={isSubmitting} kind="transfer" onBusy={setReadingTransfer} error={errors.transfers?.message}
                onChange={next => setValue('transfers', next, { shouldValidate: true, shouldDirty: true })} />
            </div>
            <p className="sd-hint">Biên nhận chỉ cần khi chuyển khoản.<br />Ảnh hoặc PDF · 4 tệp mỗi ô · 10 MB/tệp · Tổng 20 MB</p>
          </section>
          <section className="sd-card sd-sale">
            <h2><Wallet />Sale nhận hoa hồng</h2>
            <SaleBankQR file={qr} disabled={isSubmitting} onBusy={setReadingQR} onChange={(file, data) => {
              setValue('qr', file, { shouldDirty: true });
              if (!file) return;
              if (!data?.account && !qr) return;
              for (const key of ['bank', 'account', 'holder'] as const) {
                setValue(key, data?.[key] ?? '', { shouldDirty: true });
                clearErrors(key);
              }
            }} />
            <div className="sd-fields">
              {field('bank', 'Ngân hàng', <Input readOnly={readingQR} {...attrs('bank')} {...register('bank')} maxLength={100} placeholder="Tên ngân hàng" />)}
              {field('account', 'Số tài khoản nhận tiền', <Input readOnly={readingQR} {...attrs('account')} {...register('account')} inputMode="numeric" maxLength={40} placeholder="Số tài khoản" />)}
              {field('holder', 'Tên chủ tài khoản', <Input readOnly={readingQR} {...attrs('holder')} {...register('holder')} maxLength={100} placeholder="Tên đăng ký tại ngân hàng" />, true)}
              <label className="sd-full">
                <span className="sr-only">Ghi chú</span>
                <Input {...attrs('note')} {...register('note')} maxLength={500} placeholder="Ghi chú nếu có" />
              </label>
            </div>
          </section>
          <div className="sd-actions">
            <p className="sd-hint">Kiểm tra tài khoản trước khi gửi cho quản lý.</p>
            {errors.root && <p className="sd-error" role="alert">{errors.root.message}</p>}
            <Button type="submit" disabled={busy || (!room && !pendingLabel) || isSubmitting} className="sd-submit">
              {busy ? 'Đang xử lý tệp…' : isSubmitting ? 'Đang gửi…'
                : !room && pendingLabel ? 'Kiểm tra lần gửi trước' : 'Gửi giấy cọc'}
            </Button>
          </div>
        </fieldset>
      </form>}
    </div>
  </div>;
}
