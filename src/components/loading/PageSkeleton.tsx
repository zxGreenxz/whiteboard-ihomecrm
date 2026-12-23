import { LoadingState } from './LoadingState';
import { sharedWait } from './sharedWait';

/**
 * Khung chờ DUY NHẤT cho lúc mở màn: cửa công ty, phiên, quyền và tải mã trang đều dùng khung này, nên người dùng thấy một
 * hình đứng yên. Sáu dòng xám, không chữ (chủ chốt 02/10/2026); `label` chỉ cho trình đọc màn hình.
 */
export function PageSkeleton({ label, name, onRetry }: { label: string; name?: string; onRetry?: () => void }) {
  return (
    <div ref={sharedWait} className="ld-page mx-auto min-h-screen w-full max-w-5xl px-4 py-6 md:px-6">
      <LoadingState label={label} name={name} variant="lines" rows={6} onRetry={onRetry} />
    </div>
  );
}
