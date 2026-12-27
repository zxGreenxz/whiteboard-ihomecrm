import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { Download } from 'lucide-react';
import { useSlowFlag } from '@/components/loading/LoadingState';
import type { Building } from '../sampleData';
import { useTrack } from '../useTracking';
import { ImageViewer } from './ImageViewer';
import type { Say } from './layer';
import { isComputer, readDevice, saveToDownloads, savingWay, shareFiles } from './photoFiles';

interface Props {
  wide: boolean;
  covered: boolean;
  /** Đọc thẳng máy chủ: ảnh này sale gửi khách nên không vẽ từ danh sách đang nhớ. */
  readFresh: () => Promise<Building[]>;
  zoomed: MutableRefObject<boolean>;
  onZoomed: () => void;
  onClose: () => void;
  say: Say;
}

/** DS TỔNG: ảnh đăng sale của mọi phòng đang chào. Ảnh đứng yên trong lúc xem, mở lại mới vẽ bản mới. */
export function ListPicture({ wide, covered, readFresh, zoomed, onZoomed, onClose, say }: Props) {
  const track = useTrack();
  const [picture, setPicture] = useState<{ url: string; file: File; rooms: number }>();
  const [problem, setProblem] = useState<'failed' | 'empty'>();
  const [attempt, setAttempt] = useState(0);
  const read = useRef(readFresh);
  read.current = readFresh;
  const slow = useSlowFlag(!picture && !problem);

  useEffect(() => {
    let live = true;
    let url = '';
    setProblem(undefined);
    void (async () => {
      try {
        const [{ createRoomListPicture, PHONE_MAX_PIXELS }, buildings] = await Promise.all([import('../exportRoomListImage'), read.current()]);
        const made = await createRoomListPicture(buildings, { maxPixels: isComputer(readDevice()) ? undefined : PHONE_MAX_PIXELS });
        if (!live) return;
        if (!made) { setProblem('empty'); return; }
        url = URL.createObjectURL(made.file);
        setPicture({ url, ...made });
      } catch {
        if (live) setProblem('failed');
      }
    })();
    return () => { live = false; URL.revokeObjectURL(url); };
  }, [attempt]);

  const save = async () => {
    if (!picture) return;
    const way = savingWay(readDevice());
    track.track('share', { metadata: { kind: 'export_image', rooms: picture.rooms, way } });
    if (way === 'files') {
      await saveToDownloads([picture.file]);
      say('Đã tải ảnh DS TỔNG vào thư mục Tải về.', true);
    } else if (way === 'hold' || (await shareFiles([picture.file])) === 'refused') say('Nhấn giữ vào ảnh, rồi chọn Lưu ảnh.');
  };

  const message = problem === 'empty' ? 'Hiện chưa có phòng trống.'
    : problem ? 'Chưa mở được DS TỔNG mới nhất. Kiểm tra mạng rồi bấm Thử lại.'
      : slow ? 'Mạng đang chậm, vẫn đang mở DS TỔNG.' : '';
  return (
    <ImageViewer kind="list" name="Danh sách tổng các phòng trống" covered={covered} zoomed={zoomed} onZoomed={onZoomed} onClose={onClose}
      heading={(big) => (big ? 'Kéo qua lại để xem' : 'Phóng ra để xem rõ')}
      note={wide ? 'Lăn chuột để phóng, giữ chuột để kéo' : 'Hai ngón để phóng, một ngón để kéo'}
      src={picture?.url} alt={picture ? `Bảng ${picture.rooms} phòng trống: toà nhà, phòng, giá, chính sách sale, loại phòng, nội thất, tình trạng` : ''}
      tools={picture && <button type="button" className="sl-view-round" aria-label="Lưu ảnh DS TỔNG" onClick={() => void save()}><Download /></button>}>
      {message && (
        <div className="sl-view-say" role="status">
          <p>{message}</p>
          {problem !== 'empty' && <button type="button" className="sl-btn sl-view-zoom" onClick={() => setAttempt(attempt + 1)}>Thử lại</button>}
        </div>
      )}
    </ImageViewer>
  );
}
