import { createContext, useContext } from 'react';
import type { PermissionsMap } from '@/hooks/useMyPermissions';
import type { Scope } from './queries';
import type { SavedCollection } from './collection';

export const flagKey = ({ org, actor, permissions }: Scope) => ['bank-reconcile-enabled', org, actor, permissions] as const;
export const ledgerRoot = ({ org, actor }: Pick<Scope, 'org' | 'actor'>) => ['bank-reconcile-ledger', org, actor] as const;
export const flagLifetime = 10 * 60 * 1000;

type Access = Scope & { rights?: PermissionsMap; afterSave: (org: string | null | undefined, rows?: SavedCollection[]) => void };
export const ReconcileContext = createContext<Access | null>(null);
export const useReconcile = () => useContext(ReconcileContext);

export const BulkReport = createContext<((key: string, state?: string) => void) | null>(null);
