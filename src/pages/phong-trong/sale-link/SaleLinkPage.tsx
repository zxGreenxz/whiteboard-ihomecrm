/**
 * Trang link cho sale (`/r/:token`, `/phongtrong`): người có link xem phòng đang chào, tải ảnh, chép tin gửi khách, gửi giấy
 * cọc. Trang của quản lý trong ứng dụng là màn khác (PhongTrongPage).
 */
import { Fragment, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Check, LinkIcon } from 'lucide-react';
import { LoadingState } from '@/components/loading/LoadingState';
import { useSession } from '@/hooks/useAuth';
import { usePersistedState } from '@/hooks/usePersistedState';
import { lazyWithRetry } from '@/lib/lazyWithRetry';
import type { Room } from '../sampleData';
import { PublicRoomLinkError } from '../supabaseData';
import { usePhongTrong } from '../usePhongTrong';
import { TrackingProvider, useTrack, useTracking } from '../useTracking';
import { BuildingMap } from './BuildingMap';
import { hotlineOf, lastHotline, rememberHotline } from './hotline';
import { Sheet, SheetHead } from './Sheet';
import { inertIf, type Say } from './layer';
import { ListPicture } from './ListPicture';
import { findOffer, offersOf, photoName, roomEvent, roomKey, roomPhotos, type Offer } from './offers';
import { copyText, fetchPhotos, isComputer, readDevice, savingWay, saveToDownloads } from './photoFiles';
import { RoomVideo } from './RoomVideo';
import { RoomView } from './RoomView';
import { ANY_PRICE, areaName, customerText, offerLeftOut, PRICE_RANGES, type PriceRange } from './roomWords';
import { ContactBar, Groups, Header, LoadFailed, Waiting, type Filters } from './SaleList';
import { SavePhotos } from './SavePhotos';
import { ROOM_PARAM, useBackLock, type Layer } from './useBackLock';
import { useWide } from './useWide';
import './saleLink.css';

const SaleDepositPage = lazyWithRetry(() => import('../SaleDepositPage'));
const StaffTools = lazyWithRetry(() => import('./StaffTools'));

/** Biểu mẫu giấy cọc nằm ở `?giay-coc=1`: tải lại trang vẫn còn, và nút quay lại đóng được nó. */
function useDepositForm() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const openedHere = (useLocation().state as { depositForm?: boolean } | null)?.depositForm === true;
  const inUrl = params.get('giay-coc') === '1';
  // Bấm quay lại là đường dẫn đổi ngay, nhưng biểu mẫu còn phải hỏi trước khi bỏ phần đang nhập.
  const [kept, setKept] = useState(inUrl);
  const [roomId, setRoomId] = useState<string>();
  useEffect(() => { if (inUrl) setKept(true); }, [inUrl]);

  const open = (id?: string) => {
    setRoomId(id);
    // Khoá quay lại đổi đường dẫn mà không qua react-router nên đọc thẳng từ thanh địa chỉ.
    const next = new URLSearchParams(window.location.search);
    next.set('giay-coc', '1');
    setParams(next, { state: { depositForm: true } });
  };
  const close = () => {
    setKept(false);
    setRoomId(undefined);
    if (!inUrl) return;
    // Mở từ trang này thì lùi một nấc để về đúng phòng đang xem; mở thẳng bằng đường dẫn thì không có gì để lùi.
    if (openedHere) { navigate(-1); return; }
    const next = new URLSearchParams(params);
    next.delete('giay-coc');
    setParams(next, { replace: true });
  };
  return { shown: inUrl || kept, inUrl, roomId, open, close };
}

export default function SaleLinkPage(props: { token?: string }) {
  const params = useParams<{ token: string }>();
  const token = props.token ?? params.token;
  const signedIn = !!useSession().data?.user;
  const tracker = useTracking(token, signedIn);
  const form = useDepositForm();
  // Biểu mẫu có danh sách phòng riêng từ máy chủ, không cần tải danh sách này.
  const list = usePhongTrong(form.shown ? undefined : token);

  const failed = list.isError;
  useEffect(() => {
    if (token && failed) tracker.trackError({ kind: 'fetch_or_token', where: 'usePhongTrong', msg: 'Tải danh sách phòng trống thất bại' });
  }, [failed, token, tracker]);

  if (!token || list.error instanceof PublicRoomLinkError) {
    return (
      <div className="sl">
        <div className="sl-empty">
          <LinkIcon />
          <h2>Liên kết không hợp lệ hoặc đã hết hạn</h2>
          <p>Vui lòng liên hệ quản lý để lấy link mới.</p>
        </div>
      </div>
    );
  }
  if (form.shown) {
    return (
      <Suspense fallback={<LoadingState label="biểu mẫu giấy cọc" variant="list" rows={3} />}>
        <SaleDepositPage key={token} token={token} initialRoomId={form.roomId} backRequested={!form.inUrl}
          onKeep={() => form.open(form.roomId)} onClose={form.close} />
      </Suspense>
    );
  }
  return <TrackingProvider tracker={tracker}><SaleLink list={list} signedIn={signedIn} onDeposit={form.open} /></TrackingProvider>;
}

function useFilters(offers: Offer[]): Filters {
  const track = useTrack();
  const [savedArea, saveArea] = usePersistedState('flt:link-sale:khu', '');
  const [savedRange, saveRange] = usePersistedState('flt:link-sale:gia', ANY_PRICE.id);
  const byArea = new Map<string, number>();
  for (const { building } of offers) byArea.set(areaName(building.district), (byArea.get(areaName(building.district)) ?? 0) + 1);
  const areas = [...byArea].sort(([a, m], [b, n]) => n - m || a.localeCompare(b, 'vi')).map(([name]) => name).filter(Boolean);
  return {
    areas,
    // Khu vực nhớ từ trước mà nay hết phòng thì coi như xem tất cả.
    area: areas.includes(savedArea) ? savedArea : '',
    range: PRICE_RANGES.find(({ id }) => id === savedRange) ?? ANY_PRICE,
    setArea: (area) => {
      track.track('building_select', { metadata: { kind: 'district', district: area || 'all' } });
      saveArea(area);
    },
    setRange: (id) => {
      track.track('building_select', { metadata: { kind: 'price_band', band: id } });
      saveRange(id);
    },
    count: (area: string, range: PriceRange) =>
      offers.filter(({ room, building }) => (!area || areaName(building.district) === area) && range.test(room.price)).length,
  };
}

/** Câu báo ngắn ở dưới màn hình, tự tắt sau 3 giây. */
function useNote() {
  const [note, setNote] = useState<{ message: string; done: boolean }>();
  const timer = useRef<number>();
  const say = useCallback<Say>((message, done = false) => {
    window.clearTimeout(timer.current);
    setNote({ message, done });
    timer.current = window.setTimeout(() => setNote(undefined), 3000);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return [note, say] as const;
}

const STILL_OPEN = 'Ảnh vẫn mở. Bấm ✕ để đóng.';

const roomLink = (key: string): string => {
  const url = new URL(window.location.pathname, window.location.origin);
  url.searchParams.set(ROOM_PARAM, key);
  return url.href;
};

function SaleLink({ list, signedIn, onDeposit }: { list: ReturnType<typeof usePhongTrong>; signedIn: boolean; onDeposit: (roomId?: string) => void }) {
  const { data, isError, isFetching, readFresh, dataUpdatedAt } = list;
  const track = useTrack();
  const wide = useWide();
  const [note, say] = useNote();
  const offers = useMemo(() => offersOf(data ?? []), [data]);
  const filters = useFilters(offers);
  const retry = () => void list.retry();

  const zoomed = useRef(false);
  const lock = useBackLock(() => {
    if (zoomed.current) say(STILL_OPEN);
    return zoomed.current;
  });
  const { layers, open, closeFrom } = lock;

  // Hết phòng thì máy chủ không trả toà nào, số admin không đọc được từ đâu: giữ số đã nhớ.
  const hotline = data?.length ? hotlineOf(data) : lastHotline();
  useEffect(() => { if (data?.length) rememberHotline(hotlineOf(data)); }, [data]);

  // Nhân viên đang nhập dở mà danh sách tự làm mới bỏ phòng này đi thì hộp nhập vẫn giữ phòng lúc mở.
  const [staffRoom, setStaffRoom] = useState<Room>();
  // Phòng đang mở mà không còn trong danh sách mới: đóng lại, đừng để sale chào phòng đã có người thuê.
  const gone = data ? layers.findIndex((layer) => 'id' in layer && !(layer.kind === 'staff' && staffRoom) && !findOffer(offers, layer.id)) : -1;
  useEffect(() => {
    if (gone < 0) return;
    closeFrom(gone);
    say('Phòng này không còn trong danh sách.');
    // Đúng lúc trang đang lùi một nấc khác thì lệnh đóng bị bỏ qua: lùi xong (`layers` đổi) phải đóng lại.
  }, [gone, layers, closeFrom, say]);

  const [copied, setCopied] = useState('');
  useEffect(() => { if (!note) setCopied(''); }, [note]);
  const copyRoom = async ({ room, building }: Offer) => {
    track.track('share', { ...roomEvent(room), metadata: { kind: 'text' } });
    if (!(await copyText(customerText(room, building)))) { say('Máy không cho chép. Thử lại giúp.'); return; }
    setCopied(roomKey(room));
    say(`Đã chép tin phòng ${room.code}. ${offerLeftOut(room) ? 'Tin chưa có đủ ưu đãi, bạn tự ghi thêm.' : 'Mở Zalo rồi dán cho khách.'}`, true);
  };
  const copyLink = async (room: Room) => {
    if (await copyText(roomLink(roomKey(room)))) say('Đã chép đường dẫn. Dán vào trình duyệt để mở.', true);
    else say('Máy không cho chép. Thử lại giúp.');
  };

  const saving = useRef(false);
  const savePhotos = async ({ room }: Offer) => {
    const device = readDevice();
    track.track('download', { ...roomEvent(room), metadata: { kind: 'photos', way: savingWay(device) } });
    if (!isComputer(device)) { open({ kind: 'save', id: roomKey(room) }); return; }
    if (saving.current) return;
    saving.current = true;
    const photos = roomPhotos(room).map((src, index) => ({ src, name: photoName(room, index) }));
    const files = new Map<number, File | null>();
    say(`Đang lấy ảnh 0/${photos.length}`);
    await fetchPhotos(photos, (index, file) => { files.set(index, file); say(`Đang lấy ảnh ${files.size}/${photos.length}`); });
    const got = photos.flatMap((_, index) => files.get(index) ?? []);
    await saveToDownloads(got);
    saving.current = false;
    if (!got.length) say('Chưa lấy được ảnh. Kiểm tra mạng rồi thử lại.');
    else if (got.length < photos.length) say(`Tải được ${got.length}/${photos.length} ảnh phòng ${room.code}. Bấm Tải ảnh để thử lại.`);
    else say(`Đã tải ${got.length} ảnh phòng ${room.code} vào thư mục Tải về.`, true);
  };

  const openRoom = (key: string, inRoom = false) => open({ kind: 'room', id: key }, { replaceTop: inRoom });
  const openList = () => {
    track.track('view_mode', { metadata: { view: 'ds_tong' } });
    open({ kind: 'list' });
  };
  const holdBack = useCallback(() => open({ kind: 'zoom' }), [open]);
  /** Phòng của lớp thứ `index`: chính nó, hoặc phòng mở ngay bên dưới. */
  const offerAt = (index: number): Offer | undefined => {
    for (let below = index; below >= 0; below--) {
      const layer = layers[below];
      if (layer?.kind === 'room') return findOffer(offers, layer.id);
    }
    return undefined;
  };
  const covered = (index: number) => lock.leaving || layers.slice(index + 1).some(({ kind }) => kind !== 'zoom');
  const firstRoom = layers.findIndex(({ kind }) => kind === 'room');

  const draw = (layer: Layer, index: number) => {
    const close = () => closeFrom(index);
    if (layer.kind === 'price') {
      return (
        <Sheet name="Chọn khoảng giá" covered={covered(index)} onClose={close}>
          <SheetHead title="Khoảng giá" onClose={close} />
          <div className="sl-sheet-body sl-choices">
            {PRICE_RANGES.map((range) => (
              <button key={range.id} type="button" className={filters.range === range ? 'on' : ''} aria-pressed={filters.range === range}
                onClick={() => { filters.setRange(range.id); close(); }}>
                <i /><span>{range.name}</span><span>{filters.count(filters.area, range)} phòng</span>
              </button>
            ))}
          </div>
        </Sheet>
      );
    }
    if (layer.kind === 'list') {
      return <ListPicture wide={wide} covered={covered(index)} readFresh={readFresh} zoomed={zoomed} onZoomed={holdBack} onClose={close} say={say} />;
    }
    if (layer.kind === 'staff') {
      const room = staffRoom ?? findOffer(offers, layer.id)?.room;
      return signedIn && room && <Suspense fallback={null}><StaffTools room={room} action={layer.action} onClose={close} say={say} /></Suspense>;
    }
    if (layer.kind === 'save') {
      const offer = findOffer(offers, layer.id);
      return offer && <SavePhotos offer={offer} covered={covered(index)} copied={copied === layer.id} onCopy={() => void copyRoom(offer)}
        onCopyLink={() => void copyLink(offer.room)} onClose={close} say={say} />;
    }
    const offer = offerAt(index);
    if (!offer) return null;
    const { room, building } = offer;
    if (layer.kind === 'video') return <RoomVideo offer={offer} covered={covered(index)} onClose={close} say={say} />;
    if (layer.kind === 'map') {
      return <BuildingMap building={building} current={room.id} covered={covered(index)} onRoom={(key) => openRoom(key, true)} onClose={close} />;
    }
    if (layer.kind !== 'room') return null;
    const photoOpen = layers[index + 1]?.kind === 'photo';
    return (
      <RoomView offer={offer} wide={wide} hotline={hotline} zoomed={zoomed} copied={copied === roomKey(room)}
        covered={covered(index)} photoOpen={photoOpen} photoCovered={covered(index + 1)}
        // Mũi tên trên ảnh ghi «Về danh sách»: đóng hết, kể cả phòng mở trước đó từ sơ đồ.
        onClose={() => closeFrom(firstRoom)} onOpenPhoto={() => open({ kind: 'photo' })} onClosePhoto={() => closeFrom(index + 1)} onZoomed={holdBack}
        onVideo={() => open({ kind: 'video' })} onSave={() => void savePhotos(offer)} onCopy={() => void copyRoom(offer)}
        onRoom={(key) => openRoom(key, true)} onDeposit={() => onDeposit(room.id)}
        onMap={() => { track.track('floorplan_view', { building_id: building.id, building_name: building.name }); open({ kind: 'map' }); }}
        staff={signedIn && (
          <Suspense fallback={null}><StaffTools room={room} onAction={(action) => { setStaffRoom(room); open({ kind: 'staff', id: roomKey(room), action }, { replaceTop: true }); }} /></Suspense>
        )} />
    );
  };

  const time = new Date(dataUpdatedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  const showList = offers.length ? openList : undefined;
  const viewing = layers.some(({ kind }) => kind === 'photo' || kind === 'list');
  const views = layers.map(draw);
  return (
    <div className="sl">
      {/* Mở thẳng đường dẫn một phòng mà danh sách chưa về: chưa có gì che trang thì Thử lại, Gọi admin vẫn phải bấm được. */}
      <div className="sl-page" {...inertIf(views.some(Boolean) || lock.leaving)}>
        <Header wide={wide} filters={filters} total={data && filters.count(filters.area, filters.range)} onList={showList} onPrice={() => open({ kind: 'price' })} />
        <main className="sl-list">
          {data && isError && (
            <p className="sl-strip-note" role="status"><span>{navigator.onLine ? 'Chưa cập nhật được.' : 'Mất mạng.'} Danh sách lúc {time} có thể đã đổi.</span><button type="button" disabled={isFetching} onClick={retry}>Thử lại</button></p>
          )}
          {data ? <Groups offers={offers} filters={filters} time={time} copied={copied} onOpen={openRoom} onSave={(offer) => void savePhotos(offer)} onCopy={(offer) => void copyRoom(offer)} />
            : isError ? <LoadFailed hotline={hotline} busy={isFetching} onRetry={retry} /> : <Waiting onRetry={retry} />}
        </main>
        <ContactBar wide={wide} hotline={hotline} onDeposit={() => onDeposit()} onList={showList} />
      </div>
      {layers.map((layer, index) => <Fragment key={`${index}-${layer.kind}-${'id' in layer ? layer.id : ''}`}>{views[index]}</Fragment>)}
      {lock.leaving && (
        <Sheet name="Bạn muốn thoát trang này?" role="alertdialog" onClose={lock.stay}>
          <div className="sl-ask">
            <h2>Bạn muốn thoát trang này?</h2>
            <p>Lỡ tay thì bấm Ở lại. Muốn thoát thì bấm quay lại thêm một lần nữa.</p>
            <button type="button" className="sl-btn sl-main big" onClick={lock.stay}>Ở lại</button>
          </div>
        </Sheet>
      )}
      <div className="sl-note" role="status">{note && (viewing || note.message !== STILL_OPEN) && <p>{note.done && <Check />}<span>{note.message}</span></p>}</div>
    </div>
  );
}
