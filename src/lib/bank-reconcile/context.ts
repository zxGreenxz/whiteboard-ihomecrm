import { createContext, useContext } from 'react';
import type { PermissionsMap } from '@/hooks/useMyPermissions';
import type { Scope } from './queries';
import type { SavedCollection } from './collection';

// Khung gốc nạp tệp này ngay khi mở web. Thứ chỉ màn đối soát dùng thì để ở tệp khác.
export const flagKey = ({ org, actor, permissions }: Scope) => ['bank-reconcile-enabled', org, actor, permissions] as const;
export const flagLifetime = 10 * 60 * 1000;

type Access = Scope & { rights?: PermissionsMap; afterSave: (org: string | null | undefined, rows?: SavedCollection[]) => void };
export const ReconcileContext = createContext<Access | null>(null);
export const useReconcile = () => useContext(ReconcileContext);
