/** Độ cao từng vạch của hình tin thoại. Chỉ là hình trang trí, không đọc từ âm thanh thật. */
const BARS = [6, 12, 20, 10, 16, 24, 12, 6, 18, 12, 22, 10, 16, 8, 14, 6];

/** Hình sóng của tin thoại; `progress` từ 0 đến 1 là phần đã nghe, bỏ trống thì tô đậm hết. */
export default function Wave({ progress = 1 }: { progress?: number }) {
  return (
    <svg className="song" viewBox="0 0 112 28" aria-hidden="true" focusable="false">
      {BARS.map((height, index) => (
        <rect key={index} x={index * 7 + 0.5} y={14 - height / 2} width="3" height={height} rx="1.5" fill="var(--xanh2)" opacity={(index + 0.5) / BARS.length <= progress ? 1 : 0.35} />
      ))}
    </svg>
  );
}
