export const invoiceReloadingMessage = 'Chưa tạo hoá đơn. Máy đang tải lại số liệu, đợi vài giây rồi bấm Tạo lại';

type ReasonKind = 'no-meter' | 'manual-zero' | 'missing' | 'invalid' | 'lower' | 'equal' | 'zero-rate' | 'rounded';

type Reading = number | '' | null | undefined;

interface ZeroElectricInput {
  hasMeter: boolean;
  form?: 'single' | 'excel';
  previous: number;
  current: Reading;
  amount: number;
  rate: number;
  overridden?: boolean;
  capturedReadingsEqual?: boolean;
}

const formatReading = (value: number) => value.toLocaleString('vi-VN', { maximumFractionDigits: 6 });

export function lowerElectricReadingMessage(previous: number, current: Reading, form: ZeroElectricInput['form'] = 'excel'): string | null {
  if (typeof current !== 'number' || !Number.isFinite(current) || !Number.isFinite(previous) || current >= previous) return null;
  if (current === 0) return 'Chưa nhập số cuối, hoặc đang là 0.';
  const fix = form === 'single' ? 'sửa ô Chỉ số đầu' : 'bấm bút chì sửa số đầu';
  return `Số cuối ${formatReading(current)} thấp hơn số đầu ${formatReading(previous)}. Số ${formatReading(current)} sẽ không được lưu. Nếu số đầu sai thì ${fix}.`;
}

export function zeroElectricReason({ hasMeter, form, previous, current, amount, rate, overridden, capturedReadingsEqual }: ZeroElectricInput): {
  kind: ReasonKind;
  message: string;
} | null {
  if (Math.round(amount) > 0) return null;
  if (!hasMeter) return { kind: 'no-meter', message: 'Không có đồng hồ trên máy' };
  if (capturedReadingsEqual === undefined && typeof current === 'number' && !Number.isFinite(current)) {
    return { kind: 'invalid', message: 'Số cuối chưa hợp lệ.' };
  }
  // Cảnh báo số cuối không lưu được cần rõ ngay cả khi tiền điện 0đ được sửa tay.
  const lowerReading = capturedReadingsEqual === undefined ? lowerElectricReadingMessage(previous, current, form) : null;
  if (lowerReading) return { kind: 'lower', message: lowerReading };
  if (overridden) return { kind: 'manual-zero', message: 'Tiền điện gõ tay là 0đ.' };
  if (capturedReadingsEqual === undefined && typeof current !== 'number') return { kind: 'missing', message: 'Chưa nhập số cuối.' };
  if (rate === 0) return { kind: 'zero-rate', message: 'Đơn giá điện đang là 0đ.' };
  if (capturedReadingsEqual ?? (current === previous)) return {
    kind: 'equal',
    message: 'Số cuối bằng số đầu. Nếu kỳ này đã ghi số mà chưa có hoá đơn, hoặc đang lập lại hoá đơn đã huỷ, thì số đầu đang là số của kỳ này. ' +
      (form === 'single' ? 'Hãy sửa ô Chỉ số đầu.' : 'Bấm bút chì sửa lại số đầu.'),
  };
  return { kind: 'rounded', message: 'Tiền điện làm tròn còn 0đ.' };
}
