import Docxtemplater from 'docxtemplater';
import { JSDOM } from 'jsdom';
import PizZip from 'pizzip';
import { describe, expect, it, vi } from 'vitest';
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
import { assetLinesForPrint, emptyAssetLine } from '../assetHandover';
import { CONTRACT_TEMPLATE_CODE_SECTIONS } from '../contractTemplateCodes';
import { buildContractTemplateData, renderContractDocxBuffer, type ContractTemplateData, type ContractTemplateSource } from '../contractTemplateEngine';

const TITLE = 'Danh mục tài sản bàn giao';
const HEADERS = ['STT', 'Tài sản', 'Số lượng', 'Tình trạng'];
const WITH_UNIT = ['STT', 'Tài sản', 'Số lượng', 'Đơn vị', 'Tình trạng'];
const contract = { rent_price: 4000000, total_deposit: 0, discounts: null, start_date: '2026-12-25', end_date: '2027-12-25' } as ContractTemplateSource;
const rentSupport = { version: 2 as const, start_billing_month: '2026-12', segments: [{ month_count: 2, monthly_amount: '300000' }] };
const assets = assetLinesForPrint([
  { ...emptyAssetLine(), name: 'Tủ lạnh', note: 'trầy cửa' },
  { ...emptyAssetLine(), name: 'Ghế <gỗ> "A&B" $& $1', quantity: 4, unit: 'chiếc', condition: 'FAIR' },
]);

const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (...cells: string[]) => `<w:tr>${cells.map(cell => `<w:tc><w:tcPr><w:tcW w:w="1000" w:type="dxa"/></w:tcPr>${cell}</w:tc>`).join('')}</w:tr>`;
const table = (...rows: string[]) => `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid/>${rows.join('')}</w:tbl>`;
const SECTION = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>';
function template(body: string, { section = SECTION, documentPath = 'word/document.xml', header = '' } = {}) {
  const zip = new PizZip();
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  zip.file('[Content_Types].xml', `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/${documentPath}" ContentType="${type}.document.main+xml"/>${header ? `<Override PartName="/word/header1.xml" ContentType="${type}.header+xml"/>` : ''}</Types>`);
  zip.file('_rels/.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="${documentPath}"/></Relationships>`);
  zip.file(documentPath, `<?xml version="1.0"?><w:document ${W}><w:body>${body}${section}</w:body></w:document>`);
  if (header) zip.file('word/header1.xml', `<?xml version="1.0"?><w:hdr ${W}>${header}</w:hdr>`);
  return zip.generate({ type: 'arraybuffer' });
}
const files = async (buffer: ArrayBuffer, data: ContractTemplateData) =>
  new PizZip(await (await renderContractDocxBuffer(buffer, data)).arrayBuffer()).files;
/** Mở tệp kết quả: XML phải đọc được, trả chuỗi XML và nội dung từng bảng. */
async function open(buffer: ArrayBuffer, data: ContractTemplateData, documentPath = 'word/document.xml') {
  const xml = (await files(buffer, data))[documentPath].asText();
  const document = new (new JSDOM().window.DOMParser)().parseFromString(xml, 'application/xml');
  expect(document.getElementsByTagName('parsererror')).toHaveLength(0);
  const all = (parent: Element | Document, tag: string) => [...parent.getElementsByTagName(tag)];
  const text = (node: Element) => all(node, 'w:t').map(t => t.textContent).join('');
  const body = document.getElementsByTagName('w:body')[0];
  return {
    xml, body: [...body.children].map(node => ({ tag: node.tagName, text: text(node), node })),
    tables: all(document, 'w:tbl').map(tbl => all(tbl, 'w:tr').map(tr => all(tr, 'w:tc').map(text))),
  };
}
const PRINTED_WITH_UNIT = [
  ['1', 'Tủ lạnh', '1', 'cái', 'Tốt, trầy cửa'],
  ['2', 'Ghế <gỗ> "A&B" $& $1', '4', 'chiếc', 'Khá'],
];
const PRINTED = PRINTED_WITH_UNIT.map(([index, name, quantity, , condition]) => [index, name, quantity, condition]);

describe('bảng bàn giao chuẩn trong Điều 4', () => {
  const heading = '<w:p><w:r><w:t>Điều 4: BÀN </w:t></w:r><w:r><w:t>GIAO TÀI SẢN BAO GỒM:</w:t></w:r></w:p><w:p/>';
  const titles = ['STT', 'TÊN THIẾT BỊ', 'SỐ LƯỢNG', 'HIỆN TRẠNG BÀN GIAO', 'GIÁ TRỊ TÀI SẢN (VNĐ)'];
  const props = '<w:rPr><w:rFonts w:ascii="Times New Roman"/><w:sz w:val="24"/></w:rPr>';
  const blank = `<w:p><w:pPr><w:jc w:val="center"/>${props}</w:pPr></w:p>`;
  const device = (index: string, name: string, value = '') =>
    row(paragraph(index), paragraph(name), blank, blank, paragraph(value));
  const first = device('1', 'Máy lạnh + remote').replace(' + remote', '</w:t></w:r><w:r><w:t> + remote');
  const empty = row(blank, blank, blank, blank, blank).replace('<w:tr>', '<w:tr xmlns:w14="urn:word14" w14:paraId="12345678">');
  const standard = table(row(...titles.map(paragraph)), first, device('2', 'Tủ lạnh', 'Đã ghi'), device('3', 'Quạt'), empty);
  const sample = assetLinesForPrint([
    { ...emptyAssetLine(), name: 'máy lạnh' },
    { ...emptyAssetLine(), name: 'quạt treo tường', note: 'mất 1 miếng che mặt trước' },
  ]);

  it('điền đúng dòng, giữ số cột, giá trị, chữ ký và kiểu của ô trống, không thêm trang phụ lục', async () => {
    const documentPath = 'word/document2.xml';
    const buffer = template(heading + standard + paragraph('Bên A     Bên B'), { documentPath });
    const data = buildContractTemplateData({ contract, assets: sample });
    const { tables, xml, body } = await open(buffer, data, documentPath);
    expect(tables).toEqual([[titles, ['1', 'Máy lạnh', '1', 'Tốt', ''], ['2', 'Tủ lạnh', '', '', 'Đã ghi'],
      ['3', 'Quạt treo tường', '1', 'Tốt, mất 1 miếng che mặt trước', ''], ['', '', '', '', '']]]);
    expect(body.map(item => item.tag)).toEqual(['w:p', 'w:p', 'w:tbl', 'w:p', 'w:sectPr']);
    expect(body[3].text).toBe('Bên A     Bên B');
    expect(xml).toContain(`<w:pPr><w:jc w:val="center"/>${props}</w:pPr><w:r>${props}`);
    expect(xml).not.toMatch(/Đơn vị|Danh mục tài sản bàn giao|pageBreakBefore|remote/);
    expect((await open(buffer, JSON.parse(JSON.stringify(data)), documentPath)).xml).toBe(xml);
  });

  it('dùng dòng trống trước, thêm dòng cùng kiểu, ưu tiên tên đúng và không gộp mất hai món trùng tên', async () => {
    const buffer = template(heading + standard + paragraph('Bên A') + table(row(paragraph('Loại xe'))));
    const more = [...sample, ...assets, { ...sample[1], name: 'Quạt', quantity: 3, condition: 'Mới' },
      { ...assets[0], condition: 'Hỏng' }];
    const { tables, xml } = await open(buffer, buildContractTemplateData({ contract, assets: more, rentSupport }));
    expect(tables).toEqual([[titles, ['1', 'Máy lạnh', '1', 'Tốt', ''], ['2', 'Tủ lạnh', '1', 'Tốt, trầy cửa', 'Đã ghi'],
      ['3', 'Quạt', '3', 'Mới', ''], ['4', 'Quạt treo tường', '1', 'Tốt, mất 1 miếng che mặt trước', ''],
      ['5', 'Ghế <gỗ> "A&B" $& $1', '4', 'Khá', ''], ['6', 'Tủ lạnh', '1', 'Hỏng', '']], [['Loại xe']]]);
    expect(xml.match(/w14:paraId=/g)).toHaveLength(1);
    expect(xml.match(/Lịch hỗ trợ tiền thuê/g)).toHaveLength(1);
    expect(xml).not.toContain(TITLE);
  });

  it('không chép giá hoặc mất món nếu mẫu hết dòng trống', async () => {
    const buffer = template(heading + table(row(...titles.map(paragraph)), device('1', 'Tủ lạnh', 'Đã ghi')));
    const { tables } = await open(buffer, buildContractTemplateData({ contract, assets }));
    expect(tables[0].slice(1)).toEqual([['1', 'Tủ lạnh', '1', 'Tốt, trầy cửa', 'Đã ghi'], [...PRINTED[1], '']]);
  });

  it('để nguyên bảng ở điều khoản khác, dùng phụ lục bốn cột', async () => {
    const buffer = template(paragraph('Điều 4: Trách nhiệm') + standard);
    const { tables } = await open(buffer, buildContractTemplateData({ contract, assets }));
    expect(tables[0][1]).toEqual(['1', 'Máy lạnh + remote', '', '', '']);
    expect(tables[1]).toEqual([HEADERS, ...PRINTED]);
  });

  it('giữ bố cục khách đã xem khi dựng lại bản ký từ dữ liệu nháp cũ', async () => {
    const { ASSET_TABLE_LAYOUT: _layout, ...old } = buildContractTemplateData({ contract, assets });
    const { tables } = await open(template(heading + standard), old);
    expect(tables[0][2]).toEqual(['2', 'Tủ lạnh', '', '', 'Đã ghi']);
    expect(tables[1]).toEqual([WITH_UNIT, ...PRINTED_WITH_UNIT]);
  });
});

describe('mẫu công ty không có bảng tài sản', () => {
  it('chèn phụ lục có viền ở trang mới, ngay trước phần thiết lập trang cuối', async () => {
    const { xml, body, tables } = await open(template(paragraph('Phòng {ROOM_NAME}') + paragraph('Bên A ký')), buildContractTemplateData({ contract, assets }));
    expect(tables).toEqual([[HEADERS, ...PRINTED]]);
    expect(body.map(item => item.tag)).toEqual(['w:p', 'w:p', 'w:p', 'w:tbl', 'w:p', 'w:sectPr']);
    expect(body[2].text).toBe(TITLE);
    expect(body[2].node.getElementsByTagName('w:pageBreakBefore')).toHaveLength(1);
    const borders = body[3].node.getElementsByTagName('w:tblBorders')[0];
    expect([...borders.children].map(side => `${side.tagName}=${side.getAttribute('w:val')}`)).toEqual(['w:top', 'w:left', 'w:bottom', 'w:right', 'w:insideH', 'w:insideV'].map(side => `${side}=single`));
    expect([...body[3].node.getElementsByTagName('w:gridCol')].every(col => /^\d+$/.test(col.getAttribute('w:w') ?? ''))).toBe(true);
    expect(xml.endsWith(`${SECTION}</w:body></w:document>`)).toBe(true);
  });

  it.each([['không có thiết lập trang', ''], ['thẻ tự đóng', '<w:sectPr/>'],
    ['có lịch sử sửa lồng bên trong', '<w:sectPr><w:sectPrChange w:id="1" w:author="A"><w:sectPr/></w:sectPrChange></w:sectPr>']])('giữ nguyên phần cuối khi mẫu %s', async (_name, section) => {
    const { xml, body } = await open(template(paragraph('Hợp đồng'), { section }), buildContractTemplateData({ contract, assets }));
    expect(xml.endsWith(`${section}</w:body></w:document>`)).toBe(true);
    expect(body.map(item => item.tag).slice(0, 4)).toEqual(['w:p', 'w:p', 'w:tbl', 'w:p']);
  });

  it('đi cùng lịch hỗ trợ tiền thuê: lịch hỗ trợ trước, danh mục tài sản sau, mỗi phần một lần', async () => {
    const { body, tables } = await open(template(paragraph('Hợp đồng')), buildContractTemplateData({ contract, assets, rentSupport }));
    expect(body.map(item => item.tag === 'w:tbl' ? 'bảng' : item.text)).toEqual([
      'Hợp đồng', 'Lịch hỗ trợ tiền thuê', '12/2026: 300.000đ', '01/2027: 300.000đ', 'Tổng hỗ trợ: 600.000đ', TITLE, 'bảng', '', '']);
    expect(body[body.length - 1].tag).toBe('w:sectPr');
    expect(tables).toEqual([[HEADERS, ...PRINTED]]);
  });

  it('mẫu chỉ có mã lịch hỗ trợ thì vẫn chèn riêng danh mục tài sản', async () => {
    const { body } = await open(template(paragraph('{RENT_SUPPORT_TOTAL}') + paragraph('{RENT_SUPPORT_SCHEDULE}')), buildContractTemplateData({ contract, assets, rentSupport }));
    expect(body.filter(item => item.text === 'Lịch hỗ trợ tiền thuê')).toHaveLength(0);
    expect(body.filter(item => item.text === TITLE)).toHaveLength(1);
  });

  it('chèn vào thân tài liệu của tệp lưu từ Word trên web', async () => {
    const documentPath = 'word/document2.xml';
    const { tables } = await open(template(paragraph('Hợp đồng'), { documentPath }), buildContractTemplateData({ contract, assets }), documentPath);
    expect(tables).toEqual([[HEADERS, ...PRINTED]]);
  });
});

describe('mẫu có sẵn bảng tài sản', () => {
  const fields = ['name', 'quantity', 'unit'].map(name => paragraph(`{${name}}`));
  const split = (...runs: string[]) => `<w:p>${runs.map(run => `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${run}</w:t></w:r><w:proofErr w:type="spellStart"/>`).join('')}</w:p>`;
  it.each([
    ['viết liền', paragraph('{#ASSETS_TABLE}{index}'), paragraph('{condition}{/ASSETS_TABLE}')],
    ['bị Word cắt thành nhiều đoạn chữ', split('{', '#ASS', 'ETS_', 'TABLE', '}{in', 'dex}'), split('{condition}{/', 'ASSETS', '_TABLE}')],
    ['theo hàng', paragraph('{-w:tr ASSETS_TABLE}{index}'), paragraph('{condition}{/ASSETS_TABLE}')],
  ])('điền bảng của mẫu, không chèn phụ lục: mã %s', async (_name, first, last) => {
    const { xml, tables } = await open(template(paragraph('Tài sản') + table(row(...WITH_UNIT.map(paragraph)), row(first, ...fields, last)) + paragraph('Ký tên')), buildContractTemplateData({ contract, assets }));
    expect(tables).toEqual([[WITH_UNIT, ...PRINTED_WITH_UNIT]]);
    expect(xml).not.toContain(TITLE);
  });

  it('nhận ra bảng nằm ở đầu trang', async () => {
    const buffer = template(paragraph('Hợp đồng'), { header: paragraph('{#ASSETS_TABLE}{name}; {/ASSETS_TABLE}') });
    const parts = await files(buffer, buildContractTemplateData({ contract, assets }));
    expect(parts['word/header1.xml'].asText()).toContain('Tủ lạnh');
    expect(parts['word/document.xml'].asText()).not.toContain(TITLE);
  });
});

it.each([['hợp đồng không có danh sách', buildContractTemplateData({ contract })], ['dữ liệu đã ký từ trước khi có mục này', (({ ASSETS_TABLE: _bo, ...cu }) => cu)(buildContractTemplateData({ contract }))]])('tệp không đổi một byte: %s', async (_name, data) => {
  const buffer = template(paragraph('Phòng {ROOM_NAME}, giá {RENT_PRICE}') + table(row(paragraph('Ký tên'))));
  const plain = new Docxtemplater(new PizZip(buffer), { paragraphLoop: true, linebreaks: true, nullGetter: () => '' });
  plain.render(data);
  const parts = (source: PizZip['files']) => Object.fromEntries(Object.entries(source).map(([path, file]) => [path, file.asText()]));
  expect(parts(await files(buffer, data))).toEqual(parts(plain.getZip().files));
});

it('in lại từ dữ liệu đóng băng lúc ký ra đúng tệp lúc in nháp', async () => {
  const buffer = template(paragraph('Hợp đồng'));
  const draft = buildContractTemplateData({ contract, assets, rentSupport });
  // Máy chủ giữ jsonb: thứ tự khoá trong từng dòng có thể đổi.
  const frozen = JSON.parse(JSON.stringify({ ...draft, ASSETS_TABLE: (draft.ASSETS_TABLE as Record<string, string | number>[]).map(line => Object.fromEntries(Object.entries(line).reverse())) }));
  expect((await open(buffer, frozen)).xml).toBe((await open(buffer, draft)).xml);
});

it.each([['phụ lục', paragraph('Hợp đồng')], ['bảng của mẫu', table(row(paragraph('{#ASSETS_TABLE}{name}'), paragraph('{condition}{/ASSETS_TABLE}')))]])('ký tự điều khiển dán từ Excel không làm hỏng %s', async (_name, body) => {
  const { tables } = await open(template(body), buildContractTemplateData({ contract, assets: [{ name: 'Máy\u000blạnh', quantity: 1, unit: 'cái', condition: 'Tốt,\u0007 mới' }] }));
  expect(tables.flat(2)).toEqual(expect.arrayContaining(['Máy lạnh', 'Tốt,  mới']));
});

it('bảng tra mã nêu đúng các ô dùng được trong bảng tài sản', () => {
  const entry = CONTRACT_TEMPLATE_CODE_SECTIONS.flatMap(section => section.codes).find(item => item.code.startsWith('{#ASSETS_TABLE}'));
  const line = (buildContractTemplateData({ contract, assets }).ASSETS_TABLE as Record<string, string | number>[])[0];
  expect([...entry!.label.matchAll(/\{(\w+)\}/g)].map(match => match[1])).toEqual(Object.keys(line));
});
