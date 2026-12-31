import { describe, expect, it } from 'vitest';
import { foldMaterialText, splitVoucherTitle, type TitlePlace } from '@/lib/materials/text';
import { matchMaterial, searchMaterials } from '@/lib/materials/match';
import { DANH_MUC, duLieu } from './mauKhoVatTu';

/** So tên món không kể dấu và không kể chữ đơn vị đứng đầu: «bộ nhấn xả» và «nhấn xả» là một. */
const goc = (text: string) => foldMaterialText(text).replace(/^(bo|cai|chiec|cuon|cay|goi|hop|chai|mon) /, '');
type Mon = [ten: string, soLuong: number | null];

const tach = (title: string, place: TitlePlace = {}) =>
  splitVoucherTitle(title, { typeNames: ['Mua đồ điện nước'], ...place }).map((part): Mon => [goc(part.text), part.quantity]);

describe('tách tên phiếu chi thành món', () => {
  const ca: Array<[string, TitlePlace, Mon[]]> = [
    ['mua vòi xịt toilet', {}, [['voi xit toilet', null]]],
    ['mua cụm vòi nước', {}, [['cum voi nuoc', null]]],
    ['mua bộ xả bồn rửa chén G03-12AB', { buildingCode: '12AB', roomName: 'G03' }, [['xa bon rua chen', null]]],
    ['mua 5 bộ nhấn xả bồn cầu', { buildingName: 'Kho Văn Phòng Chung' }, [['nhan xa bon cau', 5]]],
    ['mua T Cầu + băng keo lụa', {}, [['t cau', null], ['bang keo lua', null]]],
    ['bộ vòi sen', {}, [['voi sen', null]]],
    ['mua ổ điện L05-12AB', { buildingCode: '12AB', roomName: 'L05' }, [['o dien', null]]],
    ['mua đệm cao su gắn cửa', {}, [['dem cao su gan cua', null]]],
    ['mua remote máy lạnh 401-403XY', { buildingCode: '403XY', roomName: '401' }, [['remote may lanh', null]]],
    ['Mua đầu vòi xịt toilet 302-44CD', { buildingCode: '44CD', roomName: '302' }, [['dau voi xit toilet', null]]],
    ['mua ống cấp xả bếp + vòi bếp + bùi nhùi sắt chà nồi', {}, [['ong cap xa bep', null], ['voi bep', null], ['bui nhui sat cha noi', null]]],
    ['mua vòi xịt + sen', {}, [['voi xit', null], ['sen', null]]],
    ['dụng cụ vệ sinh vòi hoa sen - mua vật tư nước', {}, [['dung cu ve sinh voi hoa sen', null]]],
    ['vòi bếp dài - mua vật tư nước', {}, [['voi bep dai', null]]],
    ['mua cụm củ sen lạnh 204-405XY', { buildingCode: '405XY', roomName: '204' }, [['cum cu sen lanh', null]]],
    ['đèn bán nguyệt', {}, [['den ban nguyet', null]]],
    ['mua vòi nước bồn rửa mặt 102-405XY', { buildingCode: '405XY', roomName: '102' }, [['voi nuoc bon rua mat', null]]],
    ['vòi sen nóng lạnh', {}, [['voi sen nong lanh', null]]],
    ['mua ống xả máy giặt 401-331EF', { buildingCode: '331EF', roomName: '401' }, [['ong xa may giat', null]]],
    ['mua tắc kê và ốc vít để gắn camera nhà 224KL - mua ốc vít', { buildingCode: '224KL' }, [['tac ke', null], ['oc vit', null]]],
    ['mua hộp gắn camera nhà 224KL - 5 cái - mua ốc vít', { buildingCode: '224KL' }, [['gan camera', 5]]],
    ['mua cụm củ sen + đầu nối + băng keo lụa', {}, [['cum cu sen', null], ['dau noi', null], ['bang keo lua', null]]],
    ['mua máy giặt 417MN', { buildingCode: '417MN' }, [['may giat', null]]],
    ['mua bình xịt côn trùng', {}, [['binh xit con trung', null]]],
    ['bóng đèn', {}, [['bong den', null]]],
    ['bóng đèn toilet', {}, [['bong den toilet', null]]],
    ['chai silicon', {}, [['silicon', null]]],
    // Phiếu con của phiếu tổng: phần sau « - mua …» cuối cùng là tên phiếu tổng.
    ['mua hộp gắn camera nhà 224KL - 5 cái - mua ốc vít và hộp gắn camera nhà 224KL', { buildingCode: '224KL' }, [['gan camera', 5]]],
    ['mua tắc kê và ốc vít để gắn camera nhà 224KL - mua ốc vít và hộp gắn camera nhà 224KL', { buildingCode: '224KL' }, [['tac ke', null], ['oc vit', null]]],
    // Tên phiếu tổng gộp hai phòng: chỉ lấy món gắn đúng phòng của phiếu này.
    ['mua bộ xả bồn rửa mặt 302-331EF và mua quạt treo tường 103-12AB - Mua đồ điện nước', { buildingCode: '331EF', roomName: '302' }, [['xa bon rua mat', null]]],
    ['mua bộ xả bồn rửa mặt 302-331EF và mua quạt treo tường 103-12AB - Mua đồ điện nước', { buildingCode: '12AB', roomName: '103' }, [['quat treo tuong', null]]],
    // Không món nào gắn đúng chỗ thì giữ hết, không trả danh sách rỗng.
    ['mua bộ xả bồn rửa mặt 302-331EF và mua quạt treo tường 103-12AB', { buildingCode: '417MN', roomName: '501' }, [['xa bon rua mat', null], ['quat treo tuong', null]]],
    // Món không ghi chỗ thì luôn giữ.
    ['mua bộ xả bồn rửa mặt 302-331EF và mua quạt treo tường', { buildingCode: '331EF', roomName: '302' }, [['xa bon rua mat', null], ['quat treo tuong', null]]],
    // Số lượng viết bằng chữ, x10, đứng cuối.
    ['mua hai bộ xả bồn cầu', {}, [['xa bon cau', 2]]],
    ['vòi rửa chén x10', {}, [['voi rua chen', 10]]],
    ['2 cuộn băng keo lụa', {}, [['bang keo lua', 2]]],
    ['mua bóng đèn 3 cái', {}, [['bong den', 3]]],
    // Xuống dòng cũng là dấu tách món.
    ['vòi bếp\ncủ sen\nnối ống gắn cùng với củ sen', {}, [['voi bep', null], ['cu sen', null], ['noi ong gan cung voi cu sen', null]]],
    ['mua vật tư bóng đèn, quả cầu, kềm cắt cáp - Mua đồ điện nước', {}, [['bong den', null], ['qua cau', null], ['kem cat cap', null]]],
    ['mua bóng đèn cho phòng 302 nhà 331EF', { buildingCode: '331EF', roomName: '302' }, [['bong den', null]]],
    ['bộ vòi xịt toilet PARIS 4 - 95GH', { buildingCode: '95GH', roomName: 'PARIS 4' }, [['voi xit toilet', null]]],
    // Dữ liệu thật: mã toà là chuỗi nhiều bí danh, tên phiếu lại ghi theo TÊN toà, chữ thường, có khi có « nhà ».
    ['mua cụm củ sen lạnh 204-405xy', { buildingCode: '405, 40', buildingName: '405XY', roomName: null }, [['cum cu sen lanh', null]]],
    ['mua ổ điện L05-1392kl', { buildingCode: '1392kl, KL, 1392', buildingName: '1392KL', roomName: 'L05' }, [['o dien', null]]],
    ['mua đồng hồ điện - 304-512gh - mua vật tư điện nhà 512gh', { buildingCode: '512', buildingName: '512GH', roomName: '304' }, [['dong ho dien', null]]],
    ['mua 5 bộ nhấn xả bồn cầu', { buildingCode: 'Chung, VP', buildingName: 'Kho Văn Phòng Chung' }, [['nhan xa bon cau', 5]]],
    ['mua bộ xả bồn rửa mặt 302-331ef và mua quạt treo tường 103-1392kl - Mua đồ điện nước', { buildingCode: '1392kl, KL, 1392', buildingName: '1392KL', roomName: '103' }, [['quat treo tuong', null]]],
    ['mua silicon và súng silicon để sửa vách toilet 406-1392kl', { buildingCode: '1392kl, KL, 1392', buildingName: '1392KL', roomName: '406' }, [['silicon', null], ['sung silicon', null]]],
    ['mua bóng đèn hành lang nhà 403XY', { buildingCode: '403', buildingName: '403XY' }, [['bong den hanh lang', null]]],
    ['mua bình nước 65', { buildingCode: '65', buildingName: '65GH' }, [['binh nuoc 65', null]]],
  ];
  it.each(ca)('%s %j', (title, place, mong) => {
    expect(tach(title, place)).toEqual(mong.map(([ten, so]) => [goc(ten), so]));
  });

  it('kích cỡ và cỡ dây không thành số lượng, không thành món riêng', () => {
    const den = splitVoucherTitle('mua đèn bán nguyệt, 60cm');
    expect(den).toHaveLength(1);
    expect(den[0]).toMatchObject({ quantity: null });
    expect(foldMaterialText(den[0]?.text)).toMatch(/^den ban nguyet/);
    const day = splitVoucherTitle('mua đồng hồ điện và dây điện 4.0 - 304-512GH - mua vật tư điện', { buildingCode: '512GH', roomName: '304' });
    expect(day.map(part => part.quantity)).toEqual([null, null]);
    expect(foldMaterialText(day[0]?.text)).toBe('dong ho dien');
    expect(foldMaterialText(day[1]?.text)).toMatch(/^day dien/);
    expect(splitVoucherTitle('ống nước phi 27')).toEqual([expect.objectContaining({ quantity: null })]);
  });

  it('một bộ combo là một món, số bên trong không phải số lượng mua', () => {
    const may = splitVoucherTitle('máy bắn vít combo 2 cây 1 pin 1 sạc');
    expect(may).toHaveLength(1);
    expect(may[0]?.quantity === null || may[0]?.quantity === 1).toBe(true);
  });

  it('«vật tư điện để gắn CB…» vẫn còn một món để người xem lại', () => {
    const cb = splitVoucherTitle('mua vật tư điện để gắn CB máy bơm hầm 512GH - mua vật tư điện', { buildingCode: '512GH' });
    expect(cb).toHaveLength(1);
    expect(cb[0]?.quantity).toBeNull();
    expect(cb[0]?.text.trim().length).toBeGreaterThan(3);
  });

  it('tên trống hoặc chỉ có chữ mua thì không bịa món', () => {
    for (const title of ['', '   ', 'mua', 'Mua ']) expect(splitVoucherTitle(title)).toEqual([]);
  });

  it('không để sót mã toà, mã phòng, chữ nối trong tên món', () => {
    for (const [title, place] of ca) for (const part of splitVoucherTitle(title, { typeNames: ['Mua đồ điện nước'], ...place })) {
      expect(foldMaterialText(part.text)).not.toMatch(/(^| )(mua|nha|phong|toa|cho|tai|o)$|\b\d{2,3}(ab|xy|cd|ef|gh|kl|mn)\b|^(mua|va|-)( |$)|[-+,;]$/);
    }
  });
});

describe('so món với danh mục', () => {
  const chon = (text: string, aliases = duLieu().aliases) => matchMaterial(text, { materials: DANH_MUC, aliases });

  it.each([
    ['bộ xả bồn rửa chén', 'xa-chen'], ['BO XA BON RUA CHEN', 'xa-chen'], ['bộ xả bồn rửa mặt', 'xa-mat'],
    ['nhấn xả bồn cầu', 'nhan-xa'], ['bộ nhấn xả bồn cầu', 'nhan-xa'], ['T Cầu', 't-cau'],
    ['cụm củ sen lạnh', 'sen-lanh'], ['cụm củ sen nóng lạnh', 'sen-nong'], ['cụm vòi củ sen nóng lạnh', 'sen-nong'],
    ['đèn bán nguyệt 60cm', 'ban-nguyet'], ['bóng đèn', 'bong-den'], ['ổ điện', 'o-cam'], ['đầu vòi xịt toilet', 'dau-xit'],
    ['bộ vòi xịt toilet', 'bo-xit'], ['dây điện 4.0', 'day-dien'], ['quạt treo tường', 'quat'], ['ấm siêu tốc', 'am'],
    ['băng keo lụa', 'bang-keo'], ['đồng hồ điện', 'dong-ho'], ['vòi rửa chén', 'rua-chen'], ['vòi rửa mặt', 'rua-mat'],
    ['vòi nước rửa mặt', 'rua-mat'], ['bát sen', 'bat-sen'],
  ])('«%s» là món %s', (text, id) => {
    const match = chon(text);
    expect(match.material_id).toBe(id);
    expect(match.score).toBeGreaterThanOrEqual(0.7);
    expect(match.others).not.toContain(id);
  });

  it('chỉ khác chữ đơn vị hay khoảng trắng thì coi như trùng tên', () => {
    for (const [text, id] of [['nhấn xả bồn cầu', 'nhan-xa'], ['Cụm vòi củ sen nóng lạnh', 'sen-nong'], ['xả bồn rửa mặt', 'xa-mat']]) {
      expect(chon(text ?? ''), text).toMatchObject({ material_id: id, kind: 'exact' });
    }
  });

  it.each([
    ['vòi nước bồn rửa', ['rua-chen', 'rua-mat']],
    ['bộ xả', ['xa-chen', 'xa-mat']],
  ])('«%s» còn mơ hồ: không chọn, đưa các món gần nhất vào others (mã vật tư)', (text, gan) => {
    const match = chon(text);
    expect(match).toMatchObject({ material_id: null, kind: 'none' });
    expect(match.others).toEqual(expect.arrayContaining(gan));
    expect(match.others.length).toBeLessThanOrEqual(3);
  });

  it('không bao giờ đổi sang món khác công dụng', () => {
    const cam: Array<[string, string[]]> = [
      ['vòi rửa mặt', ['rua-chen', 'xa-mat']], ['cụm củ sen lạnh', ['sen-nong']], ['cụm củ sen nóng lạnh', ['sen-lanh']],
      ['vòi sen nóng lạnh', ['sen-lanh', 'bat-sen', 'day-sen']], ['vòi xịt toilet', ['dau-xit']], ['đèn bán nguyệt', ['bong-den']],
      ['ống xả máy giặt', ['ong-cap', 'xa-chen', 'xa-mat']], ['bình xịt côn trùng', ['bo-xit', 'dau-xit']],
      ['máy giặt', DANH_MUC.map(m => m.id)], ['remote máy lạnh', DANH_MUC.map(m => m.id)], ['vòi bếp dài', ['rua-mat', 'bat-sen']],
      ['bộ xả bồn cầu', ['xa-chen', 'xa-mat']], ['đồng hồ nước', ['dong-ho']], ['dây sen', ['bat-sen', 'day-dien']],
      ['bếp từ', ['bep-hn']], ['thẻ từ', ['bep-tu', 'acquy']], ['silicon', DANH_MUC.map(m => m.id)],
    ];
    for (const [text, khong] of cam) expect(khong, text).not.toContain(chon(text).material_id);
  });

  it('món lạ hẳn thì others rỗng, để màn hình đề nghị tạo món mới', () => {
    for (const text of ['máy giặt', 'silicon', 'kềm cắt cáp']) expect(chon(text)).toMatchObject({ material_id: null, kind: 'none', others: [] });
  });

  it('tên đã học đứng trước, và không trỏ về món đã xoá', () => {
    const aliases = [{ alias_norm: 'voi xit', material_id: 'bo-xit', hits: 2 }, { alias_norm: 'cum voi nuoc', material_id: 'da-xoa', hits: 9 }];
    expect(chon('  Vòi   XỊT ', aliases)).toMatchObject({ material_id: 'bo-xit', kind: 'alias', score: 1 });
    expect(chon('cụm vòi nước', aliases).material_id).not.toBe('da-xoa');
    expect(chon('cụm vòi nước', aliases).kind).not.toBe('alias');
  });

  it('hai món trùng hệt tên thì không tự chọn', () => {
    const doi = [...DANH_MUC, { ...DANH_MUC[0]!, id: 'acquy-2' }];
    const match = matchMaterial('acquy cửa vân tay', { materials: doi, aliases: [] });
    expect(match.material_id).toBeNull();
    expect(match.others).toEqual(expect.arrayContaining(['acquy', 'acquy-2']));
  });

  it('ô tìm: không dấu, theo từng chữ, trống thì xếp theo tên', () => {
    expect(searchMaterials('sen', DANH_MUC).map(m => m.id)).toEqual(expect.arrayContaining(['day-sen', 'bat-sen', 'sen-lanh', 'sen-nong']));
    expect(searchMaterials('rua chen', DANH_MUC).map(m => m.id).sort()).toEqual(['rua-chen', 'xa-chen']);
    expect(searchMaterials('voi chen', DANH_MUC)[0]?.id).toBe('rua-chen');
    expect(searchMaterials('khong co mon nay', DANH_MUC)).toEqual([]);
    expect(searchMaterials('', DANH_MUC, 100)).toHaveLength(DANH_MUC.length);
    expect(searchMaterials('', DANH_MUC, 5)).toHaveLength(5);
  });
});
