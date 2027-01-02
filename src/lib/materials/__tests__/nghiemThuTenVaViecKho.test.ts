// Các kiểu tên thật hay gặp mà vòng 2 còn hiểu sai. Mã toà, người đều bịa.
import { describe, expect, it } from 'vitest';
import { suggestJobMaterials } from '@/lib/materials/jobSuggest';
import { matchMaterial } from '@/lib/materials/match';
import { buildReceiptDraft } from '@/lib/materials/receiptDraft';
import { foldMaterialText, splitVoucherTitle, type TitlePlace } from '@/lib/materials/text';
import type { JobMaterialHistory } from '@/types/materialFlow';
import { banDocAi, DANH_MUC, dongAi, duLieu, phieu, viec, viecCu } from './mauKhoVatTu';

const OC_NAP = { ...DANH_MUC[0]!, id: 'oc-nap', name: 'ốc nắp bồn cầu - mẫu 12AB và 34CD', last_unit_price: 16_500, on_hand: 1 };
const DU = [...DANH_MUC, OC_NAP];
const goc = (text: string) => foldMaterialText(text).replace(/^(bo|cai|chiec|cuon|cay|goi|hop|chai|mon) /, '');
const tach = (title: string, place: TitlePlace = {}) =>
  splitVoucherTitle(title, { typeNames: ['Mua đồ điện nước'], ...place }).map(part => [goc(part.text), part.quantity]);

describe('tách tên phiếu: kiểu gõ thật', () => {
  const ca: Array<[string, TitlePlace, Array<[string, number | null]>]> = [
    ['mua 5 bóng đèn', {}, [['bong den', 5]]],
    ['mua 8 bóng âm trần lớn', {}, [['bong am tran lon', 8]]],
    ['mua hai cụm củ sen + 1 đèn led', {}, [['cum cu sen', 2], ['den led', 1]]],
    ['mua hai bình xịt gián', {}, [['binh xit gian', 2]]],
    ['mua 4 bộ ống xả bếp', {}, [['ong xa bep', 4]]],
    ['mua 2 nẹp 3 phân', {}, [['nep 3 phan', 2]]],
    ['mua cụm ổ điện hai nút', {}, [['cum o dien hai nut', null]]],
    ['mua quạt treo tường - 2 cái', {}, [['quat treo tuong', 2]]],
    ['đặt quạt treo tường', {}, [['quat treo tuong', null]]],
    ['mua thêm 1 bóng đèn hành lang (bị thiếu)', {}, [['bong den hanh lang', 1]]],
    ['mua them 1 bong den hanh lang', {}, [['bong den hanh lang', 1]]],
    ['mua vật liệu chống thấm - bình foam - silicon 44CD', { buildingCode: '44CD' }, [['vat lieu chong tham', null], ['binh foam', null], ['silicon', null]]],
    ['mua bóng đèn toilet văn phòng', {}, [['bong den toilet van phong', null]]],
    ['mua ổ điện và tắc kê để gắn camera khu nhận hàng', {}, [['o dien', null], ['tac ke', null]]],
    ['mua bóng đèn cho Mb-512gh và kệ kính 403-331ef - Mua đồ điện nước', { buildingCode: '512', buildingName: '512GH' }, [['bong den', null]]],
    ['mua bóng đèn cho Mb-512gh và kệ kính 403-331ef - Mua đồ điện nước', { buildingCode: '331EF', roomName: '403' }, [['ke kinh', null]]],
  ];
  it.each(ca)('%s %j', (title, place, mong) => {
    expect(tach(title, place)).toEqual(mong);
  });

  it('mét là đơn vị; «thay …» ở đầu không phải tên món; đơn giá ghi kèm không lọt vào tên món', () => {
    const day = splitVoucherTitle('mua 5m dây 8 chấm');
    expect(day).toEqual([expect.objectContaining({ quantity: 5 })]);
    expect(foldMaterialText(day[0]?.text)).toMatch(/^day\b/);
    expect(foldMaterialText(splitVoucherTitle('thay bóng đèn led toilet loại tốt')[0]?.text)).toMatch(/^bong den led/);
    const tran = splitVoucherTitle('mua 10 bóng đèn âm trần nhà xe 1 bóng 55k 10 bóng 550k');
    expect(tran).toHaveLength(1);
    expect(tran[0]?.quantity).toBe(10);
    expect(foldMaterialText(tran[0]?.text)).toMatch(/^bong den am tran/);
    expect(foldMaterialText(tran[0]?.text)).not.toMatch(/\d+k/);
  });

  it('chữ quá chung thì không phải tên món', () => {
    for (const title of ['mua vật tư', 'mua đồ', 'mua đồ điện nước', 'Mua đồ nước']) expect(splitVoucherTitle(title), title).toEqual([]);
  });

  it('không bao giờ làm vỡ chữ: mọi chữ trong tên món đều là chữ có trong tên phiếu', () => {
    const tens = [
      ...ca.map(([title]) => title), 'mua dư 5 bóng đèn phòng xài', 'mua ổ cắm ở phòng xông hơi', 'mua dây rút cố định đèn nhà xe 15MN',
      'mua bóng đèn cho G00 - 2 bóng đèn 120cm và 60cm', 'mua kệ x2 cho xưởng', 'mua áo mưa toà ánh sáng',
    ];
    for (const title of tens) {
      const co = new Set(foldMaterialText(title).split(/[^a-z0-9.]+/));
      for (const part of splitVoucherTitle(title, { buildingCode: '15MN, 15', roomName: 'G00' })) {
        for (const chu of foldMaterialText(part.text).split(/[^a-z0-9.]+/).filter(Boolean)) expect(co.has(chu), `${title}: «${chu}»`).toBe(true);
      }
    }
  });
});

describe('so món: cùng nghĩa, khác chữ', () => {
  const chon = (text: string) => matchMaterial(text, { materials: DU, aliases: [] });

  it.each([
    ['ốc nắp bồn cầu', 'oc-nap'], ['vòi lavabo', 'rua-mat'], ['cầu dao', 'cb'], ['bình ắc quy cửa vân tay', 'acquy'],
    ['ống cấp nước bếp', 'ong-cap'], ['5 bóng đèn', 'bong-den'],
  ])('«%s» là món %s', (text, id) => {
    expect(chon(text).material_id).toBe(id);
  });

  it.each([
    ['nắp bồn cầu', 'oc-nap'], ['tủ bếp', 'bep-tu'], ['chuôi đèn cửa vân tay', 'acquy'], ['ống nối T cầu', 't-cau'], ['dây cáp điện thoại', 'day-dien'],
  ])('«%s» KHÔNG phải món %s: khác danh từ chính, hoặc khác dấu', (text, id) => {
    expect(chon(text).material_id).not.toBe(id);
  });
});

describe('phiếu không ghi tên món', () => {
  it('tên người, tên cửa hàng không thành vật tư mới; để người dùng chọn', () => {
    for (const name of ['NGUYEN VAN AN', 'ABC Official Store', 'CTY TNHH DIEN NUOC MOT HAI BA']) {
      const draft = buildReceiptDraft(phieu({ name }), duLieu(), null);
      expect(draft.suggested, name).toBe('review');
      for (const line of draft.lines) expect(line.new_material, name).toBeNull();
    }
    const coAnh = buildReceiptDraft(phieu({ name: 'ABC Official Store' }), duLieu(), banDocAi({
      doc_kind: 'shopee_order', delivery: 'arrived', document_total: 80_000,
      lines: [dongAi({ text: 'Dây sen inox', source: 'image', material_id: 'day-sen', quantity: 2, line_total: 80_000 })],
    }));
    expect(coAnh.lines.map(line => [line.material_id, line.quantity, line.line_total])).toEqual([['day-sen', 2, 80_000]]);
  });

  it('tiền công, tiền cà phê, phí: gợi ý «Không phải vật tư»', () => {
    for (const name of ['tiền công thợ điện', 'tiền cf cho anh thợ', 'phí vận chuyển tủ']) {
      expect(buildReceiptDraft(phieu({ name }), duLieu(), null).suggested, name).toBe('skip');
    }
  });
});

describe('gợi ý cho việc: không kéo nhầm', () => {
  const cu = (title: string, so: number, ...items: string[]): JobMaterialHistory[] => Array.from({ length: so }, () => viecCu(title, items));
  const goiY = (title: string, job_history: JobMaterialHistory[] = []) => suggestJobMaterials(viec({ title }), [], duLieu({ materials: DU, job_history }));
  const tich = (title: string, job_history: JobMaterialHistory[] = []) => goiY(title, job_history).items.filter(item => item.checked).map(item => item.material_id).sort();

  it('tên việc ghi trọn tên món thì tích món đó, dù nhiều việc gần giống dùng món khác', () => {
    const lichSu = [...cu('sửa vòi nước bồn rửa chén', 5, 'rua-chen'), ...cu('sửa vòi bồn rửa chén', 3, 'rua-chen'), ...cu('sửa vòi nước bồn rửa mặt', 6, 'rua-mat')];
    expect(tich('sửa thay bộ xả bồn rửa chén', lichSu)).toEqual(['xa-chen']);
    expect(tich('sửa hư bộ xả bồn rửa mặt', lichSu)).toEqual(['xa-mat']);
    expect(tich('làm thẻ từ cửa vân tay phòng G04 và L02')).toEqual(['the-tu']);
    expect(tich('sửa bình ắc quy cửa vân tay')).toEqual(['acquy']);
  });

  it('đúng tên việc cũ và lần nào cũng dùng một món thì tích món đó', () => {
    expect(tich('sửa nắp bồn cầu', [...cu('sửa nắp bồn cầu', 3, 'oc-nap'), ...cu('sửa bồn cầu bị nghẹt', 4)])).toEqual(['oc-nap']);
  });

  it('chỉ trùng một chữ, hoặc thêm chữ đổi nghĩa, thì không tích', () => {
    const sen = [...cu('sửa cụm củ sen lạnh', 4, 'sen-lanh'), ...cu('sửa vòi nóng lạnh rỉ nước', 3, 'sen-nong')];
    expect(tich('sửa khiêng tủ lạnh với a Tư', sen)).toEqual([]);
    expect(tich('sửa máy lạnh chảy nước', sen)).toEqual([]);
    expect(tich('sửa giá đỡ vòi xịt toilet', cu('sửa vòi xịt toilet', 6, 'day-sen'))).toEqual([]);
    expect(tich('sửa bộ ống xả vòi bếp', cu('sửa vòi bếp', 4, 'voi-bep'))).toEqual([]);
    expect(tich('sửa kệ kính bồn rửa mặt bị bể', cu('sửa vòi nước bồn rửa mặt', 6, 'rua-mat'))).toEqual([]);
    expect(tich('sửa bồn rửa mặt bị xệ', cu('sửa vòi nước bồn rửa mặt', 6, 'rua-mat'))).toEqual([]);
  });

  it('việc cũ chia đôi thì không tích cả hai', () => {
    expect(tich('sửa cụm vòi sen', [...cu('sửa cụm vòi sen', 1, 'sen-lanh'), ...cu('sửa cụm vòi sen', 1, 'day-sen')]).length).toBeLessThanOrEqual(1);
  });

  it('việc gồm hai chuyện thì mỗi chuyện tra riêng', () => {
    const lichSu = cu('sửa vòi xịt toilet', 5, 'day-sen');
    expect(tich('sửa cửa tủ bị kẹt và vòi xịt toilet hư', lichSu)).toEqual(['day-sen']);
    expect(tich('sửa vòi xịt toilet, thay T cầu', lichSu)).toEqual(['day-sen', 't-cau']);
  });

  it('khác dấu là khác món: «tủ bếp» không gợi «Bếp TỪ»; gõ không dấu thì vẫn hiểu', () => {
    expect(goiY('sửa cửa tủ bếp hư bản lề').items.map(item => item.material_id)).not.toContain('bep-tu');
    expect(tich('sua thay day sen')).toEqual(['day-sen']);
  });

  it('danh sách gọn: tối đa 3 món chưa tích ngoài phiếu chi', () => {
    const lichSu = [...cu('sửa bồn cầu bị chảy nước', 1, 't-cau', 'ong-cap', 'day-sen'), ...cu('sửa bồn cầu', 1, 'nhan-xa', 'oc-nap')];
    for (const title of ['sửa bồn cầu bị chảy nước', 'sửa vòi nước', 'sửa đồ nước toilet']) {
      expect(goiY(title, lichSu).items.filter(item => !item.checked).length, title).toBeLessThanOrEqual(3);
    }
  });
});
