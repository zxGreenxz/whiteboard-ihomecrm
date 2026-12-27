// Nền cho tai-san-theo-hop-dong-sql.test.mjs: PostgreSQL thật trong máy (PGlite), dựng TỪ REPO rồi chạy migration hai lượt.
//
// - Kiểu, bảng, khoá, chính sách RLS: lấy nguyên từ baseline và từ migration đã đặt ra chúng. Khoá ngoại sang bảng không dựng thì bỏ.
// - Hàm kiểm quyền ở toà, công ty của tôi, điền và khoá công ty, đếm phòng: thân đang sống (than-ham-song.mjs).
// - Giả: các hàm LÁ (đọc bảng thu.quyen, thu.ngay để đổi theo ca) và THÂN ba hàm hợp đồng. Ba hàm đó giữ đầu hàm thật và đúng dòng mà
//   migration bám vào; thân thật được vá thử ở ca «mốc vá».
//
// Mọi id, tên đều là GIẢ.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { thanHamSong } from '../lib/than-ham-song.mjs';

const doc = (p) => readFileSync(new URL(`../../supabase/${p}`, import.meta.url), 'utf8').replaceAll('\r', '');
export const MIGRATION = doc('migrations/20261225082405_tai_san_theo_hop_dong.sql');
export const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const CTY = id(1), CTY_KHAC = id(2);
export const CHU = id(10), NV = id(11), NGOAI = id(12), NGHI = id(13), QUAN_TRI = id(14), DEMO = id(15);
export const TOA_A = id(20), TOA_B = id(21), TOA_NGOAI = id(22);
/** Hợp đồng và biên bản có từ trước migration; hợp đồng của tài khoản DEMO, một biên bản do người khác lập. */
export const HD_CU = id(40), PHONG_CU = id(41), BB_CU = [id(42), id(43)];
/** Hôm nay của mỗi công ty, cố ý khác ngày thật và khác nhau. */
export const HOM_NAY = '2030-03-10', HOM_NAY_NGOAI = '2030-06-01';
export const ngay = (lech) => new Date(Date.parse(HOM_NAY) + lech * 86_400_000).toISOString().slice(0, 10);

export const BA_HAM = ['public.create_contract_v2', 'public.sign_and_checkin_contract_draft_v1', 'public.save_contract_draft'];
const THAN_NHO = {
  'public.create_contract_v2': `
DECLARE
  v_org uuid; v_building_id uuid; v_contract_id uuid; v_response jsonb;
  v_room_id uuid := (p_payload->'contract'->>'room_id')::uuid;
  v_start_date date := (p_payload->'contract'->>'start_date')::date;
BEGIN
  SELECT organization_id, building_id INTO v_org, v_building_id FROM public.rooms WHERE id = v_room_id;
  PERFORM app_private.require_building_perm_v1(v_building_id, 'tạo hợp đồng', 'contracts.create');
  INSERT INTO public.contracts(organization_id, user_id, room_id, status, signed_date, start_date, end_date, rent_price, public_code)
    VALUES (v_org, auth.uid(), v_room_id, 'ACTIVE', v_start_date, v_start_date, v_start_date + 365, 1000000, gen_random_uuid()::text)
    RETURNING id INTO v_contract_id;
  INSERT INTO public.contract_customers(organization_id, contract_id, customer_id, is_representative)
    SELECT v_org, v_contract_id, (c->>'customer_id')::uuid, (c->>'is_representative')::boolean FROM jsonb_array_elements(p_payload->'customers') c;
  UPDATE public.rooms SET status = 'OCCUPIED' WHERE id = v_room_id;

  v_response := jsonb_build_object(
    'contract', jsonb_build_object('id', v_contract_id)
  );
  RETURN v_response;
END;
`,
  'public.sign_and_checkin_contract_draft_v1': `
DECLARE d thu.nhap%ROWTYPE; v_terms jsonb; v_payload jsonb; v_result jsonb;
BEGIN
  SELECT * INTO d FROM thu.nhap WHERE id=p_draft_id AND organization_id=p_organization_id;
  v_terms:=d.payload;
  v_payload:=jsonb_build_object('contract',v_terms->'form','customers',
    (SELECT jsonb_agg(jsonb_build_object('customer_id',j->>'id','is_representative',j->'is_representative')) FROM jsonb_array_elements(v_terms->'customers') j));
  v_result:=public.create_contract_v2(v_payload,'draft-sign:'||d.id::text);
  RETURN v_result;
END `,
  'public.save_contract_draft': `
BEGIN
  PERFORM app_private.require_building_perm_v1(p_building_id, 'lưu nháp', 'contracts.create');
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_payload) k WHERE k NOT IN ('form','customers','services','use_custom_services','owner','editor_state','rent_support')) THEN
    RAISE EXCEPTION 'Thông tin nháp không hợp lệ' USING ERRCODE = '22023';
  END IF;
  IF p_payload ? 'editor_state' THEN PERFORM 1; END IF;
  INSERT INTO thu.nhap VALUES (p_draft_id, p_organization_id, p_payload);
  RETURN jsonb_build_object('id', p_draft_id);
END `,
};

const BANG = new Set(['auth.users', ...['organizations', 'organization_memberships', 'profiles', 'buildings', 'rooms', 'customers', 'contracts', 'contract_customers',
  'contract_transfers', 'assets', 'asset_handovers', 'demo_reset_tables'].map((t) => `public.${t}`)]);
const CHI_MUC = ['network_center_contracts_org_id_uidx', 'network_center_rooms_org_id_uidx'];

/** Lệnh dựng bảng của baseline, theo đúng thứ tự: kiểu, hàm cột sinh, bảng, khoá chính, chỉ mục, khoá ngoại, trigger, chính sách. */
function lenhBaseline() {
  const loai = new Map();
  for (const khoi of doc('baseline/schema.sql').split('\n--\n-- Name: ').slice(1)) {
    const [, ten, kieu, schema] = /^(.*?); Type: ([A-Z ]+); Schema: ([^;]+);/.exec(khoi) ?? [];
    if (schema !== 'public') continue;
    const sql = khoi.slice(khoi.indexOf('\n--\n') + 4).trim(), bang = `public.${ten.split(' ')[0]}`;
    const lay = kieu === 'TYPE' || (kieu === 'FUNCTION' && /^(natural_sort_key|room_sort_key|building_of_contract)\(/.test(ten))
      || (kieu === 'INDEX' && CHI_MUC.includes(ten)) || (kieu === 'TRIGGER' && ten === 'rooms update_building_total_rooms_on_room_change')
      || (BANG.has(bang) && (kieu === 'TABLE' || (kieu === 'CONSTRAINT' && sql.includes('PRIMARY KEY')) || (kieu === 'POLICY' && bang === 'public.asset_handovers')
        || (kieu === 'FK CONSTRAINT' && BANG.has(/REFERENCES (\w+\.\w+)/.exec(sql)[1]))));
    if (lay) loai.set(kieu, [...(loai.get(kieu) ?? []), kieu === 'TABLE' ? /^CREATE TABLE[\s\S]*?^\);/m.exec(sql)[0] : sql]);
  }
  return ['TYPE', 'FUNCTION', 'TABLE', 'CONSTRAINT', 'INDEX', 'FK CONSTRAINT', 'TRIGGER', 'POLICY'].map((k) => loai.get(k).join('\n'));
}

/** Một đoạn của migration cũ, từ `dau` tới hết `cuoi`. */
function doan(tep, dau, cuoi) {
  const sql = doc(`migrations/${tep}`), a = sql.indexOf(dau), b = sql.indexOf(cuoi, a);
  if (a < 0 || b < 0) throw new Error(`${tep}: không thấy đoạn «${dau}»`);
  return sql.slice(a, b + cuoi.length);
}

const thanNho = (ten) => { const { sql, than } = thanHamSong(ten); return sql.replace(than, () => THAN_NHO[ten]); };

function sqlNen() {
  const [kieu, hamCot, bang, khoa, chiMuc, khoaNgoai, trigger, chinhSach] = lenhBaseline();
  const bien = '(SELECT public.is_super_admin()) OR organization_id IN (SELECT unnest(public.my_org_ids()))';
  return `
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; CREATE SCHEMA app_private; CREATE SCHEMA thu;
    GRANT USAGE ON SCHEMA auth, public TO anon, authenticated, service_role;
    -- Như Supabase: đồ mới trong public mặc định mở cho vai web, migration phải tự thu lại.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;

    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE thu.quyen(user_id uuid, building_id uuid, khoa text, PRIMARY KEY (user_id, building_id, khoa));
    CREATE TABLE thu.ngay(organization_id uuid PRIMARY KEY, hom_nay date NOT NULL);
    CREATE TABLE thu.nhap(id uuid PRIMARY KEY, organization_id uuid, payload jsonb);

    ${kieu}
    SET check_function_bodies = off;
    ${hamCot}
    ${bang}
    ${khoa}
    ${chiMuc}
    ${khoaNgoai}
    RESET check_function_bodies;

    CREATE FUNCTION public.can_do_on_building(_table text, _action text, _building_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT EXISTS (SELECT 1 FROM thu.quyen q WHERE q.user_id = auth.uid() AND q.building_id = _building_id AND q.khoa = _table || '.' || _action) $$;
    CREATE FUNCTION app_private.buildings_for_v3(p_permission_key text) RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT COALESCE(array_agg(q.building_id), '{}') FROM thu.quyen q WHERE q.user_id = auth.uid() AND q.khoa = p_permission_key $$;
    CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT COALESCE(auth.uid() = '${QUAN_TRI}', false) $$;
    CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
    CREATE FUNCTION public.demo_user_ids() RETURNS uuid[] LANGUAGE sql STABLE AS $$ SELECT '{}'::uuid[] $$;
    CREATE FUNCTION public.sandbox_org_ids() RETURNS uuid[] LANGUAGE sql STABLE AS $$ SELECT '{}'::uuid[] $$;
    CREATE FUNCTION public.can_access_building(_building_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
      SELECT public.is_super_admin() OR public.can_do_on_building('buildings', 'view', _building_id) $$;
    CREATE FUNCTION public.org_today_v1(p_organization_id uuid DEFAULT NULL) RETURNS date LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT n.hom_nay FROM thu.ngay n WHERE n.organization_id = p_organization_id $$;
    ${['public.my_org_ids', 'app_private.has_building_perm_v1', 'app_private.require_building_perm_v1', 'public.set_user_id_from_auth', 'app_private.autofill_org_strict',
    'app_private.khoa_organization_id_v1', 'public.update_building_total_rooms'].map((t) => thanHamSong(t).sql).join('\n')}

    ${trigger}
    ALTER TABLE public.asset_handovers ENABLE ROW LEVEL SECURITY, ALTER COLUMN organization_id SET NOT NULL;
    ${chinhSach}
    CREATE POLICY asset_handovers_org_boundary ON public.asset_handovers AS RESTRICTIVE FOR ALL TO authenticated USING (${bien}) WITH CHECK (${bien});
    CREATE TRIGGER asset_handovers_set_user_id_audit BEFORE INSERT ON public.asset_handovers FOR EACH ROW EXECUTE FUNCTION public.set_user_id_from_auth();
    CREATE TRIGGER trg_autofill_org_strict BEFORE INSERT ON public.asset_handovers FOR EACH ROW EXECUTE FUNCTION app_private.autofill_org_strict();
    CREATE TRIGGER zz_khoa_organization_id BEFORE UPDATE OF organization_id ON public.asset_handovers FOR EACH ROW EXECUTE FUNCTION app_private.khoa_organization_id_v1('chan');

    ${doan('20260928015559_contract_exit_case_workflow.sql', 'CREATE TABLE IF NOT EXISTS public.contract_exit_cases', '\n);')
    .replace('REFERENCES public.contract_terminations(id) ON DELETE RESTRICT', '')}
    ${doan('20261218142917_huy_thanh_ly_nham.sql', 'DO $state$', '\n$state$;')}

    ${BA_HAM.map(thanNho).join('\n')}

    INSERT INTO auth.users SELECT unnest(ARRAY['${CHU}','${NV}','${NGOAI}','${NGHI}','${QUAN_TRI}','${DEMO}']::uuid[]);
    INSERT INTO public.organizations(id, slug, name) VALUES ('${CTY}', 'a', 'Công ty A'), ('${CTY_KHAC}', 'b', 'Công ty B');
    INSERT INTO thu.ngay VALUES ('${CTY}', '${HOM_NAY}'), ('${CTY_KHAC}', '${HOM_NAY_NGOAI}');
    INSERT INTO public.organization_memberships(organization_id, user_id, member_type, status) VALUES
      ('${CTY}', '${CHU}', 'OWNER', 'ACTIVE'), ('${CTY}', '${NV}', 'STAFF', 'ACTIVE'), ('${CTY}', '${NGHI}', 'STAFF', 'REVOKED'), ('${CTY_KHAC}', '${NGOAI}', 'OWNER', 'ACTIVE');
    INSERT INTO public.profiles(id, full_name) VALUES ('${CHU}', 'Chủ A'), ('${NV}', 'Nhân viên A'), ('${NGOAI}', 'Chủ B');
    INSERT INTO public.buildings(id, organization_id, user_id, name, province, district, ward) VALUES
      ('${TOA_A}', '${CTY}', '${CHU}', 'Toà A', 'x', 'x', 'x'), ('${TOA_B}', '${CTY}', '${CHU}', 'Toà B', 'x', 'x', 'x'), ('${TOA_NGOAI}', '${CTY_KHAC}', '${NGOAI}', 'Toà ngoài', 'x', 'x', 'x');

    INSERT INTO public.rooms(id, organization_id, building_id, name, rent_price, deposit_amount) VALUES ('${PHONG_CU}', '${CTY}', '${TOA_A}', 'Phòng cũ', 1, 0);
    INSERT INTO public.contracts(id, organization_id, user_id, room_id, status, signed_date, start_date, end_date, rent_price, public_code)
      VALUES ('${HD_CU}', '${CTY}', '${DEMO}', '${PHONG_CU}', 'ACTIVE', '${ngay(-30)}', '${ngay(-30)}', '${ngay(300)}', 1, 'cu');
    INSERT INTO public.asset_handovers(id, organization_id, user_id, contract_id, type, handover_date, items) VALUES
      ('${BB_CU[0]}', '${CTY}', '${DEMO}', '${HD_CU}', 'CHECK_IN', '${ngay(-30)}', to_jsonb('{"items":["1 bàn"]}'::text)),
      ('${BB_CU[1]}', '${CTY}', '${NV}', '${HD_CU}', 'CHECK_OUT', '${ngay(-1)}', '{"items":[]}');
    INSERT INTO public.demo_reset_tables(seq, tbl, predicate) VALUES
      (190, 'contracts', 'user_id IN (SELECT id FROM _du)'), (640, 'asset_handovers', 'user_id IN (SELECT id FROM _du)'), (700, 'rooms', 'false');`;
}

export async function dungNen() {
  const db = new PGlite();
  await db.exec(sqlNen());
  await db.exec(MIGRATION);
  await db.exec(MIGRATION);
  return db;
}
