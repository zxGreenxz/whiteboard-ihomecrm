import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Camera, CheckCircle2, Loader2, QrCode, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { CCCDQrData } from '@/lib/cccdQrParser';
import CCCDQrCameraScanner from './CCCDQrCameraScanner';
import { useCccdQrInput, type CccdQrInputStatus } from './useCccdQrInput';
import { useCccdOcr } from './useCccdOcr';
import CCCDOcrReview from './CCCDOcrReview';

interface CCCDQrUploadProps {
  onParsed: (data: CCCDQrData, taskId: number) => void | Promise<void>;
  onTaskStart?: (taskId: number) => void;
}

const statusMessage: Partial<Record<CccdQrInputStatus, string>> = {
  'image-invalid': 'Ảnh không hợp lệ hoặc định dạng chưa được hỗ trợ.',
  'engine-unavailable': 'Bộ đọc QR chưa sẵn sàng. Vui lòng thử lại.',
  'not-found': 'Không tìm thấy mã QR trong ảnh.',
  'not-cccd': 'Mã QR trong ảnh không phải QR CCCD hợp lệ.',
  ambiguous: 'Ảnh có nhiều QR CCCD. Vui lòng chọn ảnh chỉ có một thẻ.',
};

export default function CCCDQrUpload({ onParsed, onTaskStart }: CCCDQrUploadProps) {
  const [isDragOver, setIsDragOver] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraSuccess, setCameraSuccess] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const currentTaskIdRef = useRef(0);
  const onParsedRef = useRef(onParsed);
  const onTaskStartRef = useRef(onTaskStart);
  onParsedRef.current = onParsed;
  onTaskStartRef.current = onTaskStart;
  const ocr = useCccdOcr(onParsed);
  const cancelOcr = ocr.cancel;

  const handleTaskStart = useCallback((taskId: number) => {
    currentTaskIdRef.current = taskId;
    cancelOcr();
    setCameraSuccess(false);
    onTaskStartRef.current?.(taskId);
  }, [cancelOcr]);
  const qr = useCccdQrInput({ onParsed, onTaskStart: handleTaskStart, onFallback: (file, taskId) => {
    // A full QR OpenCV heap is released before allocating the OCR runtime.
    qr.disposeScanner();
    void ocr.start(file, taskId);
  } });
  const { acceptFile, reset } = qr;

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const handleDrop = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    setIsDragOver(false);
    const file = event.dataTransfer.files[0];
    if (file) void acceptFile(file);
  }, [acceptFile]);

  const handleFileChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) void acceptFile(file);
    event.target.value = '';
  }, [acceptFile]);

  const handleCameraParsed = useCallback(async (data: CCCDQrData) => {
    const taskId = reset();
    await onParsedRef.current(data, taskId);
    if (mountedRef.current && currentTaskIdRef.current === taskId) {
      setCameraSuccess(true);
    }
  }, [reset]);

  const handleCameraCapture = useCallback(async (file: File) => {
    setCameraOpen(false);
    await acceptFile(file);
  }, [acceptFile]);

  const error = ocr.status === 'idle' ? statusMessage[qr.status] : undefined;

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 flex-wrap">
        <QrCode className="h-4 w-4 text-green-600" />
        <h3 className="text-sm font-semibold text-gray-700">Đọc CCCD</h3>
        <span className="hidden md:inline text-xs text-muted-foreground flex-1 min-w-[120px]">
          Camera/upload/Ctrl+V để tự động điền thông tin
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 gap-1.5 text-xs max-md:ml-auto max-md:h-11"
          onClick={() => { qr.reset(); qr.disposeScanner(); setCameraOpen(true); }}
        >
          <Camera className="h-3.5 w-3.5" />
          Quét bằng camera
        </Button>
      </div>

      <div
        ref={qr.zoneRef}
        data-testid="cccd-qr-zone"
        data-clipboard-image-paste-target="qr"
        tabIndex={0}
        role="button"
        aria-label="Chọn hoặc dán ảnh QR CCCD"
        onKeyDown={event => {
          if (event.target !== event.currentTarget || event.repeat) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            inputRef.current?.click();
          }
        }}
        onMouseEnter={qr.onMouseEnter}
        onMouseLeave={qr.onMouseLeave}
        onDrop={handleDrop}
        onDragOver={(event) => { event.preventDefault(); setIsDragOver(true); }}
        onDragLeave={() => setIsDragOver(false)}
        onClick={(event) => {
          event.currentTarget.focus();
          inputRef.current?.click();
        }}
        className={cn(
          'w-full min-h-12 md:min-h-28 rounded-lg border-2 border-dashed cursor-pointer transition-colors',
          isDragOver ? 'border-green-500 bg-green-50' : 'border-gray-300 hover:border-gray-400 bg-gray-50',
        )}
      >
        {qr.previewUrl ? (
          <div className="flex items-start gap-3 p-2">
            <div className="relative w-24 h-24 rounded-md border overflow-hidden bg-white shrink-0">
              <img src={qr.previewUrl} alt="QR CCCD đang xử lý" className="w-full h-full object-contain" />
              <button
                type="button"
                onClick={(event) => { event.stopPropagation(); qr.reset(); }}
                className="absolute top-1 right-1 bg-red-500 text-white rounded-full p-1"
                aria-label="Xoá ảnh QR"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
            <div className="flex-1 text-sm pt-1">
              {qr.status === 'decoding' && (
                <div className="flex items-center gap-2 text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Đang đọc QR...</span>
                </div>
              )}
              {(ocr.status === 'loading' || ocr.status === 'reading') && <div role="status" className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin"/><span>{ocr.status === 'loading' ? 'Đang tải bộ đọc ảnh…' : 'Đang đọc thông tin trên thẻ…'}</span></div>}
              {ocr.status === 'applied' && <p className="text-green-600">Đã điền thông tin đã kiểm tra.</p>}
              {qr.status === 'success' && (
                <div className="flex items-center gap-2 text-green-600">
                  <CheckCircle2 className="h-4 w-4" />
                  <span>Đã tự động điền thông tin CCCD.</span>
                </div>
              )}
              {error && (
                <div className="flex items-center gap-2 text-red-600">
                  <AlertCircle className="h-4 w-4" />
                  <span>{error}</span>
                </div>
              )}
              <p className="mt-2 text-xs text-muted-foreground">Dán hoặc chọn ảnh khác để thay thế.</p>
            </div>
          </div>
        ) : (
          <div className="flex min-h-12 gap-2 md:gap-0 md:h-28 md:flex-col items-center justify-center">
            <QrCode className="h-6 w-6 text-muted-foreground" />
            <span className="md:hidden text-sm">Chọn ảnh mã QR trên CCCD</span>
            <span className="hidden md:inline text-xs text-muted-foreground mt-1">
              Kéo thả, click hoặc Ctrl+V ảnh chứa mã QR CCCD
            </span>
            {cameraSuccess && (
              <span className="mt-1 text-xs text-green-600 flex items-center gap-1">
                <CheckCircle2 className="h-3 w-3" /> Đã đọc QR từ camera
              </span>
            )}
            {error && <span className="mt-1 text-xs text-red-600">{error}</span>}
          </div>
        )}
      </div>

      {ocr.result?.status === 'review' && <CCCDOcrReview review={ocr.result} onApply={ocr.apply} busy={ocr.status === 'applying'}/>}
      {ocr.result && ocr.result.status !== 'review' && ocr.result.status !== 'cancelled' && <div role="alert" className="space-y-2 text-sm">
        <p>{ocr.result.status === 'ambiguous' ? 'Ảnh có nhiều thẻ. Hãy chọn ảnh chỉ có một mặt trước CCCD.' : ocr.result.status === 'image-invalid' ? 'Ảnh không hợp lệ hoặc vượt giới hạn. Hãy chọn ảnh khác.' : ocr.result.status === 'timeout' ? 'Chưa đọc xong ảnh. Hãy thử lại với ảnh thẻ rõ và ngay ngắn.' : 'Chưa tải được bộ đọc ảnh. Kiểm tra kết nối rồi thử lại.'}</p>
        {(ocr.result.status === 'timeout' || ocr.result.status === 'engine-unavailable') && <Button type="button" variant="outline" onClick={ocr.retry}>Thử đọc ảnh lại</Button>}
      </div>}

      <input
        ref={inputRef}
        data-testid="cccd-qr-file-input"
        type="file"
        accept="image/png,image/jpeg,image/jpg,image/webp"
        onChange={handleFileChange}
        className="hidden"
      />

      <CCCDQrCameraScanner
        open={cameraOpen}
        onOpenChange={setCameraOpen}
        onParsed={handleCameraParsed}
        onCapture={handleCameraCapture}
      />
    </div>
  );
}
