// Nghiệm thu máy chủ kho vật tư: lưu lại, sửa, gỡ phiếu nhập khi số của công việc đã bị người khác đổi; giá vốn; tab cũ; màn cũ.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CTY, CTY_KHAC, MON, MayChu, NGUOI, PHONG, TOA, dongNhap, maMoi, moMayChu, type Dong, type KetQua,
} from './mayChuKhoVatTuThat';

let m: MayChu;
beforeAll(async () => { m = await moMayChu(); }, 120_000);
afterAll(async () => { await m?.db.close(); });

const duoc = <T,>(r: KetQua<T>): T => {
  if (r.loi) throw new Error(`bị từ chối: ${r.loi.code} ${r.loi.message}`);
  return r.kq as T;
};
const biTuChoi = async (fn: () => Promise<KetQua<unknown>>, code: string, cau?: RegExp) => {
  const truoc = await m.dauKho();
  const { loi } = await fn();
  expect(loi, 'phải bị từ chối').toBeDefined();
  expect(loi?.code).toBe(code);
  if (cau) expect(loi?.message).toMatch(cau);
  expect(await m.dauKho(), 'bị từ chối thì kho không đổi').toBe(truoc);
};
const choViec = (job_id: string, quantity: number) => ({ target: 'JOB', job_id, quantity });
const taiCho = (quantity: number) => ({ target: 'PLACE', quantity });

/** Một phiếu chi đã nhập kho, và cách lưu lại, gỡ nó. */
async function nhapKho(dong: Dong[], nguoi: string = NGUOI.chu) {
  const phieu = await m.phieu({ total_amount: dong.reduce((s, d) => s + Number(d.line_total), 0) });
  let ma = String(duoc(await m.nhap(nguoi, await m.loiGoiNhap(phieu, dong))).purchase_id);
  return {
    phieu,
    ma: () => ma,
    luu: async (moi: Dong[], ai: string = nguoi, them: Dong = {}) => {
      ma = String(duoc(await m.nhap(ai, await m.loiGoiNhap(phieu, moi, { expected_purchase_id: ma, ...them }))).purchase_id);
    },
    go: async () => duoc(await m.go(NGUOI.chu, phieu, ma)),
  };
}
const xa = (quantity: number, use: Dong | null, line_total = quantity * 80_000) => dongNhap({ quantity, line_total, use });
const ghiTay = async (viec: string, so: number, mon: string = MON.xa) => {
  duoc(await m.traLoiViec(NGUOI.chu, { job_id: viec, lines: [{ material_id: mon, quantity: so }], receive: [] }));
};
const cua = async (viec: string, mon: string = MON.xa) => (await m.daDung(viec))[mon] ?? 0;
const giaCua = async (viec: string) => Number((await m.mot<{ g: string | null }>(
  'SELECT round(sum(i.quantity * i.unit_cost_at_usage) / sum(i.quantity), 2) AS g FROM public.material_usages u JOIN public.material_usage_items i ON i.usage_id = u.id WHERE u.job_id = $1', [viec])).g);

describe('Phần dùng ngay khi số của việc đã đổi từ lúc nhập', () => {
  it('ghi tay thêm sau khi nhập, lưu lại phiếu y nguyên thì phần ghi tay không mất', () => m.ca(async () => {
    const viec = await m.viec();
    const p = await nhapKho([xa(2, choViec(viec, 2))]);
    await ghiTay(viec, 5);
    await p.luu([xa(2, choViec(viec, 2))]);
    expect([await cua(viec), await m.ton(MON.xa)]).toEqual([5, -3]);
    await p.luu([xa(2, choViec(viec, 2))]);
    expect(await cua(viec)).toBe(5);
  }));

  it('phiếu trước không cộng gì được gỡ, lưu lại phiếu sau không đổi số của việc', () => m.ca(async () => {
    const viec = await m.viec();
    await ghiTay(viec, 2);
    const mot = await nhapKho([xa(2, choViec(viec, 2))]);
    const hai = await nhapKho([xa(2, choViec(viec, 2))]);
    expect([await cua(viec), await m.ton(MON.xa)]).toEqual([4, 0]);
    await mot.go();
    expect([await cua(viec), await m.ton(MON.xa)]).toEqual([4, -2]);
    await hai.luu([xa(2, choViec(viec, 2))]);
    expect([await cua(viec), await m.ton(MON.xa)]).toEqual([4, -2]);
  }));

  it('có người hạ số của việc, gỡ phiếu này không lấy mất phần của phiếu khác', () => m.ca(async () => {
    const viec = await m.viec();
    const mot = await nhapKho([xa(3, choViec(viec, 3))]);
    await ghiTay(viec, 1);
    const hai = await nhapKho([xa(2, choViec(viec, 2))]);
    expect(await cua(viec)).toBe(3);
    await hai.luu([xa(2, choViec(viec, 2))]);
    expect(await cua(viec)).toBe(3);
    await mot.go();
    expect([await cua(viec), await m.ton(MON.xa)]).toEqual([2, 0]);
  }));

  it('có người hạ số của việc, giảm số dùng trên phiếu này cũng không lấy mất phần của phiếu khác', () => m.ca(async () => {
    const viec = await m.viec();
    await ghiTay(viec, 1);
    const mot = await nhapKho([xa(3, choViec(viec, 3))]);
    await nhapKho([xa(2, choViec(viec, 2))]);
    expect(await cua(viec)).toBe(5);
    await ghiTay(viec, 3);
    await mot.luu([xa(3, choViec(viec, 2))]);
    expect([await cua(viec), await m.ton(MON.xa)]).toEqual([4, 1]);
  }));

  it('đã ghi tay dư, tăng số dùng trên phiếu mà chưa vượt số ghi tay thì không cộng thêm', () => m.ca(async () => {
    const viec = await m.viec();
    await ghiTay(viec, 5);
    const p = await nhapKho([xa(4, choViec(viec, 2))]);
    await p.luu([xa(4, choViec(viec, 4))]);
    expect([await cua(viec), await m.ton(MON.xa)]).toEqual([5, -1]);
    await p.luu([xa(4, null)]);
    expect(await cua(viec)).toBe(5);
  }));

  it('gỡ phiếu khi việc còn ít hơn phần phiếu đã cộng: về 0, không âm', () => m.ca(async () => {
    const viec = await m.viec();
    const p = await nhapKho([xa(2, choViec(viec, 2))]);
    await ghiTay(viec, 1);
    expect((await p.go()).usage_removed).toBe(1);
    expect([await cua(viec), await m.ton(MON.xa)]).toEqual([0, 0]);
  }));

  it('chuyển phần dùng sang việc khác: việc cũ trả đúng phần của phiếu, việc mới nhận đủ', () => m.ca(async () => {
    const [cu, moi] = [await m.viec(), await m.viec()];
    const p = await nhapKho([xa(3, choViec(cu, 2))]);
    await ghiTay(cu, 3);
    await p.luu([xa(3, choViec(moi, 3))]);
    expect([await cua(cu), await cua(moi), await m.ton(MON.xa)]).toEqual([1, 3, -1]);
  }));
});

/* Phép tính đối chiếu, viết riêng cho bài kiểm: một món của một việc, qua nhiều phiếu nhập và ghi tay. */
interface Phan { dung: number; cong: number }
const TRONG: Phan = { dung: 0, cong: 0 };
function luat(R: number, cu: Phan, khac: Phan, moi: number): { R: number; cong: number } {
  const giu = Math.min(cu.cong, Math.max(moi - (cu.dung - cu.cong), 0));
  const con = R - Math.min(R, cu.cong, Math.max(R - khac.cong, giu));
  const du = Math.max(con - khac.dung, 0);
  const tay = cu.cong > 0 ? Math.min(du, cu.dung - cu.cong) : du;
  const cong = Math.max(moi - tay, 0);
  return { R: con + cong, cong };
}
const ngauNhien = (hat: number) => () => {
  hat = (hat + 0x6D2B79F5) | 0;
  let t = Math.imul(hat ^ (hat >>> 15), 1 | hat);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe('Nhập, sửa, gỡ và ghi tay xen nhau', () => {
  it.each([11, 22, 33])('chuỗi ngẫu nhiên số %i: số của việc, phần của từng phiếu và tồn kho luôn khớp phép tính', (hat) => m.ca(async () => {
    const r = ngauNhien(hat); const so = (n: number) => Math.floor(r() * n);
    const viec = [await m.viec(), await m.viec()]; const mon = [MON.xa, MON.sen];
    let dauTien = await m.dauTienVaViec();
    const ghi = new Map<string, number>(); // «việc:món» → số đang ghi
    const phieu: Array<{ id: string; ma: string; dong: Dong[]; phan: Map<string, Phan> }> = [];
    const khoa = (v: string, x: string) => `${v}:${x}`;
    const nhatKy: string[] = [];

    const dongMoi = (): Dong[] => Array.from({ length: 1 + so(2) }, () => {
      const quantity = 1 + so(4);
      const dung = [null, taiCho(1 + so(quantity)), choViec(viec[so(2)]!, 1 + so(quantity)), choViec(viec[so(2)]!, quantity)][so(4)]!;
      return dongNhap({ material_id: mon[so(2)], quantity, line_total: 60_000, use: dung });
    });
    const canDung = (dong: Dong[]) => {
      const can = new Map<string, number>();
      for (const d of dong) {
        const use = d.use as { target: string; job_id?: string; quantity: number } | null;
        if (use?.target === 'JOB') can.set(khoa(use.job_id!, String(d.material_id)), (can.get(khoa(use.job_id!, String(d.material_id))) ?? 0) + use.quantity);
      }
      return can;
    };
    const apDung = (p: { phan: Map<string, Phan> }, dong: Dong[]) => {
      const can = canDung(dong);
      const sau = new Map<string, Phan>();
      for (const k of new Set([...can.keys(), ...p.phan.keys()])) {
        const khac = phieu.filter((x) => x !== p).map((x) => x.phan.get(k) ?? TRONG)
          .reduce((a, b) => ({ dung: a.dung + b.dung, cong: a.cong + b.cong }), TRONG);
        const moi = can.get(k) ?? 0;
        const kq = luat(ghi.get(k) ?? 0, p.phan.get(k) ?? TRONG, khac, moi);
        ghi.set(k, kq.R);
        if (moi) sau.set(k, { dung: moi, cong: kq.cong });
      }
      p.phan = sau;
    };

    // Số của việc bị hạ: phiếu mua sau giữ phần của mình trước, phiếu mua trước bị cắt, cắt phần cộng thêm trước phần ghi tay.
    const haPhan = (k: string) => {
      let con = ghi.get(k) ?? 0;
      for (const p of [...phieu].reverse()) {
        const phan = p.phan.get(k);
        if (!phan) continue;
        const cat = phan.dung - Math.min(phan.dung, con);
        con = Math.max(con - phan.dung, 0);
        p.phan.set(k, { dung: phan.dung - cat, cong: Math.max(phan.cong - cat, 0) });
      }
    };

    for (let luot = 0; luot < 90; luot += 1) {
      const kieu = so(10);
      if (kieu < 3 && phieu.length < 4) {
        const dong = dongMoi();
        expect(await m.dauTienVaViec(), 'không đụng bảng tiền và bảng việc').toBe(dauTien);
        const id = await m.phieu({ total_amount: dong.length * 60_000 });
        dauTien = await m.dauTienVaViec();
        const p = { id, ma: '', dong, phan: new Map<string, Phan>() };
        p.ma = String(duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(id, dong))).purchase_id);
        phieu.push(p); apDung(p, dong); nhatKy.push(`nhập ${phieu.length}`);
      } else if (kieu < 6 && phieu.length) {
        const p = phieu[so(phieu.length)]!;
        const dong = so(2) ? p.dong : dongMoi().slice(0, 1).concat(p.dong.slice(1));
        p.ma = String(duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(p.id, dong.map((d) => ({ ...d, line_total: (p.dong.length * 60_000) / dong.length })), { expected_purchase_id: p.ma }))).purchase_id);
        apDung(p, dong); p.dong = dong; nhatKy.push(`sửa ${phieu.indexOf(p) + 1}`);
      } else if (kieu === 6 && phieu.length) {
        const [p] = phieu.splice(so(phieu.length), 1);
        duoc(await m.go(NGUOI.chu, p!.id, p!.ma));
        phieu.push(p!); apDung(p!, []); phieu.pop(); nhatKy.push('gỡ');
      } else {
        const v = viec[so(2)]!; const bo = mon.map((x) => ({ material_id: x, quantity: so(6), unit_cost_at_usage: 0 })).filter((x) => x.quantity > 0);
        // Như trang cũ: ghi cả bộ của việc; bộ rỗng thì gỡ luôn đầu phiếu xuất, các phiếu nhập không còn phần nào ở đó.
        duoc(await m.nhu(NGUOI.chu, 'SELECT public.save_job_material_usage_v1($1, $2, NULL, $3::jsonb)', [v, '2027-01-06', JSON.stringify(bo)]));
        for (const x of mon) ghi.set(khoa(v, x), bo.find((y) => y.material_id === x)?.quantity ?? 0);
        if (!bo.length) for (const p of phieu) for (const x of mon) p.phan.delete(khoa(v, x));
        for (const x of mon) haPhan(khoa(v, x));
        nhatKy.push(`tay ${viec.indexOf(v) + 1}`);
      }

      const ngu = `sau: ${nhatKy.slice(-6).join(' → ')}`;
      for (const v of viec) for (const x of mon) expect(await cua(v, x), `${ngu}, việc ${viec.indexOf(v) + 1}`).toBe(ghi.get(khoa(v, x)) ?? 0);
      const cong = await m.dong<{ income_expense_id: string; k: string; c: string }>(`SELECT mp.income_expense_id, u.job_id || ':' || pi.material_id AS k, sum(pi.used_added) AS c
        FROM public.material_purchase_items pi JOIN public.material_purchases mp ON mp.id = pi.purchase_id JOIN public.material_usages u ON u.id = pi.used_usage_id AND u.job_id IS NOT NULL GROUP BY 1, 2`);
      const mongDoi = phieu.flatMap((p) => [...p.phan].map(([k, v]) => `${p.id} ${k} ${v.cong}`)).sort();
      expect(cong.map((d) => `${d.income_expense_id} ${d.k} ${Number(d.c)}`).sort(), ngu).toEqual(mongDoi);
      for (const x of mon) {
        const taiPhong = phieu.flatMap((p) => p.dong).filter((d) => d.material_id === x && (d.use as Dong | null)?.target === 'PLACE').reduce((s, d) => s + Number((d.use as Dong).quantity), 0);
        const mua = phieu.flatMap((p) => p.dong).filter((d) => d.material_id === x).reduce((s, d) => s + Number(d.quantity), 0);
        const dung = viec.reduce((s, v) => s + (ghi.get(khoa(v, x)) ?? 0), 0);
        expect(await m.ton(x), `${ngu}, tồn`).toBe(mua - taiPhong - dung);
      }
    }
    expect(await m.dauTienVaViec(), 'không đụng bảng tiền và bảng việc').toBe(dauTien);
  }), 120_000);
});

describe('Đầu phiếu xuất', () => {
  it('sửa phiếu nhập giữ nguyên đầu phiếu xuất của việc: mã, ngày, ghi chú', () => m.ca(async () => {
    const viec = await m.viec();
    const p = await nhapKho([xa(2, choViec(viec, 2))]);
    await m.dong("UPDATE public.material_usages SET notes = 'thợ dặn', usage_date = '2027-01-09' WHERE job_id = $1", [viec]);
    const dau = () => m.mot('SELECT id, code, usage_date::text, notes FROM public.material_usages WHERE job_id = $1', [viec]);
    const truoc = await dau();
    await p.luu([xa(2, choViec(viec, 1))]);
    expect(await dau()).toEqual(truoc);
  }));

  it('dùng tại phòng: sửa nhiều lần vẫn một đầu phiếu, kể cả người không có quyền xoá; ngày theo ngày mua', () => m.ca(async () => {
    const p = await nhapKho([xa(2, taiCho(2))]);
    const dau = () => m.dong('SELECT id, usage_date::text AS ngay, building_id FROM public.material_usages');
    const [truoc] = await dau();
    await p.luu([xa(2, taiCho(1))], NGUOI.quanLy);
    await p.luu([xa(2, taiCho(2))], NGUOI.quanLy, { purchase_date: '2027-01-08' });
    expect(await dau()).toEqual([{ id: truoc!.id, ngay: '2027-01-08', building_id: TOA.ab }]);
    expect(await m.ton(MON.xa)).toBe(0);
    await p.luu([xa(2, null)]);
    expect([await dau(), await m.ton(MON.xa)]).toEqual([[], 2]);
  }));

  it('hai phiếu chi trùng mã, hoặc cùng chưa có mã: mỗi phiếu một đầu phiếu xuất riêng, không đè phòng của nhau', async () => {
    for (const maPhieu of ['PC-TRUNG', null]) {
      await m.ca(async () => {
        for (const room_id of [PHONG.g03, PHONG.g04]) {
          const phieu = await m.phieu({ room_id });
          await m.dong('UPDATE public.income_expenses SET code = $2 WHERE id = $1', [phieu, maPhieu]);
          duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [xa(1, taiCho(1))])));
        }
        expect(await m.dong('SELECT room_id FROM public.material_usages ORDER BY room_id')).toEqual([{ room_id: PHONG.g03 }, { room_id: PHONG.g04 }]);
      });
    }
  });

  it('phiếu chuyển hết phần dùng sang việc khác thì đầu phiếu rỗng của việc cũ được dọn', () => m.ca(async () => {
    const [cu, moi] = [await m.viec(), await m.viec()];
    const p = await nhapKho([xa(1, choViec(cu, 1))]);
    await p.luu([xa(1, choViec(moi, 1))]);
    expect(await m.dong('SELECT job_id FROM public.material_usages')).toEqual([{ job_id: moi }]);
  }));
});

describe('Trang cũ còn mở', () => {
  const xoa = (nguoi: string, ma: string) => m.nhu(nguoi, 'DELETE FROM public.material_purchases WHERE id = $1 RETURNING id', [ma]);

  it('xoá thẳng phiếu nhập đã trừ cho việc hoặc cho phòng thì bị chặn, nói rõ phải làm gì', () => m.ca(async () => {
    const viec = await m.viec();
    const [mot, hai] = [await nhapKho([xa(2, choViec(viec, 1))]), await nhapKho([xa(2, taiCho(1))])];
    for (const p of [mot, hai]) {
      await biTuChoi(() => xoa(NGUOI.chu, p.ma()), '23514', /Gỡ khỏi kho/);
      await biTuChoi(() => m.nhu(NGUOI.quanLy, 'DELETE FROM public.material_purchase_items WHERE purchase_id = $1 RETURNING id', [p.ma()]), '23514', /Gỡ khỏi kho/);
    }
    await mot.go(); await hai.go();
    expect([await cua(viec), await m.ton(MON.xa)]).toEqual([0, 0]);
  }));

  it('phiếu nhập chưa trừ gì cho ai, và phiếu nhập kiểu cũ, vẫn xoá được', () => m.ca(async () => {
    const viec = await m.viec();
    await ghiTay(viec, 1);
    const [cat, daCo] = [await nhapKho([xa(2, null)]), await nhapKho([xa(1, choViec(viec, 1))])];
    const cu = maMoi();
    await m.dong("INSERT INTO public.material_purchases (id, user_id, purchase_date, organization_id) VALUES ($1, $2, '2027-01-02', $3)", [cu, NGUOI.chu, CTY]);
    await m.dong('INSERT INTO public.material_purchase_items (purchase_id, material_id, quantity, unit_price, organization_id) VALUES ($1, $2, 4, 1000, $3)', [cu, MON.xa, CTY]);
    for (const ma of [cat.ma(), daCo.ma(), cu]) expect(duoc(await xoa(NGUOI.chu, ma))).toHaveLength(1);
    expect([await cua(viec), await m.ton(MON.xa)]).toEqual([1, -1]);
  }));
});

describe('Màn đang giữ số cũ', () => {
  const traLoi = (viec: string, lines: Dong[], expected_used?: Dong[] | null, receive: Dong[] = []) => m.traLoiViec(NGUOI.chu, {
    job_id: viec, lines, receive, ...(expected_used === undefined ? {} : { expected_used }),
  });
  const mon = (quantity: number, material_id: string = MON.xa) => ({ material_id, quantity });

  it('người khác vừa ghi khác đi thì từ chối, không đè, không nhập kho dở', () => m.ca(async () => {
    const [viec, phieu] = [await m.viec(), await m.phieu()];
    await ghiTay(viec, 2, MON.sen);
    const nhap = await m.loiGoiNhap(phieu, [xa(1, choViec(viec, 1))]);
    await biTuChoi(() => traLoi(viec, [mon(1)], [], [nhap]), '23505', /vừa được người khác ghi/);
    await biTuChoi(() => traLoi(viec, [mon(1)], [mon(1, MON.sen)]), '23505', /vừa được người khác ghi/);
    await biTuChoi(() => traLoi(viec, [mon(1)], [mon(2, MON.sen), mon(1, MON.oCam)]), '23505', /vừa được người khác ghi/);
  }));

  it('số trên màn còn đúng thì ghi bình thường, không gửi kèm thì như trước', () => m.ca(async () => {
    const viec = await m.viec();
    duoc(await traLoi(viec, [mon(1)], []));
    duoc(await traLoi(viec, [mon(3)], [mon(1)]));
    expect(await cua(viec)).toBe(3);
    duoc(await traLoi(viec, [mon(4)]));
    expect(await cua(viec)).toBe(4);
  }));

  it('giữ khoá của công ty và của việc trước khi so, cả khi bộ vật tư không đổi', () => m.ca(async () => {
    const viec = await m.viec();
    await m.xuat(viec, [[MON.xa, 1, 0]]);
    await ghiTay(viec, 1);
    expect(await m.dangGiuKhoa(`material_flow_write_v1:${CTY}`)).toBe(true);
    expect(await m.dangGiuKhoa(`save_job_material_usage_v1:${viec}`)).toBe(true);
  }));

  it('bấm lại sau khi mất phản hồi: trả kết quả bình thường, không ghi đôi', () => m.ca(async () => {
    const [viec, phieu] = [await m.viec(), await m.phieu()];
    const moi = dongNhap({ material_id: null, new_material: { name: 'Van khoá nước', unit: 'cái', category_id: null }, use: choViec(viec, 1) });
    const nhap = await m.loiGoiNhap(phieu, [moi]);
    const lan1 = duoc(await traLoi(viec, [mon(2)], [], [nhap]));
    const dau = await m.dauKho();
    const lan2 = duoc(await traLoi(viec, [mon(2)], [], [nhap]));
    expect(lan2.lines).toEqual(lan1.lines);
    expect(await m.dauKho()).toBe(dau);
  }));
});

describe('Giá vốn của phần đã dùng', () => {
  it('cộng thêm vào món đã có giá thì ra giá bình quân, lưu lại nhiều lần không trôi, gỡ thì về giá cũ', () => m.ca(async () => {
    const viec = await m.viec();
    await m.xuat(viec, [[MON.xa, 1, 50_000]]);
    const dong = [xa(3, choViec(viec, 3))];
    const p = await nhapKho(dong);
    expect([await cua(viec), await giaCua(viec)]).toEqual([3, 70_000]);
    for (let i = 0; i < 5; i += 1) await p.luu(dong);
    expect(Math.abs(await giaCua(viec) - 70_000)).toBeLessThanOrEqual(1);
    await p.go();
    expect(await cua(viec)).toBe(1);
    expect(Math.abs(await giaCua(viec) - 50_000)).toBeLessThanOrEqual(1);
  }));

  it('giá cũ chưa biết thì lấy giá mua; đổi giá trên phiếu thì tính lại từ giá gốc', () => m.ca(async () => {
    const [chuaBiet, coGia] = [await m.viec(), await m.viec()];
    await m.xuat(chuaBiet, [[MON.xa, 1, 0]]);
    await nhapKho([xa(2, choViec(chuaBiet, 2))]);
    expect(await giaCua(chuaBiet)).toBe(80_000);
    await m.xuat(coGia, [[MON.xa, 1, 50_000]]);
    const p = await nhapKho([xa(3, choViec(coGia, 3), 240_000)]);
    await p.luu([xa(4, choViec(coGia, 3), 240_000)]);
    expect(Math.abs(await giaCua(coGia) - (50_000 + 2 * 60_000) / 3)).toBeLessThanOrEqual(1);
  }));

  it('sửa số của việc bằng tay: phần cũ giữ giá, phần thêm lấy giá bình quân của kho', () => m.ca(async () => {
    const viec = await m.viec();
    await m.xuat(viec, [[MON.xa, 2, 40_000]]);
    await nhapKho([xa(10, null, 900_000)]);
    await ghiTay(viec, 3);
    expect(Math.abs(await giaCua(viec) - (2 * 40_000 + 90_000) / 3)).toBeLessThanOrEqual(1);
    const gia = await giaCua(viec);
    await ghiTay(viec, 1);
    expect(Math.abs(await giaCua(viec) - gia)).toBeLessThanOrEqual(1);
  }));

  it('phần cũ ghi lúc kho chưa có giá: sửa số thì cả dòng lấy giá bình quân của kho', () => m.ca(async () => {
    const viec = await m.viec();
    await m.xuat(viec, [[MON.xa, 1, 0]]);
    await nhapKho([xa(10, null, 900_000)]);
    await ghiTay(viec, 2);
    expect(await giaCua(viec)).toBe(90_000);
  }));
});

describe('Tính lại tồn', () => {
  it('khoá dòng vật tư trước khi đọc tổng, giữ nguyên thuộc tính và quyền của hàm đang chạy', async () => {
    const goc = await moMayChu({ dungMigration: false });
    const doc = (may: MayChu) => may.mot<{ than: string; dau: string }>(`SELECT prosrc AS than, concat_ws('|', prosecdef, proconfig::text, provolatile, proparallel, prolang, prorettype,
      (SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(proacl) a)) AS dau FROM pg_proc WHERE oid = 'public.recompute_material_stock(uuid)'::regprocedure`);
    const [cu, moi] = [await doc(goc), await doc(m)];
    await goc.db.close();
    expect(moi.dau).toBe(cu.dau);
    // NO KEY: dòng nhập, dòng xuất trỏ tới món này đang giữ KEY SHARE; đòi FOR UPDATE thì hai người nhập cùng món khoá chéo nhau.
    const khoa = moi.than.search(/FROM\s+(public\.)?materials[\s\S]{0,80}FOR NO KEY UPDATE/i);
    expect(khoa, 'có khoá dòng').toBeGreaterThan(-1);
    expect(khoa, 'khoá đứng trước phép cộng').toBeLessThan(moi.than.search(/material_purchase_items/i));
  }, 120_000);
});

describe('Dữ liệu lạ', () => {
  it('ảnh của phiếu chi không phải danh sách thì coi như không có ảnh, danh sách vẫn mở được', () => m.ca(async () => {
    const phieu = await m.phieu();
    for (const la of ['{"a": 1}', '"mot-anh"', 'null']) {
      await m.dong('UPDATE public.income_expenses SET attachments = $2::jsonb WHERE id = $1', [phieu, la]);
      expect((duoc(await m.hop(NGUOI.chu)).vouchers as Dong[]).find((v) => v.id === phieu)?.attachments).toEqual([]);
    }
  }));

  it('phiếu đổi thành phiếu thu sau khi nhập: số đếm và danh sách nói cùng một điều', () => m.ca(async () => {
    const p = await nhapKho([xa(1, null)]);
    await m.dong("UPDATE public.income_expenses SET type = 'INCOME', total_amount = 90000 WHERE id = $1", [p.phieu]);
    const hop = duoc(await m.hop(NGUOI.chu));
    const dem = hop.counts as Record<string, number>;
    expect(Number(dem.voucher_new) + Number(dem.voucher_waiting) + Number(dem.voucher_issue)).toBe((hop.vouchers as Dong[]).length);
  }));

  it('hỏi trùng mã thì mỗi phiếu hiện một lần; gửi trùng phiếu trong một lượt thì từ chối', () => m.ca(async () => {
    const [phieu, viec] = [await m.phieu(), await m.viec()];
    expect(duoc(await m.hop(NGUOI.chu, { phieu: [phieu, phieu] })).vouchers).toHaveLength(1);
    const nhap = await m.loiGoiNhap(phieu, [xa(1, choViec(viec, 1))]);
    await biTuChoi(() => m.traLoiViec(NGUOI.chu, { job_id: viec, lines: [{ material_id: MON.xa, quantity: 1 }], receive: [nhap, { ...nhap, request_id: maMoi() }] }), '22023', /hai lần/);
  }));

  it('phiếu chi chưa có mã vẫn nhập được, ghi chú và danh sách không trống', () => m.ca(async () => {
    const phieu = await m.phieu();
    await m.dong('UPDATE public.income_expenses SET code = NULL WHERE id = $1', [phieu]);
    expect((duoc(await m.hop(NGUOI.chu)).vouchers as Dong[]).find((v) => v.id === phieu)?.code).toBe('');
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [xa(1, taiCho(1))])));
    expect((await m.mot<{ notes: string | null }>('SELECT notes FROM public.material_usages')).notes).toMatch(/Dùng ngay theo phiếu chi/);
  }));
});

describe('Quyền: từng lớp chặn đứng được một mình', () => {
  it('có quyền xoá mà không có quyền sửa: không gỡ được phiếu đã trừ một phần cho việc, và không mất gì', () => m.ca(async () => {
    const viec = await m.viec();
    const p = await nhapKho([xa(2, choViec(viec, 2))]);
    await ghiTay(viec, 5);
    await m.dong("INSERT INTO thu.quyen (user_id, ma) VALUES ($1, 'materials.delete')", [NGUOI.chiThem]);
    await biTuChoi(() => m.go(NGUOI.chiThem, p.phieu, p.ma()), '42501', /Chưa trả lại được vật tư đã dùng/);
  }));

  it('tên đã học: chỉ người có quyền xoá mới xoá được', () => m.ca(async () => {
    await nhapKho([dongNhap({ source_text: 'cụm xả chậu đôi' })]);
    const xoa = (nguoi: string) => m.nhu(nguoi, 'DELETE FROM public.material_aliases RETURNING id');
    expect(duoc(await xoa(NGUOI.quanLy))).toEqual([]);
    expect(duoc(await xoa(NGUOI.chu))).toHaveLength(1);
  }));

  it('câu trả lời ghi sai công ty so với phiếu chi thì không ai thấy, kể cả siêu quản trị', () => m.ca(async () => {
    const phieu = await m.phieu();
    await m.dong("INSERT INTO public.material_flow_reviews (organization_id, income_expense_id, state) VALUES ($1, $2, 'SKIP')", [CTY_KHAC, phieu]);
    for (const nguoi of [NGUOI.sieu, NGUOI.chu, NGUOI.ngoai]) expect(duoc(await m.nhu(nguoi, 'SELECT id FROM public.material_flow_reviews'))).toEqual([]);
  }));
});
