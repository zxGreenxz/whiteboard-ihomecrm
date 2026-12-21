// Chỉ xét chữ người gửi gõ trực tiếp. Bridge chịu trách nhiệm kiểm nguồn, ghép đúng
// lượt ảnh và gửi bản sao vào chính cuộc trò chuyện đó. Không đọc người nhận từ câu lệnh.
const start = /^(?:(?:bot|nathan|em)(?: oi)? )?(?:lam|chinh) sang /;
const sendBack = / (?:va )?gui lai(?: cho (?:toi|minh|anh|em)| (?:o day|vao day))?$/;
const selection = /^(?:(?:anh|hinh|tam) (?:so|thu) ((?:10|[1-9])(?:(?:, ?| va )(?:10|[1-9])){0,9})|(?:(10|[1-9]) |(?:tat ca|toan bo|cac) )?(?:anh|hinh|tam(?: anh)?)(?: phong)?(?: nay| tren| dau(?: tien)?)?)(?=$| )/;
const modifiers = {
  pretty: /^dep(?=$| )/,
  natural: /^tu nhien(?=$| )/,
  keep: /^(?:giu nguyen (?:anh goc(?: va bo cuc)?|hinh goc|bo cuc|chi tiet)|khong thay doi chi tiet)(?=$| )/,
  help: /^(?:giup|cho) (?:toi|minh|anh|em)(?=$| )/,
  selection,
};

// Tối đa 10 ảnh như photosPerEvent. count là N ảnh đầu, indices là vị trí từ 1
// theo thứ tự được nêu. Cả hai null nghĩa là toàn bộ ảnh trong lượt hiện tại.
export function roomPhotoCommand(text) {
  if (typeof text !== 'string' || text.length > 300 || /[\p{C}\p{Zl}\p{Zp}]/u.test(text)) return null;
  const line = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/đ/g, 'd')
    .trim().replace(/\s+/gu, ' ').replace(/[.!]$/, '').replace(/ (?:nhe|nha)$/, '')
    .replace(/, (?=[a-z])/g, ' ').replace(sendBack, '');
  if (/^(?:lam|chinh) sang (?:them|hon)(?: nua)?$/.test(line)) return { count: null, indices: null, more: true };
  const prefix = start.exec(line);
  if (!prefix) return null;
  let rest = line.slice(prefix[0].length);
  const seen = new Set();
  let count = null, indices = null;
  // Mỗi cụm tối đa một lần, không bỏ qua chữ thừa. Không suy diễn từ câu có
  // điều kiện, số lượng mâu thuẫn, yêu cầu gửi nơi khác hoặc lệnh ghép.
  while (rest) {
    const key = Object.keys(modifiers).find(name => modifiers[name].test(rest));
    if (!key || seen.has(key)) return null;
    seen.add(key);
    const [part, positions, first] = modifiers[key].exec(rest);
    if (key === 'selection' && !first && / dau(?: tien)?$/.test(part)) return null;
    if (positions) {
      indices = positions.split(/, ?| va /).map(Number);
      if (new Set(indices).size !== indices.length) return null;
    }
    if (first) count = Number(first);
    rest = rest.slice(part.length).trimStart();
  }
  return seen.has('selection') || seen.has('keep') ? { count, indices } : null;
}
