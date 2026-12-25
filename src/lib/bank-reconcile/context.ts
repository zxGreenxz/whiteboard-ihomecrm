import { createContext, useContext } from 'react';
import type { Scope } from './queries';
import type { SavedCollection } from './collection';

export const flagKey = ({ org, actor }: Pick<Scope, 'org' | 'actor'>) => ['bank-reconcile-enabled', org, actor] as const;
export const flagLifetime = 10 * 60 * 1000;

type Access = Scope & { afterSave: (org: string | null | undefined, rows?: SavedCollection[]) => void };
export const ReconcileContext = createContext<Access | null>(null);
export const useReconcile = () => useContext(ReconcileContext);
