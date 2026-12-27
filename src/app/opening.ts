// Mở app: chạy sớm hai việc mà trước đây phải đợi React vẽ tới nơi mới bắt đầu.
//   1. Hỏi danh bạ công ty, hồ sơ, cờ chủ công ty và quyền trong công ty máy đã nhớ, cùng một lúc.
//   2. Tải mã của màn đang mở.
// Cả hai chỉ là ĐI TRƯỚC. Cửa đăng nhập, công ty và quyền vẫn ở đúng chỗ cũ và vẫn đợi máy chủ trả lời; đi trước hỏng
// thì nơi cần tự làm lại. Công ty máy nhớ khác công ty máy chủ chọn thì khoá quyền khác nhau: câu trả lời sớm bị bỏ,
// quyền được hỏi lại.
import { Children, isValidElement, type ReactNode } from 'react';
import { createRoutesFromElements, matchRoutes } from 'react-router-dom';
import { companyOwnerQuery } from '@/hooks/useIsCompanyOwner';
import { myPermissionsQuery } from '@/hooks/useMyPermissions';
import { supabase } from '@/integrations/supabase/client';
import { AUTH_USER_QUERY_KEY } from '@/lib/authQueryCache';
import { landlordPortalSlugFromHost } from '@/lib/landlordPortalHost';
import { preloadPhonePages } from '@/lib/lazyWithRetry';
import { openingDirectory, openingProfile } from '@/lib/openingReads';
import { LandlordPortalPage } from './lazyPages';
import { queryClient } from './providers/QueryProvider';
import { appRoutes } from './routes';

type Preload = () => Promise<unknown>;
const ignore = (): void => { /* nơi cần tự hỏi hoặc tự tải lại, và tự báo lỗi */ };

/** Công ty máy đã nhớ cho người này (companyPreference.ts ghi). Chỉ xem, không chuyển đổi khoá cũ. */
function rememberedCompany(userId: string): string | null {
  let id: unknown;
  try {
    id = (JSON.parse(localStorage.getItem(`ihomecrm.selectedOrganizationId:${userId}`) ?? 'null') as { id?: unknown } | null)?.id;
  } catch { /* máy không cho đọc hoặc khoá hỏng: coi như chưa nhớ công ty nào */ }
  return typeof id === 'string' ? id : null;
}

/** Token lấy cùng lúc với mã người trong MỘT phiên và ghim vào lệnh, nên câu trả lời luôn là của đúng người đó. */
export async function startOpeningReads(): Promise<void> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return;
  const userId = session.user.id;
  const asMe = `Bearer ${session.access_token}`;
  // Ghi người dùng trước: đổi tài khoản ở tab khác ngay lúc này thì syncAuthQueryCache nhận ra và bỏ quyền vừa hỏi.
  if (queryClient.getQueryData(AUTH_USER_QUERY_KEY) === undefined) queryClient.setQueryData(AUTH_USER_QUERY_KEY, session.user);
  openingDirectory.remember(userId, (async () => (await supabase.rpc('list_my_copilot_organizations_v1').setHeader('Authorization', asMe).throwOnError()).data as unknown)());
  openingProfile.remember(userId, (async () => (await supabase.from('profiles').select('*').eq('id', userId).single().setHeader('Authorization', asMe).throwOnError()).data as unknown as Record<string, unknown>)());
  const companyId = rememberedCompany(userId);
  if (companyId) void queryClient.prefetchQuery({ ...myPermissionsQuery(companyId), meta: { silent: true } });
  void queryClient.prefetchQuery({ ...companyOwnerQuery, meta: { silent: true } });
}

/** Mọi thứ nạp lười trong phần tử của một route: ProtectedRoute → RequirePermission → (Suspense) → trang. */
export function pagePreloads(node: ReactNode): Preload[] {
  return Children.toArray(node).flatMap((child) => {
    if (!isValidElement<{ children?: ReactNode }>(child)) return [];
    const { preload } = child.type as { preload?: Preload };
    return [...(preload ? [preload] : []), ...pagePreloads(child.props.children)];
  });
}

/** Tải mã của màn ở đường dẫn này, cả bản điện thoại riêng của nó. Bảng «đường dẫn → mã» chính là cây route. */
export async function preloadPageAt(pathname: string, routes: ReactNode = appRoutes): Promise<void> {
  const route = matchRoutes(createRoutesFromElements(routes), pathname)?.at(-1)?.route;
  await Promise.all(pagePreloads(route?.element).map((preload) => preload()));
  await preloadPhonePages();
}

export function startOpening({ hostname, pathname }: Pick<Location, 'hostname' | 'pathname'> = window.location): void {
  // Hỏi trước, tải mã sau, trong cùng một nhịp. Tải mã mà không hỏi trước thì mở màn CHẬM hơn: mã màn nặng chiếm máy đúng lúc
  // cần gửi lệnh (đo 23/12/2026). Đẩy phần tải sang setTimeout cũng chậm hơn: nó xếp sau lượt vẽ đầu của React.
  startOpeningReads().catch(ignore);
  if (landlordPortalSlugFromHost(hostname)) LandlordPortalPage.preload().catch(ignore);
  else preloadPageAt(pathname).catch(ignore);
}
