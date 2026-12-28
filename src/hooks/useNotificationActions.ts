import { notifyActionError } from '@/lib/asyncActionFeedback';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from './useAuth';
import { toast } from 'sonner';
import { useOrganization } from '@/contexts/OrganizationContext';
import { importInBackground } from '@/lib/chunkReload';
import type { CreateNotificationInput } from './useNotifications';

// Nạp phần dọn màn khóa khi người dùng thực sự đánh dấu đã đọc.
export function dongThongBaoHeDieuHanh(notificationIds: readonly string[]): void {
  if (notificationIds.length === 0) return;
  void importInBackground(() => import('@/lib/push/osNotifications'))
    .then((os) => os.dongThongBaoDaDoc(notificationIds))
    .catch((error: unknown) => console.warn('[push] chưa đóng được thông báo hệ điều hành đã đọc', error));
}

/** Mỗi lượt gửi ngần này mã: danh sách mã nằm trên địa chỉ của lệnh, dài quá thì máy chủ từ chối. */
const READ_BATCH = 100;

/**
 * Hook to mark one notification, or a list of them, as read
 */
export function useMarkAsRead() {
  const queryClient = useQueryClient();
  const { data: user } = useAuth();

  return useMutation({
    mutationFn: async (notificationIds: string | readonly string[]) => {
      if (!user?.id) throw new Error('User not authenticated');
      const ids = typeof notificationIds === 'string' ? [notificationIds] : notificationIds;

      // Dòng không thuộc mình, hoặc đã bị xoá, thì đơn giản là không có dòng nào đổi.
      for (let start = 0; start < ids.length; start += READ_BATCH) {
        const { error } = await supabase
          .from('notifications')
          .update({ status: 'READ' })
          .in('id', ids.slice(start, start + READ_BATCH))
          .eq('user_id', user.id);
        if (error) throw error;
      }
    },
    onSuccess: (_data, notificationIds) => {
      // Invalidate all notification queries to refresh
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      // Đã đọc trong app ⇒ thông báo cùng dòng trên màn khoá máy này hết ý nghĩa.
      dongThongBaoHeDieuHanh(typeof notificationIds === 'string' ? [notificationIds] : notificationIds);
    },
    onError: (error) => {
      notifyActionError(error, 'Chưa xác nhận được kết quả đánh dấu thông báo đã đọc');
    },
  });
}

/**
 * Hook to mark all notifications as read
 */
export function useMarkAllAsRead() {
  const queryClient = useQueryClient();
  const { data: user } = useAuth();
  const { selectedOrganizationId } = useOrganization();

  return useMutation({
    mutationFn: async () => {
      if (!user?.id) throw new Error('User not authenticated');

      let query = supabase
        .from('notifications')
        .update({ status: 'READ' })
        .eq('user_id', user.id)
        .eq('channel', 'IN_APP')
        // Chưa đọc = PENDING ở mọi nơi. `neq READ` cũ quét cả CANCELLED (việc đã xong),
        // mà guard server chỉ cho người dùng đổi PENDING→READ.
        .eq('status', 'PENDING');
      // Cùng phạm vi với hộp thư đang hiện: không đánh dấu ngầm thông báo của công ty khác.
      if (selectedOrganizationId) query = query.eq('organization_id', selectedOrganizationId);
      const { data, error } = await query.select('id');

      if (error) throw error;
      if (!Array.isArray(data)) throw new Error("Chưa xác nhận được số thông báo đã thay đổi.");
      return data;
    },
    onSuccess: (rows) => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      dongThongBaoHeDieuHanh(rows.map((row) => row.id));
      if (rows.length) toast.success(`Đã đánh dấu ${rows.length} thông báo là đã đọc.`);
      else toast.info('Không có thông báo chưa đọc cần thay đổi.');
    },
    onError: (error) => {
      notifyActionError(error, 'Chưa xác nhận được kết quả đánh dấu các thông báo đã đọc');
    },
  });
}

/**
 * Hook to create a new notification
 */
export function useCreateNotification() {
  const queryClient = useQueryClient();
  const { data: user } = useAuth();

  return useMutation({
    mutationFn: async (input: CreateNotificationInput) => {
      if (!user?.id) throw new Error('User not authenticated');

      // types.ts chưa regen sau khi thêm enum 'SALARY_BONUS' → cast (pattern như push.ts)
      const { data, error } = await supabase
        .from('notifications')
        .insert({
          user_id: user.id,
          ...input,
        })
        .select()
        .single();

      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      toast.success('Thông báo đã được tạo thành công');
    },
    onError: (error) => {
      notifyActionError(error, 'Chưa xác nhận được kết quả tạo thông báo');
    },
  });
}

/**
 * Hook to delete a notification
 */
export function useDeleteNotification() {
  const queryClient = useQueryClient();
  const { data: user } = useAuth();

  return useMutation({
    mutationFn: async (notificationId: string) => {
      if (!user?.id) throw new Error('User not authenticated');

      const { data, error } = await supabase
        .from('notifications')
        .delete()
        .eq('id', notificationId)
        .eq('user_id', user.id)
        .select('id');

      if (error) throw error;
      return data ?? [];
    },
    onSuccess: (rows) => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      // Trước đây toast "thành công" cả khi xoá 0 dòng (dòng của người khác / đã bị xoá).
      if (rows.length) toast.success('Thông báo đã được xóa thành công');
      else toast.info('Thông báo không còn tồn tại');
    },
    onError: (error) => {
      notifyActionError(error, 'Chưa xác nhận được kết quả xóa thông báo');
    },
  });
}

/**
 * Hook to delete all read notifications
 */
export function useDeleteAllRead() {
  const queryClient = useQueryClient();
  const { data: user } = useAuth();
  const { selectedOrganizationId } = useOrganization();

  return useMutation({
    mutationFn: async () => {
      if (!user?.id) throw new Error('User not authenticated');

      let query = supabase
        .from('notifications')
        .delete()
        .eq('user_id', user.id)
        .eq('channel', 'IN_APP')
        .eq('status', 'READ');
      // Cùng phạm vi với hộp thư đang hiện: không xoá ngầm thông báo của công ty khác.
      if (selectedOrganizationId) query = query.eq('organization_id', selectedOrganizationId);
      const { data, error } = await query.select('id');

      if (error) throw error;
      if (!Array.isArray(data)) throw new Error("Chưa xác nhận được số thông báo đã thay đổi.");
      return data;
    },
    onSuccess: (rows) => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      if (rows.length) toast.success(`Đã xóa ${rows.length} thông báo đã đọc.`);
      else toast.info('Không có thông báo đã đọc để xóa.');
    },
    onError: (error) => {
      notifyActionError(error, 'Chưa xác nhận được kết quả xóa thông báo');
    },
  });
}
