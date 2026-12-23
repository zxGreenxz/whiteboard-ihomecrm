import { Suspense } from 'react';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { isPhoneScreen, lazyWithRetry as lazy } from '@/lib/lazyWithRetry';

const DesktopHome = lazy(() => import('./DesktopHome'));
const HomeLauncher = lazy(() => import('./HomeLauncher'));

// Chọn đồng bộ để điện thoại không tải Bảng chính và các truy vấn của nó lúc mở app.
const HomeRoute = () => {
  const Home = usePhoneViewport() ? HomeLauncher : DesktopHome;
  return (
    <Suspense fallback={null}>
      <Home />
    </Suspense>
  );
};

HomeRoute.preload = () => (isPhoneScreen() ? HomeLauncher : DesktopHome).preload();

export default HomeRoute;
