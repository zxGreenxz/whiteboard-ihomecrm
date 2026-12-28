import { useId, useRef, useState } from 'react';
import { Bath, BedDouble, ChevronDown, ChevronUp, CookingPot } from 'lucide-react';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { chuanHoaBroadcast, KHOI_MAC_DINH, MAC_DINH_BROADCAST } from '../automationConfig';
import type { KhoiTin, MauTin } from '../automationConfig';
import Ic from '../ui/Ic';
import { Tick } from '../ui/bits';
import { fillTemplate, introFields, introPreview, ROOM_FIELDS, type FillIn } from './preview';
import { Warning } from './uiChung';

interface Props { value: MauTin; onChange: (value: MauTin) => void }

const PARTS: Record<KhoiTin, { name: string; hint: string }> = {
  link: { name: 'Lời mở đầu và link', hint: 'Một tin chữ, có link trang phòng trống' },
  table_image: { name: 'Ảnh bảng phòng trống', hint: 'Một tấm ảnh, sale xem ngay trong chat' },
  room_details: { name: 'Từng phòng kèm ảnh', hint: 'Chỉ gửi vào ngày Đầy đủ' },
};

/** Phần đang gửi theo đúng thứ tự gửi, rồi tới phần đang bỏ chọn. */
const withUnused = (blocks: readonly KhoiTin[]) => [...blocks, ...KHOI_MAC_DINH.filter(part => !blocks.includes(part))];

/** Mục «Nội dung tin»: mỗi lượt gửi những phần nào, theo thứ tự nào, lời lẽ ra sao. */
export default function TemplateBuilder({ value, onChange }: Props) {
  const { blocks } = value;
  const linkId = useId();
  // Cài đặt chỉ lưu phần đang gửi. Chỗ đứng của phần đang bỏ chọn nhớ ở đây, để bỏ rồi chọn lại không bị đẩy xuống cuối.
  const [order, setOrder] = useState(() => withUnused(blocks));
  const rows = order.filter(part => blocks.includes(part)).join() === blocks.join() ? order : withUnused(blocks);
  const arrange = (next: KhoiTin[], used: readonly KhoiTin[]) => {
    setOrder(next);
    onChange({ ...value, blocks: next.filter(part => used.includes(part)) });
  };
  const move = (from: number, to: number) => {
    const next = [...rows];
    next.splice(to, 0, ...next.splice(from, 1));
    arrange(next, blocks);
  };
  // Xem thử theo đúng bản sẽ lưu: ô để trống thì chương trình gửi dùng lại lời có sẵn.
  const saved = chuanHoaBroadcast({ template: value }).template;
  const introParts = introFields(saved.shareUrl, new Date());
  const intro = introPreview(saved.introText, saved.blocks, introParts);

  return (
    <div className="hai">
      <div>
        <div className="nhom-ten">Mỗi lượt gửi gì<small>Gửi lần lượt từ trên xuống, bỏ chọn là không gửi.</small></div>
        <div className="khoi" style={{ overflow: 'hidden' }}>
          {rows.map((part, index) => {
            const on = blocks.includes(part), { name, hint } = PARTS[part];
            return (
              <div key={part} className="dong" style={{ gap: 8, paddingRight: 4 }}>
                <button
                  type="button" className="gi" role="checkbox" aria-checked={on} style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: 48 }}
                  onClick={() => arrange(rows, on ? blocks.filter(other => other !== part) : [...blocks, part])}
                >
                  <Tick on={on} /><span>{name}<small>{hint}</small></span>
                </button>
                <span style={{ flex: 'none', display: 'flex' }}>
                  <button type="button" className="nb" aria-label={`Gửi sớm hơn: ${name}`} disabled={!index} onClick={() => move(index, index - 1)}><Ic icon={ChevronUp} size="sm" /></button>
                  <button type="button" className="nb" aria-label={`Gửi muộn hơn: ${name}`} disabled={index === rows.length - 1} onClick={() => move(index, index + 1)}><Ic icon={ChevronDown} size="sm" /></button>
                </span>
              </div>
            );
          })}
        </div>
        {!blocks.length && <Warning style={{ marginTop: 10 }}>Chưa chọn phần nào nên lượt gửi không có gì để gửi.</Warning>}
        <p className="phu" style={{ marginTop: 8 }}>Riêng nhóm chỉ nhận phòng của một toà luôn nhận từng phòng kèm ảnh, gửi đủ rồi mới gửi câu liên hệ có @all, dù ở đây chọn gì.</p>
        <label className="nhom-ten" htmlFor={linkId} style={{ display: 'block', marginTop: 22 }}>Link trang phòng trống<small>Để trống thì chỗ Link trong tin cũng trống.</small></label>
        <input
          id={linkId} className="truong" type="text" inputMode="url" autoCapitalize="none" autoComplete="off" spellCheck={false} placeholder="https://" style={{ marginTop: 8 }}
          value={value.shareUrl} onChange={event => onChange({ ...value, shareUrl: event.target.value })}
        />
      </div>
      <div>
        <Wording
          label="Lời mở đầu" rows={4} value={value.introText} placeholder={MAC_DINH_BROADCAST.template.introText} fields={introParts}
          onChange={introText => onChange({ ...value, introText })}
        />
        <Preview text={intro.text} />
        {intro.callsAll && <p className="phu" style={{ marginTop: 8 }}>Dòng @all chỉ gửi khi phần này gửi sau cùng, có Ảnh bảng phòng trống và lượt đó không sót phòng hay ảnh nào.</p>}
      </div>
      <div>
        <Wording
          label="Tin của từng phòng" rows={5} value={value.roomTemplate} placeholder={MAC_DINH_BROADCAST.template.roomTemplate} fields={ROOM_FIELDS}
          onChange={roomTemplate => onChange({ ...value, roomTemplate })}
        />
      </div>
      <div><Preview text={fillTemplate(saved.roomTemplate, ROOM_FIELDS)} photos /></div>
    </div>
  );
}

interface WordingProps { label: string; rows: number; value: string; placeholder: string; fields: readonly FillIn[]; onChange: (value: string) => void }

/** Ô soạn lời kèm hàng nút chèn chỗ tự điền. */
function Wording({ label, rows, value, placeholder, fields, onChange }: WordingProps) {
  const id = useId(), phone = usePhoneViewport();
  const box = useRef<HTMLTextAreaElement>(null);
  const touched = useRef(false);

  const insert = (key: string) => {
    const area = box.current;
    if (!area) return;
    // Chèn ngay chỗ con trỏ, đè lên đoạn đang bôi đen. Chưa đụng tới ô thì không có con trỏ thật, nên nối vào cuối.
    const [from, to] = touched.current ? [area.selectionStart, area.selectionEnd] : [value.length, value.length];
    const before = value.slice(0, from), gap = touched.current || !before || /\s$/.test(before) ? '' : ' ';
    const head = `${before}${gap}{${key}}`;
    onChange(head + value.slice(to));
    touched.current = true;
    // Chờ chữ mới vào ô rồi đặt con trỏ ngay sau chỗ vừa chèn, để bấm nút tiếp theo là nối đúng chỗ.
    requestAnimationFrame(() => {
      // Điện thoại đang không gõ thì đừng bật bàn phím lên che mất phần xem thử.
      if (!phone) area.focus();
      area.setSelectionRange(head.length, head.length);
    });
  };

  return (
    <>
      <label className="nhom-ten" htmlFor={id} style={{ display: 'block' }}>{label}</label>
      <textarea
        ref={box} id={id} className="truong cuon" rows={rows} style={{ marginTop: 8 }} value={value} placeholder={placeholder}
        onFocus={() => { touched.current = true; }} onChange={event => onChange(event.target.value)}
      />
      <div className="bien" role="group" aria-label="Chèn chỗ tự điền">
        {fields.map(({ key, label: name }) => (
          // Giữ con trỏ ở lại trong ô chữ khi bấm nút.
          <button key={key} type="button" onMouseDown={event => event.preventDefault()} onClick={() => insert(key)}><span>+ {name}</span></button>
        ))}
      </div>
    </>
  );
}

const PHOTOS = [BedDouble, CookingPot, Bath];

/** Tin sale sẽ nhận, dựng từ lời đang soạn. */
function Preview({ text, photos }: { text: string; photos?: boolean }) {
  return (
    <div className="xem-thu">
      <small>Sale sẽ thấy (ví dụ)</small>
      <div className="bong">{text}</div>
      {photos && <div className="hinh3" aria-hidden="true">{PHOTOS.map((Photo, index) => <Photo key={index} strokeWidth={1.5} />)}</div>}
    </div>
  );
}
