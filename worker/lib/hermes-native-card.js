import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { fileURLToPath } from 'node:url';

// A local renderer for reports. No model provider receives the data.
export function renderCard(title, rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 14 || !rows.every(pair =>
    Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' && pair[0].trim() &&
    pair[0].length <= 72 && (Number.isFinite(pair[1]) || typeof pair[1] === 'string' && pair[1].length <= 48))) {
    throw new Error('invalid_chart');
  }
  for (const weight of ['Regular','Bold']) {
    const path = fileURLToPath(new URL('../fonts/BeVietnamPro-' + weight + '.ttf', import.meta.url));
    if (!GlobalFonts.registerFromPath(path,'Viet' + weight)) throw new Error('missing_font');
  }
  const width = 1200, height = 295 + rows.length * 112;
  const canvas = createCanvas(width,height), ctx = canvas.getContext('2d');
  const rect = (x,y,w,h,color) => { ctx.fillStyle = color; ctx.fillRect(x,y,w,h); };
  function label(text, x, y, maxWidth, size, color, weight='Regular', align='left') {
    ctx.fillStyle = color; ctx.textAlign = align;
    const value = String(text).replace(/\s+/g,' ').trim();
    do { ctx.font = size + 'px Viet' + weight; size--; } while (ctx.measureText(value).width > maxWidth && size >= 21);
    if (ctx.measureText(value).width > maxWidth) throw new Error('label_too_long');
    ctx.fillText(value,x,y);
  }
  rect(0,0,width,height,'#f1f6f5');
  rect(0,0,width,195,'#073e41');
  rect(65,54,40,6,'#7ee8bd');
  label('iHome CRM    /    HERMES',125,66,850,24,'#97e8d0','Bold');
  label(title,65,145,1070,48,'#ffffff','Bold');
  const peak = rows.every(([,v]) => Number.isFinite(v) && v >= 0) ? Math.max(...rows.map(([,v]) => v)) : 0;
  const fmt = new Intl.NumberFormat('vi-VN',{maximumSignificantDigits:16});
  for (const [i,[name,value]] of rows.entries()) {
    const top = 225 + i * 112;
    rect(46,top,1108,110,'#ffffff');
    label(name,74,top + (peak ? 50 : 66),680,32,'#183e44');
    label(typeof value === 'number' ? fmt.format(value) : value,1123,top + (peak ? 50 : 66),345,34,'#066c61','Bold','right');
    if (peak) {
      rect(74,top+75,1049,11,'#e1ebe9');
      rect(74,top+75,1049 * (value / peak),11,'#119682');
    }
  }
  return { data: canvas.toBuffer('image/png'), width, height };
}
