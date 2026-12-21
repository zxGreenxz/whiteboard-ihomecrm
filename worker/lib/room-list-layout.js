// Dùng chung cho canvas trình duyệt và @napi-rs/canvas. Không phụ thuộc DOM, Node hay mạng.
const COLS = [390, 92, 135, 220, 183, 289, 225];
const HEADERS = ['TÒA NHÀ','PHÒNG','GIÁ','CHÍNH SÁCH SALE','LOẠI PHÒNG','NỘI THẤT','TÌNH TRẠNG'];
export const WIDTH = COLS.reduce((sum, w) => sum + w, 0);
export const SCALE = 2;
const ICON = 14;
const C_INK = '#101f29';
const GRID = '#aec4ca';
const PURPLE = '#63308c';
const PALETTE = [
  ['#d8f2e6','#edf9f3'], ['#dbeafa','#eff6ff'], ['#ffe4c9','#fff3e7'],
  ['#ebe1fa','#f6f2ff'], ['#f7e7b8','#fff8e3'], ['#d4f0f0','#effafa'],
];
export const roomListFont = (weight, size) =>
  weight + ' ' + size + 'px "Be Vietnam Pro", system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "DejaVu Sans", sans-serif';

/** Địa chỉ gửi Zalo chỉ giữ số nhà và tên đường đã lưu, không đoán tên đầy đủ. */
export function diaChiSoVaDuong(value) {
  const parts = String(value || '').trim().split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
  let address = parts[0] || '';
  // Some records separate the house number and street with a comma.
  if (/^(?:số\s+)?\d[\d/.\-]*\p{L}?$/iu.test(address) && parts[1]
      && !/^(?:phường|xã|quận|huyện|tỉnh|thành phố|khu phố|p\.|q\.|tp\.)\s*/iu.test(parts[1])) {
    address += ` ${parts[1]}`;
  }
  return address.replace(/\s+(?:phường|xã|quận|huyện|tỉnh|thành phố|khu phố|p\.|q\.|tp\.)(?:\s|\d).*$/iu, '').trim();
}

function wrap(ctx, text, maxW) {
  if (!text) return [''];
  const out = [];
  for (const para of text.split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) { out.push(''); continue; }
    let line = '';
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (!line || ctx.measureText(next).width <= maxW) line = next;
      else { out.push(line); line = word; }
    }
    out.push(line);
  }
  return out;
}

/** Đường viền bo góc — tự dựng bằng arcTo vì roundRect chưa có ở mọi canvas. */
function roundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Icon vẽ bằng nét (không dùng emoji: worker Node không chắc có font emoji). */
function drawGlyph(ctx, glyph, x, cy) {
  ctx.save();
  ctx.fillStyle = C_INK;
  ctx.strokeStyle = C_INK;
  ctx.lineWidth = 1.6;
  const top = cy - ICON / 2;
  if (glyph === 'elevator') {
    // Buồng thang + mũi tên lên/xuống.
    roundedRect(ctx, x + 1, top, ICON - 2, ICON, 2);
    ctx.stroke();
    const mx = x + ICON / 2;
    ctx.beginPath();
    ctx.moveTo(mx, top + 2.5); ctx.lineTo(mx - 3.5, cy - 1); ctx.lineTo(mx + 3.5, cy - 1);
    ctx.closePath();
    ctx.moveTo(mx, top + ICON - 2.5); ctx.lineTo(mx - 3.5, cy + 1); ctx.lineTo(mx + 3.5, cy + 1);
    ctx.closePath();
    ctx.fill();
  } else if (glyph === 'stairs') {
    // Ba bậc thang đặc.
    const s = (ICON - 2) / 3;
    ctx.beginPath();
    ctx.moveTo(x + 1, top + ICON);
    ctx.lineTo(x + 1, top + ICON - s);
    ctx.lineTo(x + 1 + s, top + ICON - s);
    ctx.lineTo(x + 1 + s, top + ICON - 2 * s);
    ctx.lineTo(x + 1 + 2 * s, top + ICON - 2 * s);
    ctx.lineTo(x + 1 + 2 * s, top + ICON - 3 * s);
    ctx.lineTo(x + ICON - 1, top + ICON - 3 * s);
    ctx.lineTo(x + ICON - 1, top + ICON);
    ctx.closePath();
    ctx.fill();
  } else {
    // Điện thoại di động: thân bo góc + vạch loa dưới.
    roundedRect(ctx, x + 3, top, ICON - 6, ICON, 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x + ICON / 2 - 1.5, top + ICON - 3);
    ctx.lineTo(x + ICON / 2 + 1.5, top + ICON - 3);
    ctx.stroke();
  }
  ctx.restore();
}

const xOf = i => COLS.slice(0, i).reduce((s, n) => s + n, 0);
const center = i => xOf(i) + COLS[i] / 2;
const text = (value, size, weight, color = C_INK, icon) => ({ value, size, weight, color, icon });

function widthOf(ctx, part) {
  ctx.font = roomListFont(part.weight, part.size);
  return ctx.measureText(part.value).width + (part.icon ? ICON + 6 : 0);
}

function linesOf(ctx, value, width, size, weight, color) {
  ctx.font = roomListFont(weight, size);
  return wrap(ctx, value, width).map(line => [text(line, size, weight, color)]);
}

// Không làm tròn mất phần lẻ. 3800 → 3k8, 100000 → 100k.
function price(n) {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1000 || n % 100 !== 0) return n.toLocaleString('vi-VN') + 'đ';
  return Math.floor(n / 1000) + 'k' + ((n % 1000) / 100 || '');
}

function addressBlock(ctx, group) {
  const terms = group.imageTerms;
  const width = COLS[0] - 18;
  const lines = linesOf(ctx, diaChiSoVaDuong(group.address) || group.address, width, 21, 800);
  const lift = group.lift?.kind ?? (terms ? (terms.elevator ? 'elevator' : 'stairs') : null);
  if (lift) lines.push([text(lift === 'elevator' ? 'Thang máy' : 'Thang bộ', 16, 700, C_INK, lift)]);
  const rates = [['Điện', group.elecRate], ['Nước', terms?.water], ['PDV', terms?.service]]
    .filter(([, rate]) => price(rate)).map(([name, rate]) => name + ' ' + price(rate));
  if (rates.length) lines.push(...linesOf(ctx, rates.join(', '), width, 17, 600));
  const tiers = terms?.tiers ?? [];
  if (tiers.length) {
    let row = [text('Hoa hồng  ', 15, 700, PURPLE)];
    for (const tier of tiers) {
      const { min_months: min, max_months: max, rate_percent: rate } = tier;
      const months = (min === max ? min : min + '–' + max) + ' tháng ';
      const pair = [text(months, 15, 600), text(rate.toLocaleString('vi-VN') + '%', 18, 800, PURPLE)];
      const next = [...row, ...(row.length > 1 ? [text('  |  ', 15, 500, '#657888')] : []), ...pair];
      if (next.reduce((w, item) => w + widthOf(ctx, item), 0) > width) {
        lines.push(row);
        row = pair;
      } else row = next;
    }
    lines.push(row);
  }
  if (group.phone) lines.push([text(group.phone, 16, 700, C_INK, 'phone')]);
  return lines;
}

// Cài đặt cũ có 4 dòng mô tả giá chung. Chỉ thay đúng khối đó khi có đơn
// giá từng tòa, giữ nguyên các quy định và các dòng người dùng tự nhập khác.
function policyBlock(ctx, table) {
  const info = [...table.infoLines];
  const complete = table.groups.length && table.groups.every(g =>
    price(g.elecRate) && price(g.imageTerms?.water) && price(g.imageTerms?.service));
  if (complete && /^Điện: *[\d.,]+k?\/kw với nhà thang máy\.?$/i.test(info[0]) &&
      /^.+ điện [\d.,]+k?\/kw$/i.test(info[1]) && /^[\d.,]+k?\/kw với nhà thang bộ\.?$/i.test(info[2]) &&
      /^Nước: *[\d.,]+k\/người, *Phí dịch vụ: *[\d.,]+k\/phòng$/i.test(info[3])) info.splice(0, 4);

  const side = [];
  const notes = [];
  for (const line of info) {
    if (/^Xe Free\s*,\s*Wifi Free,\s*Có máy giặt chung,\s*Sân phơi$/i.test(line)) {
      side.push('Gửi xe và Wi-Fi miễn phí', 'Máy giặt chung, sân phơi');
      continue;
    }
    for (const [part] of linesOf(ctx, line, WIDTH - 36, 20, 800)) {
      const chunks = part.value.split(/(KHÔNG NHẬN XE ĐIỆN)/g);
      notes.push(chunks.filter(Boolean).map(s => text(s, 20, 800, s === 'KHÔNG NHẬN XE ĐIỆN' ? '#ae2718' : C_INK)));
    }
  }
  return { side, notes };
}

function statusBlock(ctx, status) {
  const [first = '', ...rest] = status;
  const available = /^SẮP TRỐNG\s*·\s*(\d{2}\/\d{2}\/\d{4})$/i.exec(first);
  const label = available ? 'Sắp trống' : ({
    'TRỐNG SẴN': 'Trống sẵn', 'SẮP TRỐNG': 'Sắp trống',
    'KHÁCH PASS PHÒNG:': 'Khách pass phòng', 'KHÁCH PASS PHÒNG': 'Khách pass phòng',
  })[first] ?? first;
  const color = label === 'Trống sẵn' ? '#09604a' : label.startsWith('Sắp trống') ? '#984110' : '#1b4c8e';
  const lines = linesOf(ctx, label, COLS[6] - 16, 17, 800, color);
  if (available) rest.unshift(available[1]);
  for (const detail of rest) {
    const contact = /^([+0-9][0-9. -]*) (\(.+\))$/.exec(detail);
    if (label === 'Khách pass phòng' && contact) {
      lines.push([text(contact[1], 15, 700)], ...linesOf(ctx, contact[2], COLS[6] - 16, 14.5, 500));
      continue;
    }
    const content = detail === 'LIÊN HỆ ADMIN IHOME MỞ CỬA' ? 'Liên hệ admin iHome mở cửa' : detail;
    lines.push(...linesOf(ctx, content, COLS[6] - 16, 14.5, 600));
  }
  return lines;
}

function measureGroup(ctx, group) {
  const address = addressBlock(ctx, group);
  const rows = group.rows.map(row => {
    const cells = [
      linesOf(ctx, row.code, COLS[1] - 20, 18, 800),
      linesOf(ctx, row.price, COLS[2] - 20, 17.5, 800),
      linesOf(ctx, row.policy || '—', COLS[3] - 20, 15.5, 700, row.policy ? '#a1361b' : '#768b97'),
      linesOf(ctx, row.type, COLS[4] - 20, 15.5, 500),
      linesOf(ctx, row.amenities, COLS[5] - 20, 15.5, 500),
      statusBlock(ctx, row.status),
    ];
    const height = Math.max(group.rows.length === 1 ? 122 : 103, 20 + 21 * Math.max(...cells.map(c => c.length)));
    return { cells, height };
  });
  const sum = rows.reduce((h, row) => h + row.height, 0);
  const height = Math.max(sum, address.length * 26 + 18);
  // Căn giữa từng phòng ngay cả khi chính ô gộp quyết định chiều cao của cả nhóm.
  rows.forEach((r, i) => { r.height += Math.floor((height-sum)/rows.length) + (i < (height-sum)%rows.length ? 1 : 0); });
  return { address, rows, height };
}

function drawText(ctx, parts, cx, cy, limit) {
  const widths = parts.map(item => widthOf(ctx, item));
  const total = widths.reduce((a,b) => a + b, 0);
  const ratio = Math.min(1, limit / (total || 1));
  let x = cx - total * ratio / 2;
  parts.forEach((item, i) => {
    const w = widths[i] * ratio;
    if (item.icon) drawGlyph(ctx, item.icon, x, cy);
    const offset = item.icon ? ICON + 6 : 0;
    ctx.fillStyle = item.color;
    ctx.font = roomListFont(item.weight, item.size);
    if (w > offset) ctx.fillText(item.value, x + offset, cy, w - offset + 0.5);
    x += w;
  });
}

export function drawRoomList(table, createCanvas) {
  const probe = createCanvas(1, 1).getContext('2d');
  if (!probe) throw new Error('Không đo được ảnh phòng trống.');
  const { side, notes } = policyBlock(probe, table);
  const groups = table.groups.map(g => measureGroup(probe, g));
  const noteHeight = notes.length ? 12 + notes.length * 28 : 0;
  const height = 76 + noteHeight + 41 + groups.reduce((h, g) => h + g.height, 0);
  const canvas = createCanvas(WIDTH * SCALE, height * SCALE);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Không tạo được ảnh phòng trống.');
  ctx.scale(SCALE, SCALE);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const rect = (x, y, w, h, color) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };
  const label = (value, x, y, size, weight, color, width) =>
    drawText(ctx, [text(value, size, weight, color)], x, y, width);
  rect(0, 0, WIDTH, height, '#ffffff');
  label(table.title, WIDTH/2, 39, 28, 800, C_INK, WIDTH - 2*COLS[0]);
  if (table.contactLines.length > 1) {
    label('Liên hệ admin mở cửa', center(0), 18, 16.5, 700, C_INK, 370);
    label(table.contactLines[1], center(0), 49, 36, 900, '#cf1026', 370);
  } else if (table.contactLines.length) label(table.contactLines[0], center(0), 39, 17, 700, C_INK, 370);
  side.forEach((line, i) => label(line, WIDTH - 186, 27 + 23*i, 15, 600, C_INK, 360));
  let y = 76;
  rect(0, y, WIDTH, noteHeight, '#fff2d8');
  notes.forEach((line, i) => drawText(ctx, line, WIDTH/2, y + 20 + 28*i, WIDTH-30));
  y += noteHeight;
  const start = y;
  rect(0, y, WIDTH, 41, '#b3e3d2');
  HEADERS.forEach((h, i) => label(h, center(i), y+20.5, 15.5, 800, '#103632', COLS[i]-6));
  y += 41;
  groups.forEach((group, index) => {
    const [left, right] = PALETTE[index % PALETTE.length];
    rect(0, y, WIDTH, group.height, right);
    rect(0, y, COLS[0], group.height, left);
    rect(0, y, WIDTH, 1, '#87a7b0');
    const addressTop = y + (group.height - (group.address.length-1)*26)/2;
    group.address.forEach((line, i) => drawText(ctx, line, center(0), addressTop + i*26, COLS[0]-14));
    for (const [ri, row] of group.rows.entries()) {
      if (ri) rect(COLS[0], y, WIDTH-COLS[0], 1, '#9ab8c0');
      row.cells.forEach((cell, i) => {
        const top = y + (row.height - (cell.length-1)*21)/2;
        cell.forEach((line, j) => drawText(ctx, line, center(i+1), top + 21*j, COLS[i+1]-12));
      });
      y += row.height;
    }
  });
  for (let i = 1; i < COLS.length; i++) rect(xOf(i), start, 1, height-start, GRID);
  ctx.strokeStyle = GRID;
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, WIDTH-1, height-1);
  return canvas;
}
