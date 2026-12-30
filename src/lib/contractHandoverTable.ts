// Bảng in sẵn của các mẫu thuê phòng. Chỉ sửa bảng đúng tiêu đề và đủ năm
// cột để không đụng bảng người ở, xe hoặc điều khoản khác của mẫu tự soạn.
type PrintedAsset = Record<string, string | number>;
const children = (node: Element, tag: string) => Array.from(node.children).filter(child => child.tagName === tag);
const text = (node: Element) => Array.from(node.getElementsByTagName('w:t'), t => t.textContent).join('').trim();
const key = (value: string) => value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd')
  .replace(/[^a-z0-9]+/g, ' ').trim();
const word = (parent: Element, tag: string) => parent.ownerDocument.createElementNS(parent.namespaceURI, 'w:' + tag);

function handoverTable(document: Document): Element | undefined {
  const body = document.getElementsByTagName('w:body')[0];
  if (!body) return;
  let heading = '';
  for (const node of Array.from(body.children)) {
    if (node.tagName === 'w:p') heading = key(text(node)) || heading;
    if (node.tagName !== 'w:tbl') continue;
    if (/^dieu 4 ban giao tai san\b/.test(heading)) {
      const header = children(node, 'w:tr')[0];
      const columns = header && children(header, 'w:tc').map(cell => key(text(cell)));
      if (columns?.length === 5 && columns[0] === 'stt' && columns[1] === 'ten thiet bi'
        && columns[2] === 'so luong' && columns[3] === 'hien trang ban giao'
        && /^gia tri tai san\b/.test(columns[4])) return node;
    }
    heading = '';
  }
}

/** Dùng lại kiểu chữ của đoạn nếu ô trống chưa có run (thường là ô số lượng và hiện trạng). */
function writeCell(cell: Element, value: string, alignment?: Element) {
  const paragraph = cell.getElementsByTagName('w:p')[0];
  const properties = children(paragraph, 'w:pPr')[0];
  if (alignment && properties && !children(properties, 'w:jc').length) {
    properties.insertBefore(alignment.cloneNode(true), children(properties, 'w:rPr')[0] ?? null);
  }
  let run = paragraph.getElementsByTagName('w:r')[0];
  if (!run) {
    run = paragraph.appendChild(word(cell, 'r'));
    const format = properties && children(properties, 'w:rPr')[0];
    if (format) run.appendChild(format.cloneNode(true));
  }
  // Word có thể chia tên một món thành nhiều run, kể cả ở giữa một từ.
  for (const t of Array.from(cell.getElementsByTagName('w:t'))) t.textContent = '';
  value.split(/\r\n?|\n/).forEach((line, index) => {
    if (index) run.appendChild(word(cell, 'br'));
    const t = run.appendChild(word(cell, 't'));
    t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
    t.textContent = line;
  });
}

// Các nhãn gộp trong mẫu chỉ dùng để tìm chỗ. In tên thực tế, không
// khẳng định đã giao kèm remote hay ấm đun khi biên bản không có.
function device(name: string) {
  if (/^(may lanh|dieu hoa)\b/.test(name)) return 'may lanh';
  if (/^quat\b/.test(name)) return 'quat';
  if (/^(bep tu|am dun)\b/.test(name)) return 'bep tu am dun';
  return name;
}

/** Trả false nếu phải dùng phụ lục. Không bỏ dòng trùng tên nhưng khác tình trạng. */
export function fillHandoverTable(document: Document, assets: PrintedAsset[]): boolean {
  const table = handoverTable(document);
  if (!table) return false;
  const [header, ...rows] = children(table, 'w:tr');
  const slots = rows.map(row => children(row, 'w:tc'));
  if (!slots.length || slots.some(cells => cells.length !== 5 || cells.some(c => !c.getElementsByTagName('w:p').length)
    || text(cells[2]) || text(cells[3]))) return false;

  const pending = new Set(assets.map(asset => ({ asset, name: key(String(asset.name)) })));
  const available = new Set(slots.filter(cells => text(cells[1])));
  const blanks = slots.filter(cells => cells.every(cell => !text(cell)));
  // Sao trước khi điền, tránh mang tên, ghi chú, giá hoặc mã đoạn sang hàng mới.
  const prototype = rows[rows.length - 1].cloneNode(true) as Element;
  for (const t of Array.from(prototype.getElementsByTagName('w:t'))) t.textContent = '';
  for (const node of [prototype, ...Array.from(prototype.getElementsByTagName('*'))]) {
    node.removeAttribute('w14:paraId');
    node.removeAttribute('w14:textId');
  }
  const quantityAlignment = slots[0][2].getElementsByTagName('w:jc')[0];
  const fill = (cells: Element[], asset: PrintedAsset) => {
    const name = String(asset.name ?? '');
    if (text(cells[1]).toLowerCase() !== name.toLowerCase()) {
      writeCell(cells[1], name.replace(/^\p{Ll}(?=\p{Ll})/u, first => first.toUpperCase()));
    }
    writeCell(cells[2], String(asset.quantity ?? ''), quantityAlignment);
    writeCell(cells[3], String(asset.condition ?? ''));
  };

  // Ghép tên chính xác trước. Không chuyển giá đã ghi sẵn sang món chỉ cùng loại.
  for (const exact of [true, false]) {
    for (const cells of available) {
      const label = key(text(cells[1]));
      if (!exact && text(cells[4])) continue;
      const match = [...pending].find(({ name }) => exact ? name === label : device(name) === device(label));
      if (!match) continue;
      fill(cells, match.asset);
      available.delete(cells);
      pending.delete(match);
    }
  }

  // Khi bảng sang trang, Word lặp tiêu đề để người ký vẫn thấy từng cột.
  const props = children(header, 'w:trPr')[0] ?? header.insertBefore(word(header, 'trPr'), header.firstChild);
  if (!children(props, 'w:tblHeader').length) props.appendChild(word(header, 'tblHeader'));
  let number = Math.max(0, ...slots.map(cells => Number(text(cells[0])) || 0));
  for (const { asset } of pending) {
    let cells = blanks.shift();
    if (!cells) {
      const row = table.appendChild(prototype.cloneNode(true) as Element);
      cells = children(row, 'w:tc');
    }
    writeCell(cells[0], String(++number));
    fill(cells, asset);
  }
  return true;
}
