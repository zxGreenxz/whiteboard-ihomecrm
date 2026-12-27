import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  usePendingUiPreferenceSaves,
  useSetUiPreference,
  useUiPreferences,
} from '@/hooks/useUiPreferences';
import { parseSavedMenu, SIDEBAR_MENU_PREF_KEY, type MenuLayout } from './sidebarMenuLayout';

/**
 * Chờ cách sắp xếp đã lưu tối đa chừng này trước khi vẽ menu. Vẽ ngay menu mặc
 * định rồi đổi chỗ một nhịp sau thì người dùng bấm nhầm mục; chờ mãi thì mạng yếu
 * không có menu mà dùng.
 */
export const MENU_PREFERENCE_WAIT_MS = 1500;

export interface SidebarMenuPreference {
  /** `null` = chưa sắp xếp lần nào hoặc chưa đọc được ⇒ menu mặc định. */
  saved: MenuLayout | null;
  /** Còn trong thời gian chờ đọc lần đầu: khoan vẽ menu. */
  waiting: boolean;
  /**
   * Chỉ cho sắp xếp khi đã đọc được bản hiện có: lưu đè lên thứ chưa đọc được là
   * xoá cách sắp xếp đã đặt ở máy khác.
   */
  canEdit: boolean;
  readFailed: boolean;
  retryRead: () => void;
  saving: boolean;
  /** Lệnh lưu đang nằm chờ vì mất mạng; có mạng lại thì tự gửi. */
  waitingForNetwork: boolean;
  /** Ném lỗi khi máy chủ không nhận. `null` = về mặc định. */
  save: (value: Record<string, unknown> | null) => Promise<void>;
}

/** Cách sắp xếp menu trái của tài khoản đang đăng nhập. */
export function useSidebarMenu(): SidebarMenuPreference {
  const prefs = useUiPreferences();
  const savePref = useSetUiPreference({ inlineError: true });
  const pendingSaves = usePendingUiPreferenceSaves(SIDEBAR_MENU_PREF_KEY);
  const [timedOut, setTimedOut] = useState(false);

  const canEdit = prefs.data !== undefined;
  // Đã hỏng một lần thì menu mặc định đang được dùng: đọc lại ở phía sau, không che nó đi.
  const reading =
    !canEdit && prefs.fetchStatus === 'fetching' && prefs.failureCount === 0 && prefs.errorUpdateCount === 0;
  useEffect(() => {
    if (!reading) return;
    const timer = setTimeout(() => setTimedOut(true), MENU_PREFERENCE_WAIT_MS);
    return () => clearTimeout(timer);
  }, [reading]);

  const raw = prefs.data?.[SIDEBAR_MENU_PREF_KEY];
  const saved = useMemo(() => parseSavedMenu(raw), [raw]);

  const { refetch } = prefs;
  const retryRead = useCallback(() => void refetch(), [refetch]);
  const { mutateAsync } = savePref;
  const save = useCallback(
    async (value: Record<string, unknown> | null) => {
      await mutateAsync({ key: SIDEBAR_MENU_PREF_KEY, value });
    },
    [mutateAsync],
  );

  return {
    saved,
    waiting: reading && !timedOut,
    canEdit,
    readFailed: prefs.isError && !canEdit,
    retryRead,
    saving: pendingSaves.length > 0,
    waitingForNetwork: pendingSaves.some(Boolean),
    save,
  };
}
