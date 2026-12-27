import { useEffect, useState } from 'react';
import { Check, Download, ImageOff, RotateCw } from 'lucide-react';
import { useTrack } from '../useTracking';
import { Sheet, SheetHead } from './Sheet';
import type { Say } from './layer';
import { photoName, roomPhotos, roomVideos, type Offer } from './offers';
import { CopyButton } from './parts';
import { fetchPhotos, inLots, isInApp, PER_SHARE, readDevice, saveToDownloads, savingWay, shareFiles } from './photoFiles';
import { VideoRow } from './RoomVideo';
import { customerText, roomTitle } from './roomWords';

interface Props {
  offer: Offer;
  covered: boolean;
  copied: boolean;
  onCopy: () => void;
  onCopyLink: () => void;
  onClose: () => void;
  say: Say;
}

/** Ô ảnh vẽ từ chính tệp vừa lấy để lưu. Mở thêm đường dẫn gốc chỉ để xem thì mỗi ảnh tải hai lần. */
function Preview({ file }: { file: File }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  return url ? <img src={url} alt="" /> : null;
}

/**
 * Lấy ảnh phòng về điện thoại: lấy đủ ảnh trước, rồi mới mời bấm lưu. iPhone chỉ mở bảng lưu ngay trong cú bấm, nên vừa
 * bấm vừa đợi ảnh thì bị từ chối.
 */
export function SavePhotos({ offer, covered, copied, onCopy, onCopyLink, onClose, say }: Props) {
  const { room, building } = offer;
  const track = useTrack();
  // Danh sách phòng tự làm mới mỗi phút; bảng này giữ bộ ảnh lúc mở.
  const [photos] = useState(() => roomPhotos(room));
  const [device] = useState(readDevice);
  const [way, setWay] = useState(() => savingWay(device));
  /** Ảnh chưa về thì chưa có ô, ảnh lấy hỏng thì null. */
  const [files, setFiles] = useState<ReadonlyMap<number, File | null>>(new Map());
  const [skipped, setSkipped] = useState<ReadonlySet<number>>(new Set());
  const [attempt, setAttempt] = useState(0);
  const [round, setRound] = useState(0);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (way === 'hold') return;
    const stop = new AbortController();
    // Lượt lấy lại chỉ lấy ảnh hỏng.
    const got = new Map([...files].filter(([, file]) => file));
    const wanted = photos.map((src, index) => ({ src, index, name: photoName(room, index) })).filter(({ index }) => !got.has(index));
    setFiles(got);
    void fetchPhotos(wanted, (order, file) => {
      const photo = wanted[order];
      if (photo) setFiles((before) => new Map(before).set(photo.index, file));
    }, stop.signal);
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, way]);

  const missing = [...files.values()].filter((file) => !file).length;
  const getting = files.size < photos.length;
  const picked = photos.flatMap((_, index) => (skipped.has(index) || files.get(index) === null ? [] : [index]));
  const ready = picked.flatMap((index) => files.get(index) ?? []);
  const lots = inLots(ready, way === 'share' ? PER_SHARE : Math.max(1, ready.length));
  const none = !getting && missing === photos.length;

  const choose = (next: ReadonlySet<number>) => { setSkipped(next); setRound(0); };
  const toggle = (index: number) => {
    const next = new Set(skipped);
    if (!next.delete(index)) next.add(index);
    choose(next);
  };
  // Lấy thêm được ảnh thì các lượt lưu chia lại từ đầu; giữ lượt đang dở thì ảnh vừa lấy bị bỏ sót.
  const retry = () => { if (!getting && !saving) { setAttempt(attempt + 1); setRound(0); } };
  const save = async () => {
    const lot = lots[round];
    if (!lot || saving) return;
    setSaving(true);
    const result = way === 'share' ? await shareFiles(lot) : await saveToDownloads(lot).then(() => 'done' as const);
    setSaving(false);
    if (result === 'done') {
      if (round + 1 < lots.length) setRound(round + 1);
      else setDone(true);
    } else if (result === 'refused') {
      track.trackError({ kind: 'ui', where: 'download', msg: 'share refused', room_id: room.id });
      setWay('hold');
    }
  };

  const title = done ? roomTitle(room) : `Ảnh phòng ${room.code} · ${room.buildingName}`;
  if (done) {
    return (
      <Sheet name={title} covered={covered} onClose={onClose}>
        <SheetHead title={title} onClose={onClose} />
        <div className="sl-sheet-body">
          <p className="sl-finished" role="status"><Check /><span>Xong {ready.length} ảnh</span></p>
          <p className="sl-strong">Gửi kèm tin này cho khách</p>
          <div className="sl-message">{customerText(room, building)}</div>
        </div>
        <div className="sl-sheet-foot"><CopyButton className="sl-main big" copied={copied} onClick={onCopy} /></div>
      </Sheet>
    );
  }
  if (way === 'hold') {
    return (
      <Sheet name={title} covered={covered} onClose={onClose}>
        <SheetHead title={title} onClose={onClose} />
        <div className="sl-sheet-body">
          <p className="sl-hold-title">Nhấn giữ từng ảnh, rồi chọn Lưu ảnh</p>
          <div className="sl-hold">{photos.map((src, index) => <img key={src} src={src} alt={`Ảnh ${index + 1}`} />)}</div>
        </div>
        <div className="sl-sheet-foot">
          {isInApp(device.ua) && <p className="sl-hint center"><b>Muốn lưu cả {photos.length} ảnh một lần?</b><br />Bấm dấu ⋯ ở góc trên, chọn mở bằng trình duyệt.</p>}
          <button type="button" className="sl-btn sl-outline big" onClick={onCopyLink}>Chép đường dẫn phòng này</button>
        </div>
      </Sheet>
    );
  }

  const left = lots.length - round;
  const label = !picked.length ? 'Chọn ít nhất 1 ảnh'
    : lots.length < 2 ? `Lưu ${ready.length} ảnh vào máy`
      : round === 0 ? `Lưu ${PER_SHARE} ảnh đầu` : `Lưu ${lots[round]?.length ?? 0} ảnh ${left > 1 ? 'tiếp theo' : 'còn lại'}`;
  const hint = none ? 'Chưa lấy được ảnh. Kiểm tra mạng rồi bấm Thử lại.'
    : getting ? 'Đủ ảnh là bấm lưu được ngay.'
      : lots.length > 1 && round === 0 ? `Điện thoại chỉ nhận ${PER_SHARE} ảnh mỗi lần, nên phòng này lưu ${lots.length} lần.`
        : round > 0 ? `Đã lưu ${round * PER_SHARE} ảnh. Bấm thêm ${left > 1 ? `${left} lần` : 'một lần'} là đủ.`
          : way === 'share' ? 'Máy hiện bảng chọn: bấm Lưu hình ảnh, hoặc chọn Zalo để gửi khách luôn.'
            : 'Ảnh vào thư mục Tải về, mở Thư viện ảnh là thấy.';
  return (
    <Sheet name={title} covered={covered} onClose={onClose}>
      <SheetHead title={title} onClose={onClose} />
      <div className="sl-sheet-body">
        <div className="sl-row middle">
          <span className="sl-strong">Đang chọn {picked.length} ảnh</span>
          <button type="button" className="sl-link" onClick={() => choose(skipped.size ? new Set() : new Set(photos.keys()))}>
            {skipped.size ? 'Chọn hết' : 'Bỏ chọn hết'}
          </button>
        </div>
        <div className="sl-picks">
          {photos.map((src, index) => {
            const file = files.get(index);
            // Ảnh lấy hỏng thì không tính vào số đang chọn, nên không có dấu chọn; bấm vào là lấy lại.
            if (file === null) {
              return <button key={src} type="button" className="sl-pick" aria-label={`Ảnh ${index + 1} chưa lấy được, lấy lại`} onClick={retry}><ImageOff /></button>;
            }
            const chosen = !skipped.has(index);
            return (
              <button key={src} type="button" aria-pressed={chosen} aria-label={`Ảnh ${index + 1}`} onClick={() => toggle(index)}
                className={`sl-pick ${chosen ? 'chosen' : 'skipped'}`}>
                {file && <Preview file={file} />}<span className="sl-tick"><Check /></span>
              </button>
            );
          })}
        </div>
        {roomVideos(room).map((src, index) => <VideoRow key={src} room={room} src={src} index={index} say={say} />)}
      </div>
      <div className="sl-sheet-foot">
        {getting ? (
          <div className="sl-btn sl-progress big" role="status">
            <i style={{ width: `${Math.round((files.size / photos.length) * 100)}%` }} /><span>Đang lấy ảnh {files.size}/{photos.length}</span>
          </div>
        ) : none ? (
          <button type="button" className="sl-btn sl-main big" onClick={retry}><RotateCw />Thử lại</button>
        ) : (
          <button type="button" className="sl-btn sl-main big" disabled={!picked.length || saving} onClick={() => void save()}><Download />{label}</button>
        )}
        <p className="sl-hint center">{hint}</p>
        {!getting && !none && missing > 0 && (
          <button type="button" className="sl-link center" onClick={retry}>Còn {missing} ảnh chưa lấy được. Lấy lại</button>
        )}
        <button type="button" className="sl-link center" onClick={() => setWay('hold')}>Không lưu được? Lưu từng ảnh</button>
      </div>
    </Sheet>
  );
}
