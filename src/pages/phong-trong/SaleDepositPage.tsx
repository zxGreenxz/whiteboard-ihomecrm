import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ChevronDown, Landmark, UserRound } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { Building } from './sampleData';
import { buildRequest, commissionNote, MANUAL, requestSchema, type SaleDeposit, type CommissionSummary } from './saleDepositRequest';
import { commissionSummaryImage } from './commissionSummaryImage';
import DepositProofPicker from './DepositProofPicker';
import SaleDepositReview from './SaleDepositReview';
import './saleDeposit.css';

interface Props {
  buildings: Building[];
  initialBuildingId: string;
  onClose: () => void;
  initialRoomId?: string;
  backRequested?: boolean;
  onKeep?: () => void;
  refreshFailed?: boolean;
}

function namedProofs(prefix: string, files: File[]) {
  return files.map((file, index) => new File([file],
    prefix + '-' + (index + 1) + (file.type === 'application/pdf' ? '.pdf' : '.jpg'), { type: file.type }));
}

const confirmDiscard = () => window.confirm('Rời trang sẽ xóa thông tin và giấy cọc đang nhập. Bạn muốn rời trang?');

export default function SaleDepositPage({ buildings, initialBuildingId, initialRoomId, onClose, backRequested, onKeep, refreshFailed }: Props) {
  const top = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [readingProof, setReadingProof] = useState(false);
  const [readingTransfer, setReadingTransfer] = useState(false);
  const busy = readingProof || readingTransfer;
  const [review, setReview] = useState<{ values: SaleDeposit; summary: CommissionSummary; files: File[] }>();
  const initial = buildings.find(item => item.id === initialBuildingId) ?? (buildings.length === 1 ? buildings[0] : undefined);
  const initialRoom = initial?.rooms.find(item => item.id === initialRoomId);
  const {
    register, watch, setValue, setError, clearErrors, handleSubmit, formState: { errors, isSubmitting, isDirty },
  } = useForm<SaleDeposit>({
    resolver: zodResolver(requestSchema),
    shouldFocusError: false,
    defaultValues: {
      buildingId: initial?.id ?? (buildings.length ? '' : MANUAL), roomId: initialRoom?.id ?? (buildings.length ? '' : MANUAL),
      otherBuilding: '', otherRoom: '', customer: '', customerPhone: '', identity: '', topup: '', moveIn: '',
      holder: '', bank: '', account: '', note: '', files: [], transfers: [],
    },
  });
  const [buildingId, roomId, files, transfers] = watch(['buildingId', 'roomId', 'files', 'transfers']);
  const building = buildings.find(item => item.id === buildingId);
  const rooms = building?.rooms ?? [];
  const room = rooms.find(item => item.id === roomId);
  const notes = refreshFailed ? [] : commissionNote(building);
  const missing = (buildingId && buildingId !== MANUAL && !building) || (roomId && roomId !== MANUAL && !room);
  // Polling có thể thay đổi phòng sau khi đã tạo ảnh gửi đi.
  const live = review && buildRequest(review.values, buildings);
  const outdated = !!review && (!live ||
    live.building !== review.summary.building || live.room !== review.summary.room);
  useEffect(() => {
    if (!outdated) return;
    setReview(undefined);
    setError('root', { message: 'Thông tin phòng đã thay đổi. Vui lòng xem lại hồ sơ.' });
  }, [outdated, setError]);
  useEffect(() => {
    top.current?.scrollTo?.(0, 0);
    top.current?.querySelector('h1')?.focus({ preventScroll: true });
  }, [review]);

  const dirty = isDirty || busy || isSubmitting;
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const handledBack = useRef(false);
  useEffect(() => {
    // Router có thể hoàn tất chuyển trang sau lần render lại của bước sửa.
    if (!backRequested) { handledBack.current = false; return; }
    if (handledBack.current) return;
    handledBack.current = true;
    if (review || isSubmitting || (dirty && !confirmDiscard())) {
      setReview(undefined);
      onKeep?.();
    } else onClose();
  }, [backRequested, review, isSubmitting, dirty, onKeep, onClose]);

  const leave = () => {
    if (review) { setReview(undefined); return; }
    if (!dirty || confirmDiscard()) onClose();
  };

  const prepare = handleSubmit(async values => {
    if (busy) return;
    const summary = buildRequest(values, buildings);
    if (!summary) return;
    try {
      const image = await commissionSummaryImage(summary);
      setReview({ values, summary, files: [
        image, ...namedProofs('Giay-coc', values.files), ...namedProofs('Bien-nhan', values.transfers),
      ] });
    } catch {
      setError('root', { message: 'Chưa tạo được ảnh tóm tắt. Vui lòng thử lại.' });
    }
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
          aria-label={review ? 'Chỉnh sửa' : 'Phòng trống'}><ArrowLeft size={19} /></button>
        <h1 tabIndex={-1}>{review ? 'Kiểm tra hồ sơ' : 'Gửi giấy cọc'}</h1>
      </header>
      {review && !outdated ? <SaleDepositReview summary={review.summary} files={review.files}
        proofCount={review.values.files.length} onEdit={() => setReview(undefined)} /> :
      <form ref={form} onSubmit={prepare} autoComplete="off" noValidate>
        <fieldset className="sd-grid" disabled={isSubmitting}>
          <section className="sd-card sd-room">
            <div className="sd-fields">
              {field('buildingId', 'Tòa nhà', <div className="sd-select">
                <select {...attrs('buildingId')} {...register('buildingId', { onChange: e => {
                  setValue('roomId', e.target.value === MANUAL ? MANUAL : '');
                  setValue('otherRoom', '');
                  clearErrors(['roomId', 'otherRoom']);
                } })}>
                  <option value="">Chọn tòa nhà</option>
                  {buildings.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                  <option value={MANUAL}>Nhập tòa khác</option>
                </select><ChevronDown />
              </div>)}
              {field('roomId', 'Phòng', <div className="sd-select">
                <select {...attrs('roomId')} {...register('roomId')} disabled={!buildingId || buildingId === MANUAL}>
                  <option value="">Chọn phòng</option>
                  {rooms.map(item => <option key={item.id} value={item.id}>{item.code || item.no}</option>)}
                  <option value={MANUAL}>Nhập phòng khác</option>
                </select><ChevronDown />
              </div>)}
              {buildingId === MANUAL && field('otherBuilding', 'Tên tòa nhà', <Input {...attrs('otherBuilding')} {...register('otherBuilding')} maxLength={100} placeholder="Như trên giấy cọc" />)}
              {roomId === MANUAL && field('otherRoom', 'Số phòng', <Input {...attrs('otherRoom')} {...register('otherRoom')} maxLength={50} placeholder="Ví dụ 301" />)}
              {missing && <p role="alert" className="sd-full sd-error">Danh sách đã thay đổi. Chọn lại tòa, phòng hoặc nhập tay theo giấy cọc.</p>}
            </div>
            {buildingId && <div className="sd-rates" role="note" aria-label="Hoa hồng tham khảo">
              <b>Hoa hồng</b>
              {notes.length ? notes.map((text, index) => <span key={index}>{text}</span>) :
                <span>{refreshFailed ? 'Chưa tải được tỷ lệ' : 'Hỏi quản lý'}</span>}
            </div>}
          </section>
          <section className="sd-card sd-customer">
            <h2><UserRound />Khách đặt cọc</h2>
            <div className="sd-fields">
              {field('customer', 'Họ tên khách', <Input {...attrs('customer')} {...register('customer')} maxLength={100} placeholder="Họ và tên" />)}
              {field('customerPhone', 'Điện thoại khách', <Input {...attrs('customerPhone')} {...register('customerPhone')} type="tel" placeholder="Số điện thoại" />)}
              {field('identity', 'CCCD khách', <Input {...attrs('identity')} {...register('identity')} inputMode="numeric" maxLength={20} placeholder="12 chữ số" />, true)}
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
            <h2><Landmark />Sale nhận hoa hồng</h2>
            <div className="sd-fields">
              {field('bank', 'Ngân hàng', <Input {...attrs('bank')} {...register('bank')} maxLength={100} placeholder="Tên ngân hàng" />)}
              {field('account', 'Số tài khoản nhận tiền', <Input {...attrs('account')} {...register('account')} inputMode="numeric" maxLength={40} placeholder="Số tài khoản" />)}
              {field('holder', 'Tên chủ tài khoản', <Input {...attrs('holder')} {...register('holder')} maxLength={100} placeholder="Tên đăng ký tại ngân hàng" />, true)}
              <label className="sd-full">
                <span className="sr-only">Ghi chú</span>
                <Input {...attrs('note')} {...register('note')} maxLength={500} placeholder="Ghi chú nếu có" />
              </label>
            </div>
          </section>
          <div className="sd-actions">
            {errors.root && <p className="sd-error" role="alert">{errors.root.message}</p>}
            <Button type="submit" disabled={busy || !!missing || isSubmitting} className="sd-submit">
              {busy ? 'Đang xử lý tệp…' : isSubmitting ? 'Đang tạo hồ sơ…' : 'Xem lại hồ sơ'} <ArrowRight size={17} />
            </Button>
          </div>
        </fieldset>
      </form>}
    </div>
  </div>;
}
