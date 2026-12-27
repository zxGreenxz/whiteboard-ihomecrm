// Chỉ xét chữ người gửi gõ trực tiếp. Bridge chịu trách nhiệm kiểm nguồn, ghép đúng
// lượt ảnh và gửi bản sao vào chính cuộc trò chuyện đó. Không đọc người nhận từ câu lệnh.
const start = /^(?:(?:bot|nathan|em)(?: oi)? )?(?:lam|chinh) sang /;
const sendBack = / (?:va )?gui lai(?: cho (?:toi|minh|anh|em)| (?:o day|vao day))?$/;
const selection = /^(?:(?:anh|hinh|tam) (?:so|thu) ((?:10|[1-9])(?:(?:, ?| va )(?:10|[1-9])){0,9})|(?:(10|[1-9]) |(?:tat ca|toan bo|cac) )?(?:anh|hinh|tam(?: anh)?)(?: phong)?(?: nay| tren| dau(?: tien)?)?)(?=$| )/;
const modifiers = {
  neutral: /^(?:(?:mau )?trung tinh(?: khong am vang)?|khong (?:bi )?am vang|khu (?:am |anh )?vang|can bang trang)(?=$| )/,
  bedding: /^(?:(?:nem|dem|chan ga)(?: lam)?(?: cho)?(?: phang)? gon(?: gang)?(?: lai)?(?: (?:va )?day dan(?: hon)?)?|(?:lam|chinh) (?:nem|dem|chan ga) (?:phang )?gon(?: gang)?(?: va day dan(?: hon)?)?)(?=$| )/,
  pretty: /^dep(?=$| )/,
  natural: /^tu nhien(?=$| )/,
  keep: /^(?:giu (?:lai|nguyen) (?:anh goc(?: va bo cuc)?|hinh goc|bo cuc|(?:cac )?chi tiet(?: goc)?(?: cua phong)?)|khong thay doi chi tiet)(?=$| )/,
  help: /^(?:giup|cho) (?:toi|minh|anh|em)(?=$| )/,
  selection,
};

// Tối đa 10 ảnh như photosPerEvent. count là N ảnh đầu, indices là vị trí từ 1
// theo thứ tự được nêu. Cả hai null nghĩa là toàn bộ ảnh trong lượt hiện tại.
export function roomPhotoCommand(text) {
  if (typeof text !== 'string' || text.length > 300 || /[\p{C}\p{Zl}\p{Zp}]/u.test(text)) return null;
  let line = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/đ/g, 'd')
    .trim().replace(/\s+/gu, ' ').replace(/[.!]$/, '').replace(/ (?:nhe|nha)$/, '')
    .replace(/ *, *(?=[a-z])/g, ' ').replace(sendBack, '');
  // Only a reference-preserving instruction can turn "tạo ảnh mới" into an edit.
  const rendering = /^(?:tao|ve) (?:anh|hinh)(?: moi)?(?: theo huong)?[: ]+anh sang /;
  const render = rendering.test(line);
  if (render) line = line.replace(rendering, 'lam sang ');
  if (!render && /^(?:lam|chinh) sang (?:them|hon)(?: nua)?$/.test(line)) return { count: null, indices: null, more: true };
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
  if (render && !seen.has('keep')) return null;
  if (!seen.has('selection') && !seen.has('keep')) return null;
  return { count, indices, ...(seen.has('neutral') && { neutral: true }), ...(seen.has('bedding') && { bedding: true }) };
}

// Never authorize a prompt-only tool to invent a replacement for a supplied photo.
// This veto does not authorize an edit. The closed grammar above and live DM do.
export function needsPhotoSource(text) {
  const s = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/đ/g, 'd').replace(/\s+/gu, ' ');
  return /\b(?:giu (?:nguyen|lai)|khong (?:duoc )?(?:thay doi|doi) (?:cac )?(?:chi tiet|bo cuc)|(?:anh|hinh|chi tiet|phong|bo cuc) goc|(?:tu|theo|dua (?:vao|tren)|giong) (?:cac |nhung |bo |tam |buc |\d+ )?(?:anh|hinh) (?:nay|tren|da gui|vua gui|dinh kem|mau)|(?:anh|hinh) (?:dinh kem|vua gui|da gui)|original (?:image|photo|room)|reference (?:image|photo))\b/.test(s);
}
