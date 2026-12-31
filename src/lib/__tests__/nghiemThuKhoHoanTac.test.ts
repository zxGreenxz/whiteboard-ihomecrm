// Nghiệm thu máy chủ kho vật tư: có người hạ số của việc bằng tay rồi hoàn tác, gỡ, lưu lại phiếu nhập; số «ghi tay» trên màn hình; xoá sạch dữ liệu thử.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MON, MayChu, NGUOI, dongNhap, moMayChu, type Dong, type KetQua } from './mayChuKhoVatTuThat';

let m: MayChu;
beforeAll(async () => { m = await moMayChu(); }, 120_000);
afterAll(async () => { await m?.db.close(); });

const duoc = <T,>(r: KetQua<T>): T => {
  if (r.loi) throw new Error(`bị từ chối: ${r.loi.code} ${r.loi.message}`);
  return r.kq as T;
};
const choViec = (job_id: string, quantity: number) => ({ target: 'JOB', job_id, quantity });
const xa = (quantity: number, use: Dong | null, gia = 80_000) => dongNhap({ quantity, line_total: quantity * gia, use });
const cua = async (viec: string, mon: string = MON.xa) => (await m.daDung(viec))[mon] ?? 0;
const viecVaTon = async (viec: string) => [await cua(viec), await m.ton(MON.xa)];
const giaCua = async (viec: string) => Number((await m.mot<{ g: string | null }>(
  'SELECT round(sum(i.quantity * i.unit_cost_at_usage) / sum(i.quantity), 2) AS g FROM public.material_usages u JOIN public.material_usage_items i ON i.usage_id = u.id WHERE u.job_id = $1', [viec])).g);

/** Một phiếu chi đã nhập kho, và cách xem, lưu lại, gỡ nó. */
async function nhapKho(dong: Dong[], nguoi: string = NGUOI.chu) {
  const phieu = await m.phieu({ total_amount: dong.reduce((s, d) => s + Number(d.line_total), 0) });
  const ma = String(duoc(await m.nhap(nguoi, await m.loiGoiNhap(phieu, dong))).purchase_id);
  const xem = async () => (duoc(await m.hop(NGUOI.chu, { phieu: [phieu] })).vouchers as Dong[])[0]!;
  const dongLuu = async () => ((await xem()).receipt as Dong).lines as Dong[];
  return {
    phieu,
    xem,
    dongLuu,
    dung: async () => (await dongLuu()).map((d) => d.used_quantity),
    luu: async (moi: Dong[]) => duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, moi, { expected_purchase_id: ma }))),
    /** Mở phiếu ra rồi bấm lưu, không sửa gì: gửi đúng những số màn hình đang thấy. */
    luuYNguyen: async () => duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, (await dongLuu()).map((d) => dongNhap({
      material_id: d.material_id, quantity: d.quantity, line_total: d.line_total,
      use: Number(d.used_quantity) > 0 ? { target: d.used_at_place ? 'PLACE' : 'JOB', job_id: d.used_job_id, quantity: d.used_quantity } : null,
    })), { expected_purchase_id: ma }))),
    go: async () => duoc(await m.go(NGUOI.chu, phieu, ma)),
  };
}

type Bo = Array<[string, number]>;
const CACH_GHI: Record<string, (viec: string, bo: Bo) => Promise<unknown>> = {
  'khung «Vật tư đã dùng»': async (viec, bo) => duoc(await m.traLoiViec(NGUOI.chu, { job_id: viec, lines: bo.map(([material_id, quantity]) => ({ material_id, quantity })), receive: [] })),
  // Như trang cũ: ghi cả bộ của việc, đơn giá là giá bình quân của kho lúc đó.
  'màn sửa vật tư cũ': async (viec, bo) => {
    const gia = new Map((await m.dong<{ id: string; g: string }>('SELECT id, avg_unit_cost AS g FROM public.materials')).map((d) => [d.id, Number(d.g)]));
    duoc(await m.nhu(NGUOI.chu, 'SELECT public.save_job_material_usage_v1($1, $2, NULL, $3::jsonb)', [
      viec, '2027-01-06', JSON.stringify(bo.map(([material_id, quantity]) => ({ material_id, quantity, unit_cost_at_usage: gia.get(material_id) })))]));
  },
};
const ghiTay = CACH_GHI['màn sửa vật tư cũ']!;

describe('Có người hạ số của việc bằng tay', () => {
  describe.each(Object.keys(CACH_GHI))('ở %s', (ten) => {
    const ghi = CACH_GHI[ten]!;

    it('nhập phiếu thứ hai rồi bấm «Hoàn tác» ngay: việc và tồn về đúng như trước', () => m.ca(async () => {
      const viec = await m.viec();
      await nhapKho([xa(3, choViec(viec, 3))]);
      await ghi(viec, [[MON.xa, 1]]);
      const truoc = await viecVaTon(viec);
      const hai = await nhapKho([xa(2, choViec(viec, 2))]);
      expect(await viecVaTon(viec)).toEqual([3, 2]);
      await hai.go();
      expect(await viecVaTon(viec)).toEqual(truoc);
    }));

    it.each([['việc còn món khác', true], ['việc chỉ có món này', false]])('bỏ hẳn món rồi ghi tay lại, %s: gỡ phiếu không lấy mất phần ghi tay', (_ten, conMonKhac) => m.ca(async () => {
      const viec = await m.viec();
      const p = await nhapKho([xa(2, choViec(viec, 2))]);
      const khac: Bo = conMonKhac ? [[MON.sen, 1]] : [];
      await (conMonKhac ? ghi : ghiTay)(viec, khac);
      await ghi(viec, [...khac, [MON.xa, 2]]);
      await p.go();
      expect(await viecVaTon(viec)).toEqual([2, -2]);
    }));

    it('mở phiếu nhập ra thấy số đã hạ; lưu lại y nguyên thì giữ, gỡ thì trả đúng phần còn lại', () => m.ca(async () => {
      const viec = await m.viec();
      const p = await nhapKho([xa(3, choViec(viec, 3))]);
      await ghi(viec, [[MON.xa, 1]]);
      expect((await p.dongLuu())[0]).toMatchObject({ quantity: 3, used_quantity: 1, used_job_id: viec });
      await p.luuYNguyen();
      expect(await viecVaTon(viec)).toEqual([1, 2]);
      await p.go();
      expect(await viecVaTon(viec)).toEqual([0, 0]);
    }));
  });

  it('hai phiếu cùng món cho một việc: trừ vào phiếu mua trước, phiếu mua sau giữ trước; hết phần thì phiếu hiện là cất kho', () => m.ca(async () => {
    const viec = await m.viec();
    const mot = await nhapKho([xa(3, choViec(viec, 3))]);
    const hai = await nhapKho([xa(2, choViec(viec, 2))]);
    await ghiTay(viec, [[MON.xa, 3]]);
    expect([await mot.dung(), await hai.dung()]).toEqual([[1], [2]]);
    await ghiTay(viec, [[MON.xa, 2]]);
    expect([await mot.dung(), await hai.dung()]).toEqual([[0], [2]]);
    expect((await mot.dongLuu())[0]).toMatchObject({ used_job_id: null, used_job_title: null, used_at_place: false });
    await mot.luuYNguyen(); await hai.luuYNguyen();
    expect(await viecVaTon(viec)).toEqual([2, 3]);
    await mot.go();
    expect(await viecVaTon(viec)).toEqual([2, 0]);
    await hai.go();
    expect(await viecVaTon(viec)).toEqual([0, 0]);
  }));

  it('phần ghi tay có trước phiếu nhập được giữ trước: gỡ phiếu thì việc còn đúng phần đó', () => m.ca(async () => {
    const viec = await m.viec();
    await ghiTay(viec, [[MON.xa, 1]]);
    const p = await nhapKho([xa(3, choViec(viec, 3))]);
    await ghiTay(viec, [[MON.xa, 2]]);
    await p.go();
    expect(await viecVaTon(viec)).toEqual([1, -1]);
  }));

  it('một phiếu có hai dòng cùng món cho một việc: tổng phần dùng của phiếu không vượt số của việc', () => m.ca(async () => {
    const viec = await m.viec();
    await ghiTay(viec, [[MON.xa, 2]]);
    const p = await nhapKho([xa(2, choViec(viec, 2)), xa(2, choViec(viec, 2))]);
    expect(await cua(viec)).toBe(4);
    await ghiTay(viec, [[MON.xa, 3]]);
    expect(await p.dung()).toEqual([2, 1]);
    await p.luuYNguyen();
    expect(await cua(viec)).toBe(3);
    await p.go();
    expect(await viecVaTon(viec)).toEqual([2, -2]);
  }));

  it('nâng số, hoặc sửa việc khác, món khác, thì phần của phiếu nhập giữ nguyên', () => m.ca(async () => {
    const [viec, viecKhac] = [await m.viec(), await m.viec()];
    const p = await nhapKho([xa(2, choViec(viec, 2)), dongNhap({ material_id: MON.sen, quantity: 1, line_total: 1000, use: choViec(viec, 1) }), xa(1, choViec(viecKhac, 1)), xa(1, { target: 'PLACE', quantity: 1 })]);
    await ghiTay(viec, [[MON.xa, 5], [MON.sen, 1]]);
    await ghiTay(viecKhac, [[MON.xa, 1], [MON.sen, 4]]);
    expect(await p.dung()).toEqual([2, 1, 1, 1]);
    await ghiTay(viec, [[MON.xa, 1], [MON.sen, 1]]);
    expect(await p.dung()).toEqual([1, 1, 1, 1]);
  }));

  it('số không đổi, hoặc món mà việc đã bỏ từ trước: lưu lại không ghi lên dòng phiếu nhập, để nhiều người cùng lưu không khoá chéo nhau', () => m.ca(async () => {
    const viec = await m.viec();
    await nhapKho([xa(2, choViec(viec, 2)), dongNhap({ material_id: MON.sen, quantity: 3, line_total: 3000, use: choViec(viec, 3) })]);
    const noiLuu = () => m.dong('SELECT id, ctid::text AS cho FROM public.material_purchase_items ORDER BY id');
    const luc = [await noiLuu()];
    for (let lan = 0; lan < 2; lan += 1) { await ghiTay(viec, [[MON.sen, 2]]); luc.push(await noiLuu()); }
    expect(luc[1]).not.toEqual(luc[0]);
    expect(luc[2]).toEqual(luc[1]);
  }));

  it('hàm ghi vật tư của màn cũ giữ nguyên thuộc tính, quyền gọi và kết quả trả về', async () => {
    const goc = await moMayChu({ dungMigration: false });
    const doc = (may: MayChu) => may.mot(`SELECT concat_ws('|', prosecdef, proconfig::text, provolatile, proparallel, prolang, prorettype, proisstrict, proargnames::text, pg_get_function_arguments(oid),
      (SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(proacl) a)) AS dau FROM pg_proc WHERE oid = 'public.save_job_material_usage_v1(uuid,date,text,jsonb)'::regprocedure`);
    const chay = (may: MayChu) => may.ca(async () => {
      const viec = await may.viec(); const ra: unknown[] = [];
      const goi = (nguoi: string, bo: Bo) => may.nhu<{ r: Dong }>(nguoi, 'SELECT public.save_job_material_usage_v1($1, $2, $3, $4::jsonb) AS r', [viec, '2027-01-06', 'ghi chú', JSON.stringify(bo.map(([material_id, quantity]) => ({ material_id, quantity, unit_cost_at_usage: 5 })))]);
      for (const [nguoi, bo] of [[NGUOI.chu, []], [NGUOI.chiThem, [[MON.xa, 2], [MON.sen, 1]]], [NGUOI.chiThem, [[MON.xa, 1]]], [NGUOI.chiXem, [[MON.xa, 1]]], [NGUOI.quanLy, [[MON.sen, 3]]], [NGUOI.chu, []]] as Array<[string, Bo]>) {
        const { kq, loi } = await goi(nguoi, bo); const r = kq?.[0]?.r;
        ra.push(loi ?? { khoa: Object.keys(r!).sort(), xoa: r!.removed, coDau: r!.usage !== null, dong: (r!.items as Dong[]).map((d) => [Object.keys(d).sort(), d.material_id, d.quantity, d.unit_cost_at_usage]) });
        ra.push([await may.daDung(viec), await may.ton(MON.xa)]);
      }
      return ra;
    });
    expect(await doc(m)).toEqual(await doc(goc));
    expect(await chay(m)).toEqual(await chay(goc));
    await goc.db.close();
  }, 120_000);
});

describe('Số «ghi tay» mà bảng Nhập kho hiện', () => {
  const VIEC: Record<string, (viec: string) => Promise<Array<Awaited<ReturnType<typeof nhapKho>>>>> = {
    'nhập 2 rồi ghi tay thành 5': async (v) => { const p = await nhapKho([xa(4, choViec(v, 2))]); await ghiTay(v, [[MON.xa, 5]]); return [p]; },
    'ghi tay 5 trước, phiếu 2 không cộng gì': async (v) => { await ghiTay(v, [[MON.xa, 5]]); return [await nhapKho([xa(4, choViec(v, 2))])]; },
    'ghi tay 1, phiếu cần 3': async (v) => { await ghiTay(v, [[MON.xa, 1]]); return [await nhapKho([xa(4, choViec(v, 3))])]; },
    'ghi tay 1, hai phiếu 3 và 2': async (v) => { await ghiTay(v, [[MON.xa, 1]]); return [await nhapKho([xa(4, choViec(v, 3))]), await nhapKho([xa(4, choViec(v, 2))])]; },
    'phiếu 3 bị hạ còn 1': async (v) => { const p = await nhapKho([xa(4, choViec(v, 3))]); await ghiTay(v, [[MON.xa, 1]]); return [p]; },
  };

  it.each(Object.keys(VIEC))('%s: đổi số dùng trên phiếu thì máy chủ trừ đúng như câu báo', (ten) => m.ca(async () => {
    const viec = await m.viec();
    const cacPhieu = await VIEC[ten]!(viec);
    for (const p of cacPhieu) for (const can of [1, 2, 3, 4]) {
      await m.db.exec('SAVEPOINT thu');
      const used = ((await p.xem()).jobs as Dong[]).find((j) => j.id === viec)!.used as Dong[];
      const manual = Number(used.find((u) => u.material_id === MON.xa)!.manual_quantity);
      await p.luu([xa(4, choViec(viec, can))]);
      const cong = Number((await p.dongLuu())[0]!.used_added);
      expect(cong, `cần ${can}, màn hình nói đã ghi tay ${manual}`).toBe(Math.max(can - manual, 0));
      await m.db.exec('ROLLBACK TO SAVEPOINT thu; RELEASE SAVEPOINT thu');
    }
  }));
});

describe('Giá vốn của phần đã dùng', () => {
  it('ghi tay bằng màn cũ nên cả dòng mang giá bình quân: gỡ phiếu rẻ thì phần còn lại không thành đắt hơn mọi lần mua', () => m.ca(async () => {
    const viec = await m.viec();
    await nhapKho([xa(9, null, 15_000)]);
    const re = await nhapKho([xa(9, choViec(viec, 9), 5_000)]);
    await ghiTay(viec, [[MON.xa, 10]]);
    expect(await giaCua(viec)).toBe(10_000);
    await re.go();
    expect([await cua(viec), await giaCua(viec)]).toEqual([1, 10_000]);
  }));

  it('người chỉ có quyền thêm nhập kho nên việc có hai dòng cùng món: gỡ phiếu thì mọi dòng còn lại mang giá cũ', () => m.ca(async () => {
    const viec = await m.viec();
    await m.xuat(viec, [[MON.xa, 3, 50_000]]);
    const p = await nhapKho([xa(5, choViec(viec, 5), 10_000)], NGUOI.chiThem);
    const gia = async () => (await m.dong<{ g: string }>('SELECT i.unit_cost_at_usage AS g FROM public.material_usage_items i JOIN public.material_usages u ON u.id = i.usage_id WHERE u.job_id = $1', [viec])).map((d) => Number(d.g));
    expect(await gia()).toHaveLength(2);
    await p.go();
    expect(await cua(viec)).toBe(3);
    for (const g of await gia()) expect(Math.abs(g - 50_000)).toBeLessThanOrEqual(1);
  }));

  it('phiếu có hai dòng cùng món khác giá, một dòng dùng cho việc, một dòng cất kho: lưu lại y nguyên năm lần giá không trôi, gỡ thì về giá cũ', () => m.ca(async () => {
    const viec = await m.viec();
    await m.xuat(viec, [[MON.xa, 1, 50_000]]);
    const p = await nhapKho([xa(2, choViec(viec, 2), 10_000), xa(1, null, 100_000)]);
    const dau = await giaCua(viec);
    for (let lan = 1; lan <= 5; lan += 1) {
      await p.luuYNguyen();
      expect(Math.abs(await giaCua(viec) - dau), `sau ${lan} lần lưu lại`).toBeLessThanOrEqual(1);
    }
    await p.go();
    expect(await cua(viec)).toBe(1);
    expect(Math.abs(await giaCua(viec) - 50_000)).toBeLessThanOrEqual(1);
  }));

  it('đơn giá ở phiếu xuất đã bị sửa thấp hẳn: gỡ phiếu thì phần còn lại giữ giá đang ghi, không ra số âm', () => m.ca(async () => {
    const viec = await m.viec();
    await m.xuat(viec, [[MON.xa, 1, 50_000]]);
    const p = await nhapKho([xa(2, choViec(viec, 2))]);
    await m.db.query('UPDATE public.material_usage_items i SET unit_cost_at_usage = 10 FROM public.material_usages u WHERE u.id = i.usage_id AND u.job_id = $1', [viec]);
    await p.go();
    expect([await cua(viec), await giaCua(viec)]).toEqual([1, 10]);
  }));
});

describe('Xoá sạch dữ liệu của công ty thử', () => {
  // demo_reset() trên database bật cờ này rồi xoá việc trước, phiếu nhập sau, phiếu xuất sau cùng.
  const xoaHet = async () => {
    await m.db.exec(`DELETE FROM public.income_expenses WHERE user_id = '${NGUOI.chu}'; DELETE FROM public.jobs WHERE user_id = '${NGUOI.chu}'`);
    await m.db.exec(`DELETE FROM public.material_purchases WHERE user_id = '${NGUOI.chu}'; DELETE FROM public.material_usages WHERE user_id = '${NGUOI.chu}'`);
  };

  it('có cờ của hàm xoá dữ liệu thử thì xoá được phiếu nhập đã dùng ngay', () => m.ca(async () => {
    await nhapKho([xa(2, choViec(await m.viec(), 1)), xa(1, { target: 'PLACE', quantity: 1 })]);
    await m.db.exec("SELECT set_config('app_private.demo_reset', 'on', true)");
    await xoaHet();
    expect([await m.dong('SELECT id FROM public.material_purchases'), await m.dong('SELECT id FROM public.material_usages'), await m.ton(MON.xa)]).toEqual([[], [], 0]);
  }));

  it.each([['chưa đặt', null], ['để trống', ''], ['đã tắt', 'off']])('cờ %s thì vẫn chặn', (_ten, co) => m.ca(async () => {
    await nhapKho([xa(1, { target: 'PLACE', quantity: 1 })]);
    if (co !== null) await m.dong("SELECT set_config('app_private.demo_reset', $1, true)", [co]);
    await expect(xoaHet()).rejects.toThrow(/Gỡ khỏi kho/);
  }));
});

describe('Chuỗi ngẫu nhiên', () => {
  const nguon = (hat: number) => () => {
    hat = (hat + 0x6D2B79F5) | 0;
    let t = Math.imul(hat ^ (hat >>> 15), 1 | hat);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it.each([1259, 1629, 1481, 1074])('chuỗi số %i: hoàn tác ngay thì về như cũ, lưu lại y nguyên thì số và giá đứng yên, phần dùng của các phiếu không vượt số của việc', (hat) => m.ca(async () => {
    const r = nguon(hat); const so = (n: number) => Math.floor(r() * n);
    const viec = [await m.viec(), await m.viec()]; const mon = [MON.xa, MON.sen]; const nhatKy: string[] = [];
    let phieu: Array<Awaited<ReturnType<typeof nhapKho>>> = [];
    const dongMoi = () => Array.from({ length: 1 + so(3) }, () => {
      const quantity = 1 + so(5); const gia = [10_000, 20_000, 50_000, 100_000][so(4)]!;
      const use = [null, { target: 'PLACE', quantity: 1 + so(quantity) }, choViec(viec[so(2)]!, 1 + so(quantity)), choViec(viec[so(2)]!, quantity)][so(4)]!;
      return dongNhap({ material_id: mon[so(2)], quantity, line_total: quantity * gia, use });
    });
    const anh = async () => {
      const dong = await m.dong<{ k: string; so: string; gia: string }>(`SELECT concat(COALESCE(u.job_id, u.id), ':', i.material_id) AS k, sum(i.quantity) AS so, sum(i.quantity * i.unit_cost_at_usage) / sum(i.quantity) AS gia
        FROM public.material_usages u JOIN public.material_usage_items i ON i.usage_id = u.id GROUP BY 1`);
      return new Map(dong.map((d) => [d.k, { so: Number(d.so), gia: Number(d.gia) }]));
    };
    const soCua = (a: Awaited<ReturnType<typeof anh>>) => [...a].map(([k, v]) => `${k}=${v.so}`).sort();
    const thu = async (viecThu: () => Promise<void>) => {
      await m.db.exec('SAVEPOINT thu'); await viecThu(); await m.db.exec('ROLLBACK TO SAVEPOINT thu; RELEASE SAVEPOINT thu');
    };

    for (let buoc = 0; buoc < 30; buoc += 1) {
      const kieu = so(10); const truoc = await anh(); const ngu = () => `bước ${buoc}, sau: ${nhatKy.slice(-6).join(' → ')}`;
      if (kieu < 4 && phieu.length < 4) {
        const p = await nhapKho(dongMoi(), [NGUOI.chu, NGUOI.quanLy, NGUOI.chiThem][so(3)]); phieu.push(p); nhatKy.push(`nhập ${phieu.length}`);
        await thu(async () => { await p.go(); expect(soCua(await anh()), `${ngu()}, hoàn tác ngay`).toEqual(soCua(truoc)); });
      } else if (kieu < 5 && phieu.length) {
        const p = phieu[so(phieu.length)]!; const moi = dongMoi();
        await m.dong('UPDATE public.income_expenses SET total_amount = $2 WHERE id = $1', [p.phieu, moi.reduce((s, d) => s + Number(d.line_total), 0)]);
        await p.luu(moi); nhatKy.push(`sửa ${phieu.indexOf(p) + 1}`);
      } else if (kieu < 6 && phieu.length) {
        const p = phieu[so(phieu.length)]!; await p.go(); phieu = phieu.filter((x) => x !== p); nhatKy.push('gỡ');
      } else {
        const v = viec[so(2)]!; const bo = mon.map((x): [string, number] => [x, so(7)]).filter(([, n]) => n > 0);
        await ghiTay(v, bo); nhatKy.push(`tay ${viec.indexOf(v) + 1} ${bo.map(([, n]) => n).join('/')}`);
      }
      const sau = await anh();
      const vuot = await m.dong(`SELECT pi.used_usage_id FROM public.material_purchase_items pi WHERE pi.used_usage_id IS NOT NULL GROUP BY pi.used_usage_id, pi.material_id
        HAVING sum(pi.used_quantity) > (SELECT COALESCE(sum(i.quantity), 0) FROM public.material_usage_items i WHERE i.usage_id = pi.used_usage_id AND i.material_id = pi.material_id)`);
      expect(vuot, `${ngu()}, phần dùng vượt số của việc`).toEqual([]);
      for (const [k, v] of sau) expect(v.gia, `${ngu()}, giá của ${k} cao hơn mọi lần mua`).toBeLessThanOrEqual(100_003);
      if (phieu.length) await thu(async () => {
        const p = phieu[so(phieu.length)]!;
        await p.luuYNguyen(); const lan1 = await anh();
        expect(soCua(lan1), `${ngu()}, lưu lại y nguyên`).toEqual(soCua(sau));
        for (let lan = 0; lan < 2; lan += 1) await p.luuYNguyen();
        const lan3 = await anh();
        expect(soCua(lan3), `${ngu()}, lưu lại y nguyên ba lần`).toEqual(soCua(sau));
        for (const [k, v] of lan1) expect(Math.abs(lan3.get(k)!.gia - v.gia), `${ngu()}, giá của ${k}`).toBeLessThanOrEqual(3);
      });
    }
  }), 180_000);
});
