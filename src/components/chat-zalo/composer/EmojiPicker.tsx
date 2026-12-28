import { useState } from 'react';

// Bộ emoji tự liệt kê, không thêm thư viện: chừng này đã đủ cho việc nhắn khách.
const GROUPS: { name: string; list: string }[] = [
  { name: 'Hay dùng', list: '😀😄😆🤣😂🙂😉😍🥰😘😜🤗🤔😐😴😭😅😬🙏👍👎👌✌️🤝👏💪❤️💔💯🔥🎉✅❌⭐' },
  { name: 'Cảm xúc', list: '😊☺️😌😎🤩🥳😇🤠😏😒😞😔😟😕🙁😣😖😫😩🥺😢😤😠😡🤬🤯😳🥵🥶😱😨😰😥🤢🤮🤧😷🤒🤕' },
  { name: 'Cử chỉ', list: '👋🤚🖐️✋🖖👌🤌🤏✌️🤞🤟🤘🤙👈👉👆👇☝️👍👎✊👊🤛🤜👏🙌👐🤲🙏✍️💅🤳💪' },
  { name: 'Đồ vật', list: '📱💻⌨️🖥️🖨️💰💳🧾📦📮📌📍✂️🔑🔒🛠️🧰🏠🏢🏬🛏️🛋️🚪🪟🧹🧺🚿🛁🔌💡📷🎁🛒' },
  { name: 'Khác', list: '🚗🏍️🛵🚲✈️🕐📅☀️🌧️⛈️🌈🎂🍚🍜🍲☕🧋🍺⚽🏀🎮🎵📢⚠️❓❗➡️⬅️✔️' },
];
const RECENT_KEY = 'zalo-recent-emoji';
const RECENT_KEPT = 16;

function readRecent(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter((emoji): emoji is string => typeof emoji === 'string').slice(0, RECENT_KEPT) : [];
  } catch {
    // Máy chặn lưu tạm hoặc dữ liệu hỏng: chỉ mất hàng «Gần đây», không ảnh hưởng việc nhắn tin.
    return [];
  }
}
function remember(emoji: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([emoji, ...readRecent().filter(one => one !== emoji)].slice(0, RECENT_KEPT)));
  } catch {
    // Máy chặn lưu tạm: lần sau không có hàng «Gần đây», không ảnh hưởng việc nhắn tin.
  }
}

// Thư viện kiểu của repo dừng ở ES2020 nên chưa có Segmenter.
type SegmenterClass = new (locale: string, options: { granularity: 'grapheme' }) => { segment: (text: string) => Iterable<{ segment: string }> };
const { Segmenter } = Intl as unknown as { Segmenter?: SegmenterClass };

/** Tách chuỗi thành từng emoji, giữ nguyên emoji ghép. Trình duyệt quá cũ không có Segmenter thì tách theo ký tự. */
function split(list: string): string[] {
  const parts = Segmenter ? Array.from(new Segmenter('vi', { granularity: 'grapheme' }).segment(list), part => part.segment) : Array.from(list);
  return parts.filter(part => part.trim() && part !== '\uFE0F');
}

export default function EmojiPicker({ onPick }: { onPick: (emoji: string) => void }) {
  // Đọc một lần khi mở, để hàng «Gần đây» không nhảy chỗ ngay lúc đang chọn nhiều cái.
  const [groups] = useState(() => {
    const recent = readRecent();
    return [...recent.length ? [{ name: 'Gần đây', emojis: recent }] : [], ...GROUPS.map(({ name, list }) => ({ name, emojis: split(list) }))];
  });
  return (
    <div className="bang cuon" role="group" aria-label="Emoji">
      {groups.map(({ name, emojis }) => (
        <div key={name}>
          <p className="ten-bo">{name}</p>
          <div className="emojis">
            {emojis.map(emoji => (
              <button key={emoji} type="button" onMouseDown={event => event.preventDefault()} onClick={() => { remember(emoji); onPick(emoji); }}>{emoji}</button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
