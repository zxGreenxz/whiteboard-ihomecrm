import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Images, Plus, Star, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useOrganization } from '@/contexts/OrganizationContext';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  DIALOG_SCROLL_BODY, DIALOG_STICKY_FOOTER } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { roomPhotoCount } from '@/lib/roomMedia';
import { checkAlbums, roomSaleAlbums, type AlbumSnapshot, type SaleAlbum } from '@/lib/roomSaleAlbums';
import type { SaleRoomInventoryRow } from '@/lib/saleRoomOperations';
import SaleImageManager from './SaleImageManager';

type RoomChoice = { value: string; label: string };
type Props = { options: RoomChoice[]; disabled?: boolean };

export function AlbumSettings({ rooms, disabled }: { rooms?: SaleRoomInventoryRow[]; disabled: boolean }) {
  const options = (rooms ?? []).filter(row => row.capabilities.images)
    .map(row => ({ value: row.room.id, label: `${row.buildingName} · Phòng ${row.name}` }));
  return options.length ? <RoomSaleAlbums options={options} disabled={disabled} /> : null;
}

export default function RoomSaleAlbums({ options, disabled }: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <Button type="button" variant="outline" className="max-w-full gap-2" disabled={disabled} onClick={() => setOpen(true)}>
      <Images className="h-4 w-4" />Bộ ảnh đăng phòng trống
    </Button>
    {open && <AlbumDialog options={options} close={() => setOpen(false)} />}
  </>;
}

function AlbumDialog({ options, close }: { options: RoomChoice[]; close: () => void }) {
  const { selectedOrganizationId } = useOrganization();
  const [roomId, setRoomId] = useState(options.length === 1 ? options[0]!.value : '');
  const selected = options.find(o => o.value === roomId);
  const [busy, setBusy] = useState(false);
  const dirty = useRef(false);
  const canLeave = () => !busy && (!dirty.current || window.confirm('Bỏ các thay đổi chưa lưu của bộ ảnh?'));
  const org = selectedOrganizationId ?? '';
  const query = useQuery({
    queryKey: ['room-sale-albums',org,roomId], enabled: !!org && !!selected,
    queryFn: () => roomSaleAlbums(org,roomId), retry: false, gcTime: 0,
    refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  return <Dialog open onOpenChange={next => { if (!next && canLeave()) close(); }}>
    <DialogContent className={DIALOG_SCROLL_BODY + ' max-w-3xl gap-4 p-4 pb-0 sm:p-6 sm:pb-0'} hideClose={busy}>
      <DialogHeader className="pr-7 text-left">
        <DialogTitle>Bộ ảnh đăng phòng trống</DialogTitle>
        <DialogDescription>Trang phòng trống và Zalo dùng bộ mặc định của từng phòng. Các bộ khác vẫn được lưu riêng.</DialogDescription>
      </DialogHeader>
      {options.length === 1 ? <strong>{selected?.label}</strong> :
        <SearchableSelect aria-label="Chọn phòng quản lý ảnh" placeholder="Chọn toà và phòng" options={options}
          value={roomId} disabled={busy} onValueChange={value => {
            if (value !== roomId && canLeave()) { dirty.current = false; setRoomId(value); }
          }} />}
      {!org || (roomId && !selected) ? <p role="alert">Kiểm tra lại công ty và quyền quản lý ảnh.</p>
        : !roomId ? null : query.isError ? <div role="alert">Không tải được bộ ảnh phòng. <Button type="button" variant="outline" onClick={() => void query.refetch()}>Thử lại</Button></div>
        : query.data ? <AlbumEditor key={org + roomId} org={org} source={query.data} setBusy={setBusy}
          onDirty={value => { dirty.current = value; }} close={close} />
        : <p role="status">Đang tải bộ ảnh…</p>}
      {(!query.data || !selected || !org) && <div className="pb-4"><Button type="button" variant="outline" onClick={close}>Đóng</Button></div>}
    </DialogContent>
  </Dialog>;
}

function AlbumEditor({ org, source, setBusy, onDirty, close }: {
  org: string; source: AlbumSnapshot; setBusy: (busy: boolean) => void;
  onDirty: (dirty: boolean) => void; close: () => void;
}) {
  const cache = useQueryClient();
  const [baseline, setBaseline] = useState(source);
  const [albums, setAlbums] = useState(source.albums);
  const [index, setIndex] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const current = albums[index]!;
  const busy = uploading || saving;
  const dirty = JSON.stringify(albums) !== JSON.stringify(baseline.albums);
  const normalized = albums.map(({name, images}) => ({ name: name.trim(), images }));
  const issue = checkAlbums(normalized, baseline.albums);
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => {
    if (!dirty && !busy) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, busy]);
  function change(next: SaleAlbum[], pick: number) {
    setAlbums(next); setIndex(pick); setError('');
  }
  function edit(patch: Partial<SaleAlbum>) {
    change(albums.map((a,i) => i === index ? { ...a, ...patch } : a), index);
  }
  function add() {
    let n = albums.length + 1;
    while (albums.some(a => a.name === 'Bộ ảnh ' + n)) n++;
    change([...albums,{ name: 'Bộ ảnh ' + n, images: [] }], albums.length);
  }
  async function save(reload = false) {
    if (busy || (!reload && (issue || !dirty || conflict))) return;
    if (reload && !window.confirm('Đọc lại bộ ảnh từ máy chủ và bỏ các thay đổi chưa lưu?')) return;
    setSaving(true); setBusy(true); setError('');
    try {
      const next = await roomSaleAlbums(org, source.room_id, reload ? undefined :
        { revision: baseline.revision, albums: normalized });
      setBaseline(next); change(next.albums,0); setConflict(false); onDirty(false);
      cache.setQueryData(['room-sale-albums',org,source.room_id],next);
      if (!reload) {
        for (const key of ['rooms','sale-room-inventory','my-available-rooms','phong-trong']) {
          void cache.invalidateQueries({ queryKey: [key] });
        }
        toast.success('Đã lưu bộ ảnh. Mặc định đăng phòng trống là “' + next.albums[0]!.name + '”.');
        close();
      }
    } catch (err) {
      const code = err && typeof err === 'object' && 'code' in err ? err.code : '';
      if (code === 'PT409') setConflict(true);
      else setError(code === '42501' ? 'Bạn không có quyền quản lý ảnh phòng này.' :
        'Chưa xác nhận được bộ ảnh. Bản nháp vẫn được giữ, hãy kiểm tra kết nối và thử lại.');
    } finally { setBusy(false); setSaving(false); }
  }
  return <>
    <fieldset disabled={busy} className="min-w-0 space-y-4">
      <div className="flex flex-wrap gap-2">
        {albums.map((a,i) => <Button key={i} type="button" variant={i === index ? 'default' : 'outline'}
          className="max-w-full gap-1.5" aria-pressed={i === index} onClick={() => setIndex(i)}>
          {i === 0 && <Star aria-label="Mặc định" className="h-4 w-4 shrink-0 fill-current" />}
          <span className="truncate">{a.name || 'Chưa đặt tên'}</span>
          <span className="shrink-0 text-xs opacity-80">{roomPhotoCount(a.images)} ảnh{a.images.length > roomPhotoCount(a.images) && ` · ${a.images.length - roomPhotoCount(a.images)} video`}</span>
        </Button>)}
        <Button type="button" variant="outline" className="gap-1" onClick={add}><Plus className="h-4 w-4" />Thêm bộ ảnh</Button>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-auto space-y-1 text-sm font-medium">Tên bộ ảnh
          <Input value={current.name} maxLength={80} onChange={e => edit({name:e.target.value})} />
        </label>
        {index === 0 ? <span className="py-2 text-sm font-medium text-primary">Mặc định đăng phòng</span> : <>
          <Button type="button" variant="outline" disabled={!roomPhotoCount(current.images) || current.images.length > 12}
            onClick={() => change([current,...albums.filter((a,i) => i !== index && (i !== 0 || a.images.length > 0 || baseline.albums[0]!.images.length > 0))],0)}>Đặt làm mặc định</Button>
          <Button type="button" variant="ghost" className="text-destructive" aria-label="Bỏ bộ ảnh đang xem"
            onClick={() => { if (!current.images.length || window.confirm('Bỏ bộ ảnh “' + current.name + '” khỏi phòng khi lưu?'))
              change(albums.filter((_,i) => i !== index),0); }}><Trash2 className="h-4 w-4" /></Button>
        </>}
      </div>
      <p className="text-xs text-muted-foreground">Ảnh đầu tiên là ảnh bìa. Khi đăng qua Zalo, mỗi bộ có tối đa 12 tệp, tính cả video MP4.</p>
      {current.images.length > 12 && <p role="status" className="text-sm text-amber-700">Bộ này có {current.images.length} tệp. Hãy dùng bộ nhỏ hơn để đăng qua Zalo.</p>}
      <SaleImageManager key={index + '-' + albums.length} allowRoomVideo value={current.images}
        onChange={images => edit({images})} disabled={busy} onUploadingChange={value => { setUploading(value); setBusy(value); }} />
    </fieldset>
    {uploading && <p role="status">Đang tải tệp, vui lòng chờ…</p>}
    {issue && dirty && <p className="text-sm text-amber-700" role="status">{issue}</p>}
    {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    {conflict && <div role="alert">Ảnh trên máy chủ đã thay đổi. Bản nháp vẫn được giữ. <Button type="button" disabled={busy}
      variant="outline" onClick={() => void save(true)}>Đọc lại, bỏ nháp</Button></div>}
    <DialogFooter className={DIALOG_STICKY_FOOTER + ' mx-0 sm:-mx-6'}>
      <Button type="button" disabled={busy} variant="outline" onClick={() => { if (!dirty || window.confirm('Bỏ các thay đổi chưa lưu của bộ ảnh?')) close(); }}>Đóng</Button>
      <Button type="button" disabled={busy || !dirty || !!issue || conflict} onClick={() => void save()}>{saving ? 'Đang lưu…' : 'Lưu bộ ảnh'}</Button>
    </DialogFooter>
  </>;
}
