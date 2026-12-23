import OnboardingWizard, { useOnboardingState } from '@/components/onboarding/OnboardingWizard';
import { usePrefetchHeavyPages } from '@/hooks/usePrefetchHeavyPages';
import BangChinhPage from '@/pages/bang-chinh/BangChinhPage';

/** Chỉ mở hướng dẫn lần đầu ở trang chủ, không chen vào liên kết trực tiếp tới Bảng chính. */
export default function DesktopHome() {
  usePrefetchHeavyPages();
  const { isCompleted, isLoading } = useOnboardingState();

  return (
    <>
      <BangChinhPage />
      {!isLoading && !isCompleted && <OnboardingWizard />}
    </>
  );
}
