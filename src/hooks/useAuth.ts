import { crmWebOrigin } from '@/lib/mobileRuntime';
import { notifyActionError } from '@/lib/asyncActionFeedback';
import { importInBackground } from '@/lib/chunkReload';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { User, Session } from '@supabase/supabase-js';
import { useNavigate } from 'react-router-dom';
import { useToast } from '@/hooks/use-toast';
import { safeAuthRedirect } from '@/lib/authRedirect';
import { abortPhotoOwner } from '@/lib/storage/photoResume';
import { restartAtLogin } from '@/lib/accountBrowserState';
import {
  isAuthBootstrapTimeoutError,
  withAuthBootstrapTimeout,
} from '@/lib/authBootstrap';

// =============================================
// Types
// =============================================

export interface LoginData {
  identifier: string; // Can be phone or email
  password: string;
  rememberMe?: boolean;
  redirectTo?: string;
}

export interface ForgotPasswordData {
  email: string;
}

// =============================================
// Helper Functions
// =============================================

/**
 * Checks if input is a phone number (10-11 digits)
 */
const isPhoneNumber = (input: string): boolean => {
  return /^[0-9]{10,11}$/.test(input.trim());
};

/**
 * Checks if input looks like an email (RFC-light: contains "@" with chars on both sides)
 */
const isEmail = (input: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.trim());

/**
 * Converts phone number to synthetic email for Supabase Auth.
 */
const phoneToEmail = (phone: string): string => {
  return `${phone.trim()}@phone.ihomecrm.local`;
};

/**
 * Converts a free-form username to a synthetic email for Supabase Auth.
 * Lowercased, accents stripped, anything not [a-z0-9._-] becomes "-".
 */
const usernameToEmail = (raw: string): string => {
  const slug = raw
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'user'}@username.ihomecrm.local`;
};

/**
 * Normalizes identifier (email | phone | free-form username) → email format
 * for Supabase Auth.
 */
const normalizeIdentifier = (identifier: string): string => {
  const trimmed = identifier.trim();
  if (isEmail(trimmed)) return trimmed;
  if (isPhoneNumber(trimmed)) return phoneToEmail(trimmed);
  // Treat anything else as a username (allow Vietnamese, spaces, etc.).
  return usernameToEmail(trimmed);
};

// =============================================
// Get Current User
// =============================================

export const useAuth = () => {
  return useQuery({
    queryKey: ['auth', 'user'],
    // Đọc session LOCAL thay vì getUser() (round-trip mạng chặn first render).
    // Cache được giữ tươi bởi listener onAuthStateChange toàn cục trong App.tsx
    // (INITIAL_SESSION / SIGNED_IN / TOKEN_REFRESHED / SIGNED_OUT) nên
    // staleTime: Infinity an toàn. RLS vẫn kiểm server-side mọi request dữ liệu.
    queryFn: async (): Promise<User | null> => {
      const { data: { session }, error } = await withAuthBootstrapTimeout(
        supabase.auth.getSession(),
      );
      if (error) throw error;
      return session?.user ?? null;
    },
    staleTime: Infinity,
    retry: (failureCount, error) => !isAuthBootstrapTimeoutError(error) && failureCount < 1,
  });
};

// =============================================
// Get Session
// =============================================

export const useSession = () => {
  return useQuery({
    queryKey: ['auth', 'session'],
    queryFn: async (): Promise<Session | null> => {
      const { data: { session }, error } = await withAuthBootstrapTimeout(
        supabase.auth.getSession(),
      );
      if (error) throw error;
      return session;
    },
    staleTime: Infinity, // listener toàn cục trong App.tsx giữ cache tươi
    retry: (failureCount, error) => !isAuthBootstrapTimeoutError(error) && failureCount < 1,
  });
};

// =============================================
// Đăng ký công khai — ĐÃ BỎ (15/09/2026, chủ quyết)
// =============================================
//
// `useRegister` gọi `supabase.auth.signUp`, mà trigger `handle_new_user` dựng
// hàng `profiles` KHÔNG kèm organization_id → tài khoản mồ côi: không thuộc
// công ty nào, không lọt chính sách biên giới, không gỡ được bằng giao diện.
// Đường tạo tài khoản duy nhất còn lại là edge function `admin-create-user`
// (nhận org + vai). Route /register cũng đã bỏ khỏi publicRoutes.tsx.
//
// Còn một nửa nằm ngoài kho này: công tắc "Enable signups" của Supabase Auth
// phải tắt bằng Management API — nếu không, endpoint /auth/v1/signup vẫn nhận
// request dù app không còn màn hình nào gọi nó.

// =============================================
// Login
// =============================================

export const useLogin = () => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationKey: ['auth', 'login'],
    mutationFn: async (data: LoginData) => {
      // Normalize identifier (phone → email format, or keep email as-is)
      const email = normalizeIdentifier(data.identifier);

      const { data: authData, error } = await supabase.auth.signInWithPassword({
        email,
        password: data.password,
      });

      if (error) throw error;
      return authData;
    },
    onSuccess: (_authData, variables) => {
      // Invalidate and refetch user data
      queryClient.invalidateQueries({ queryKey: ['auth'] });

      toast({
        title: 'Đăng nhập thành công',
        description: 'Chào mừng bạn trở lại.',
      });

      // Variables retain the submitted destination even if SIGNED_IN already
      // unmounted Login via PublicRoute before this request resolves.
      navigate(safeAuthRedirect(variables.redirectTo) ?? '/', { replace: true });
    },
    onError: (error: Error) => {
      if (error.message === 'Invalid login credentials') {
        toast({
          variant: 'destructive',
          title: 'Có lỗi xảy ra khi đăng nhập',
          description: 'Tên đăng nhập / Số điện thoại / Email hoặc mật khẩu không đúng',
        });
      } else {
        notifyActionError(error, 'Chưa đăng nhập được');
      }
    },
  });
};

// =============================================
// Logout
// =============================================

/** Trần chờ dọn push trước khi đăng xuất (kể cả lúc tải module push). */
export const LOGOUT_PUSH_DEADLINE_MS = 3000;

/**
 * Gỡ đăng ký push của máy này, best-effort, tối đa LOGOUT_PUSH_DEADLINE_MS và
 * không bao giờ ném. Phải chạy TRƯỚC signOut: xoá dòng push_subscriptions của
 * chính mình cần phiên còn sống. Module push nạp lười (như main.tsx) để không
 * kéo nó vào chunk vào app; chính lần nạp đó cũng nằm trong trần chờ.
 */
async function goDangKyPushTruocKhiThoat(): Promise<void> {
  try {
    await withAuthBootstrapTimeout(
      importInBackground(() => import('@/lib/push')).then((push) => push.disablePushForLogout(LOGOUT_PUSH_DEADLINE_MS)),
      LOGOUT_PUSH_DEADLINE_MS,
    );
  } catch (error) {
    if (!isAuthBootstrapTimeoutError(error)) console.warn('[logout] chưa gỡ được đăng ký push', error);
  }
}

export const useLogout = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ['auth', 'logout'],
    mutationFn: async () => {
      // Máy dùng chung: không để push của tài khoản vừa thoát tiếp tục hiện trên
      // màn khoá (xem disablePushForLogout trong src/lib/push.ts).
      // Không để chuyển trang ngắt giao dịch xoá ảnh. Khi chưa chọn công ty
      // lấy người dùng từ cache phiên. IndexedDB có hạn chờ riêng 6 giây.
      const userId = queryClient.getQueryData<User>(['auth', 'user'])?.id;
      await Promise.all([goDangKyPushTruocKhiThoat(), abortPhotoOwner(true, userId)]);
      // scope 'local': chỉ đăng xuất thiết bị này. Mặc định 'global' thu hồi
      // session ở MỌI thiết bị — 1 phiên (tab khác / máy khác / phiên test)
      // đăng xuất là các phiên còn lại chết theo, lần đăng xuất sau dính
      // 403 + "Auth session missing!".
      const { error } = await supabase.auth.signOut({ scope: 'local' });
      if (error) {
        // Session đã mất/bị thu hồi phía server → vẫn coi là đăng xuất
        // thành công, chỉ cần dọn state local. Không throw để user không
        // kẹt ở trạng thái nửa-đăng-nhập.
        console.warn('[logout] signOut error (bỏ qua, vẫn dọn local):', error.message);
        // signOut lỗi giữa chừng có thể CHƯA xoá session trong storage;
        // nếu không dọn tay, getSession() vẫn thấy user → PublicRoute
        // bounce từ /login ngược về "/" (verify trên prod 03/07).
        Object.keys(localStorage)
          .filter((k) => /^sb-.+-auth-token/.test(k))
          .forEach((k) => localStorage.removeItem(k));
      }
    },
    onSuccess: () => {
      queryClient.clear();
      // Nạp lại HẲN trang /login thay vì điều hướng trong app: bộ lọc, cache và state
      // của tài khoản vừa thoát không sang được tài khoản đăng nhập kế tiếp (báo lỗi
      // 06/10/2026 — NATHAN thấy 0 hợp đồng vì tab giữ bộ lọc toà của tài khoản trước).
      // Lời chào "Đã đăng xuất" bỏ theo trang cũ; màn đăng nhập hiện ra là đủ báo.
      restartAtLogin();
    },
    onError: (error: Error) => {
      notifyActionError(error, 'Chưa đăng xuất được khỏi thiết bị này');
    },
  });
};

// =============================================
// Forgot Password
// =============================================

export const useForgotPassword = () => {
  const { toast } = useToast();

  return useMutation({
    mutationKey: ['auth', 'forgot-password'],
    mutationFn: async (data: ForgotPasswordData) => {
      const { error } = await supabase.auth.resetPasswordForEmail(data.email, {
        redirectTo: `${crmWebOrigin()}/reset-password`,
      });

      if (error) throw error;
    },
    onSuccess: () => {
      toast({
        title: 'Đã tiếp nhận yêu cầu đặt lại mật khẩu',
        description: 'Hãy kiểm tra hộp thư và thư rác. Nếu không thấy thư, hãy nhờ chủ công ty hoặc quản trị hệ thống hỗ trợ.',
      });
    },
    onError: (error: Error) => {
      notifyActionError(error, 'Chưa gửi được yêu cầu đặt lại mật khẩu');
    },
  });
};

// =============================================
// Reset Password (Update Password)
// =============================================

export interface ResetPasswordData {
  password: string;
}

export const useResetPassword = () => {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ['auth', 'reset-password'],
    mutationFn: async (data: ResetPasswordData) => {
      const { error } = await supabase.auth.updateUser({
        password: data.password,
      });

      if (error) throw error;
    },
    onSuccess: () => {
      // Clear auth cache
      queryClient.invalidateQueries({ queryKey: ['auth'] });

      toast({
        title: 'Mật khẩu đã được đổi thành công',
        description: 'Bạn có thể đăng nhập với mật khẩu mới.',
      });
    },
    onError: (error: Error) => {
      notifyActionError(error, 'Chưa đổi được mật khẩu');
    },
  });
};
