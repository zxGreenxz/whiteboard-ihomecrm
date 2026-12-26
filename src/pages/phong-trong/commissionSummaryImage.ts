import type { CommissionSummary } from './saleDepositRequest';

const WIDTH = 1080;
const MARGIN = 54;
const CONTENT = WIDTH - MARGIN * 2;
const VALUE_X = 396;
const GREEN = "#14553f";
const FAMILY = 'Inter, Roboto, system-ui, "Segoe UI", sans-serif';

// Ưu tiên ngắt theo từ. Mã phòng, số tài khoản hoặc ghi chú liền chữ vẫn phải hiện đủ.
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of (text.trim() || "—").normalize("NFC").split(/[\r\n]+/)) {
    let line = "";
    for (const word of paragraph.trim().split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (ctx.measureText(next).width <= width) {
        line = next;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      for (const char of word) {
        if (line && ctx.measureText(line + char).width > width) {
          lines.push(line);
          line = "";
        }
        line += char;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

export async function commissionSummaryImage(data: CommissionSummary): Promise<File> {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Trình duyệt chưa hỗ trợ tạo ảnh hồ sơ.");

  // Đo trước để lấy đúng chiều cao từng hàng, kể cả khi cả hai cột cùng xuống dòng.
  const paint: Array<() => void> = [];
  const block = (text: string, x: number, top: number, width: number, size: number, weight: number, color: string) => {
    const font = `${weight} ${size}px ${FAMILY}`;
    ctx.font = font;
    const lines = wrap(ctx, text, width);
    const height = Math.ceil(size * 1.45);
    paint.push(() => {
      ctx.font = font;
      ctx.fillStyle = color;
      lines.forEach((line, i) => ctx.fillText(line, x, top + i * height + size));
    });
    return lines.length * height;
  };

  let y = 40;
  y += block("iHome  ·  Hồ sơ đặt cọc", MARGIN, y, CONTENT, 30, 600, "#c1efda") + 14;
  y += block(`Phòng ${data.room} · ${data.building}`, MARGIN, y, CONTENT, 46, 700, "#ffffff") + 40;
  const headerHeight = y;
  for (const section of data.sections) {
    y += 36;
    y += block(section.title, MARGIN, y, CONTENT, 34, 700, GREEN) + 10;
    for (const [label, value] of section.rows) {
      const separator = y;
      paint.push(() => {
        ctx.fillStyle = "#dce7e1";
        ctx.fillRect(MARGIN, separator, CONTENT, 2);
      });
      y += 18;
      const left = block(label, MARGIN, y, VALUE_X - MARGIN - 28, 29, 500, "#50685e");
      const right = block(value, VALUE_X, y, WIDTH - MARGIN - VALUE_X, 30, 600, "#152e24");
      y += Math.max(left, right) + 18;
    }
  }
  y += 38;

  // Ghi chú có thể chứa rất nhiều dấu xuống dòng. Giới hạn kích thước bitmap trên điện thoại.
  const scale = Math.min(1, 8000 / y);
  canvas.width = Math.ceil(WIDTH * scale);
  canvas.height = Math.ceil(y * scale);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.fillStyle = GREEN;
  ctx.fillRect(0, 0, WIDTH, headerHeight);
  paint.forEach(draw => draw());

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(result => result ? resolve(result) : reject(new Error("Chưa tạo được ảnh hồ sơ.")), "image/png");
  });
  return new File([blob], "De-nghi-hoa-hong.png", { type: "image/png" });
}
