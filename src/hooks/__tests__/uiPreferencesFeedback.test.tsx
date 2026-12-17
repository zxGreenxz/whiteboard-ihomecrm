// @vitest-environment jsdom
import {act,cleanup,renderHook,waitFor} from '@testing-library/react';
import {QueryClient,QueryClientProvider,onlineManager} from '@tanstack/react-query';
import type {ReactNode} from 'react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
const m=vi.hoisted(()=>({rpc:vi.fn(),profile:vi.fn(),error:vi.fn()}));
vi.mock('@/lib/authSession',()=>({getSessionUserId:async()=>'actor-a'}));
vi.mock('sonner',()=>({toast:{error:m.error}}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{rpc:m.rpc,from:()=>{const b={select:()=>b,eq:()=>b,single:m.profile};return b;}}}));
import {usePendingUiPreferenceSaves,useSetUiPreference,useUiPreferences} from '../useUiPreferences';
let qc:QueryClient;const wrapper=({children}:{children:ReactNode})=><QueryClientProvider client={qc}>{children}</QueryClientProvider>;
beforeEach(()=>{vi.clearAllMocks();qc=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});qc.setQueryData(['ui-preferences'],{pd_hideStatCards:false,other:'kept'});m.profile.mockResolvedValue({data:{ui_preferences:{}},error:null});m.rpc.mockResolvedValue({data:{pd_hideStatCards:true,other:'kept'},error:null});});afterEach(()=>{cleanup();qc.clear();});
it('default owner emits one safe failure and rolls back optimistic key',async()=>{m.rpc.mockResolvedValue({data:null,error:{code:'42501',message:'PRIVATE_SQL'}});const h=renderHook(useSetUiPreference,{wrapper});await act(async()=>{await expect(h.result.current.mutateAsync({key:'pd_hideStatCards',value:true})).rejects.toBeDefined();});expect(m.error).toHaveBeenCalledOnce();expect(JSON.stringify(m.error.mock.calls)).not.toContain('PRIVATE_SQL');expect(qc.getQueryData(['ui-preferences'])).toMatchObject({pd_hideStatCards:false,other:'kept'});});
it('inline caller owns error once while hook still rolls back',async()=>{m.rpc.mockResolvedValue({data:null,error:{code:'42501',message:'PRIVATE_SQL'}});const h=renderHook(()=>useSetUiPreference({inlineError:true}),{wrapper});await act(async()=>{await expect(h.result.current.mutateAsync({key:'pd_hideStatCards',value:true})).rejects.toBeDefined();});expect(m.error).not.toHaveBeenCalled();expect(qc.getQueryData(['ui-preferences'])).toMatchObject({pd_hideStatCards:false,other:'kept'});});
it.each([null,[],true,{}, {pd_hideStatCards:false}])('missing/wrong returned preference is not success %j',async data=>{m.rpc.mockResolvedValue({data,error:null});const h=renderHook(useSetUiPreference,{wrapper});await act(async()=>{await expect(h.result.current.mutateAsync({key:'pd_hideStatCards',value:true})).rejects.toBeDefined();});expect(m.error).toHaveBeenCalledOnce();expect(qc.getQueryData(['ui-preferences'])).toMatchObject({pd_hideStatCards:false});});
it('JSONB object key order may change without failing exact nested receipt',async()=>{m.rpc.mockResolvedValue({data:{route:{mode:'manual',ids:['b1']}},error:null});const h=renderHook(useSetUiPreference,{wrapper});await act(async()=>{await expect(h.result.current.mutateAsync({key:'route',value:{ids:['b1'],mode:'manual'}})).resolves.toEqual({route:{mode:'manual',ids:['b1']}});});expect(m.error).not.toHaveBeenCalled();});
it.each([null,{}, {ui_preferences:null}, {ui_preferences:[]}, {ui_preferences:true}])('required preference source cannot become default object %j',async data=>{qc.removeQueries({queryKey:['ui-preferences']});m.profile.mockResolvedValue({data,error:null});const h=renderHook(useUiPreferences,{wrapper});await waitFor(()=>expect(h.result.current.isError).toBe(true));expect(h.result.current.data).toBeUndefined();});
it('true empty JSON object from SQL is legitimate source',async()=>{qc.removeQueries({queryKey:['ui-preferences']});const h=renderHook(useUiPreferences,{wrapper});await waitFor(()=>expect(h.result.current.isSuccess).toBe(true));expect(h.result.current.data).toEqual({});});

it('pending saves: a write waiting for network is seen from another mount, only under its own key, and clears once sent', async () => {
  m.rpc.mockResolvedValue({ data: { home_favorites: ['a'] }, error: null });
  onlineManager.setOnline(false);
  try {
    const writer = renderHook(() => useSetUiPreference({ inlineError: true }), { wrapper });
    // A different mount, like the Home strip after leaving Home and coming back.
    const home = renderHook(() => usePendingUiPreferenceSaves('home_favorites'), { wrapper });
    const other = renderHook(() => usePendingUiPreferenceSaves('pd_hideStatCards'), { wrapper });
    expect(home.result.current).toEqual([]);
    let saved: Promise<unknown> = Promise.resolve();
    act(() => { saved = writer.result.current.mutateAsync({ key: 'home_favorites', value: ['a'] }); });
    await waitFor(() => expect(home.result.current).toEqual([true]));
    expect(other.result.current).toEqual([]);
    expect(m.rpc).not.toHaveBeenCalled();
    await act(async () => { onlineManager.setOnline(true); await saved; });
    await waitFor(() => expect(home.result.current).toEqual([]));
    expect(m.rpc).toHaveBeenCalledOnce();
  } finally {
    onlineManager.setOnline(true);
  }
});

it('pending saves: a write in flight while online reports not-waiting, then clears', async () => {
  let finish: (value: unknown) => void = () => undefined;
  m.rpc.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const writer = renderHook(() => useSetUiPreference({ inlineError: true }), { wrapper });
  const home = renderHook(() => usePendingUiPreferenceSaves('home_favorites'), { wrapper });
  let saved: Promise<unknown> = Promise.resolve();
  act(() => { saved = writer.result.current.mutateAsync({ key: 'home_favorites', value: ['a'] }); });
  await waitFor(() => expect(home.result.current).toEqual([false]));
  await act(async () => { finish({ data: { home_favorites: ['a'] }, error: null }); await saved; });
  await waitFor(() => expect(home.result.current).toEqual([]));
});
