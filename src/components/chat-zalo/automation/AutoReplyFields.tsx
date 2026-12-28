import { useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { MAC_DINH_AUTO_REPLY } from '../automationConfig';
import type { CauHinhAutoReply } from '../automationConfig';
import Ic from '../ui/Ic';
import { StepRow, SwitchRow, Warning } from './uiChung';

interface Props { value: CauHinhAutoReply; onChange: (value: CauHinhAutoReply) => void }

/** Mục «Tự động trả lời». Để Hermes tư vấn thì từ khoá, lời chào và khoảng nghỉ không còn tác dụng nên ẩn đi, giá trị vẫn giữ. */
export default function AutoReplyFields({ value, onChange }: Props) {
  const introId = useId();
  const { saleAdvisor, ...rest } = value;
  const set = (change: Partial<CauHinhAutoReply>) => onChange({ ...value, ...change });
  return (
    <div className="hai">
      <div>
        <div className="khoi" style={{ overflow: 'hidden' }}>
          <SwitchRow
            label="Để Hermes tư vấn" hint="Hermes trả lời bằng phòng, ảnh và giá trên trang Sale Phòng" on={!!saleAdvisor}
            // Cài đặt chỉ ghi khoá này khi bật và để ở đầu; giữ đúng vậy thì bật rồi tắt không bị coi là có thay đổi.
            onToggle={() => onChange(saleAdvisor ? rest : { saleAdvisor: true, ...rest })}
          />
        </div>
        {saleAdvisor ? (
          <p className="phu" style={{ marginTop: 8 }}>Trả lời người nhắn riêng cho bot và nhóm đã đánh dấu Sale, lấy phòng từ link ở mục Nội dung tin.</p>
        ) : (
          <>
            <div className="nhom-ten" style={{ marginTop: 22 }}>Thấy từ này thì trả lời<small>Chỉ trả lời môi giới và nhóm đã đánh dấu Sale.</small></div>
            <WordList words={value.keywords} onChange={keywords => set({ keywords })} label="Từ mới để trả lời" placeholder="Thêm từ, ví dụ: ở ghép" />
            {!value.keywords.length && <Warning style={{ marginTop: 10 }}>Chưa có từ nào nên không trả lời ai.</Warning>}
          </>
        )}
        <div className="nhom-ten" style={{ marginTop: 22 }}>Thấy từ này thì im lặng<small>Chuyện tiền bạc, hợp đồng để bạn tự trả lời.</small></div>
        <WordList words={value.blockedKeywords} onChange={blockedKeywords => set({ blockedKeywords })} label="Từ mới để im lặng" placeholder="Thêm từ" />
        {!value.blockedKeywords.length && (
          <Warning style={{ marginTop: 10 }}>Để trống thì khi lưu sẽ lấy lại các từ có sẵn: {MAC_DINH_AUTO_REPLY.blockedKeywords.join(', ')}.</Warning>
        )}
      </div>
      <div>
        {!saleAdvisor && (
          <div style={{ marginBottom: 14 }}>
            <label className="nhom-ten" htmlFor={introId} style={{ display: 'block' }}>Lời chào</label>
            <textarea
              id={introId} className="truong cuon" rows={3} style={{ marginTop: 8 }} placeholder={MAC_DINH_AUTO_REPLY.replyIntro}
              value={value.replyIntro} onChange={event => set({ replyIntro: event.target.value })}
            />
          </div>
        )}
        <div className="khoi" style={{ overflow: 'hidden' }}>
          {!saleAdvisor && (
            <>
              <SwitchRow
                label="Kèm danh sách phòng trống" hint="Tắt thì chỉ gửi lời chào"
                on={value.includeRoomList} onToggle={() => set({ includeRoomList: !value.includeRoomList })}
              />
              <StepRow label="Nghỉ giữa hai lần trả lời một người" value={value.cooldownMinutes} unit="phút" min={1} max={1440} step={5} onChange={cooldownMinutes => set({ cooldownMinutes })} />
            </>
          )}
          <StepRow label="Mỗi ngày nhiều nhất" value={value.dailyCap} unit={saleAdvisor ? 'câu' : 'tin'} min={1} max={1000} step={10} onChange={dailyCap => set({ dailyCap })} />
        </div>
      </div>
    </div>
  );
}

interface WordListProps { words: string[]; onChange: (words: string[]) => void; label: string; placeholder: string }

/** Danh sách từ, luôn chữ thường và không trùng: chương trình trả lời cũng so như vậy. */
function WordList({ words, onChange, label, placeholder }: WordListProps) {
  const field = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState('');
  const add = () => {
    const word = draft.trim().toLowerCase();
    if (word && !words.includes(word)) onChange([...words, word]);
    setDraft('');
    // Vừa thêm xong thì gõ tiếp được từ sau; ô đang trống mà bấm Thêm thì chỉ đúng chỗ cần gõ.
    field.current?.focus();
  };
  return (
    <>
      {words.length > 0 && (
        <div className="tu" style={{ marginTop: 10 }}>
          {words.map(item => (
            <span key={item}>
              {item}
              <button type="button" className="nb" aria-label={`Bỏ từ ${item}`} onClick={() => onChange(words.filter(other => other !== item))}><Ic icon={X} size="xs" /></button>
            </span>
          ))}
        </div>
      )}
      <div className="them-tu">
        <input
          ref={field} className="truong" type="text" aria-label={label} placeholder={placeholder} autoComplete="off" enterKeyHint="done" value={draft}
          onChange={event => setDraft(event.target.value)}
          // Enter lúc đang chọn chữ của bộ gõ là để chốt chữ, chưa phải để thêm từ.
          onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); add(); } }}
        />
        <button type="button" className="nut v2" onClick={add}>Thêm</button>
      </div>
    </>
  );
}
