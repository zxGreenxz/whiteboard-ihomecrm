-- Khoá dứt điểm trước khi tạo bảng để tránh nâng khoá lúc có người đang ghi phiếu.
LOCK TABLE public.income_expenses IN ACCESS EXCLUSIVE MODE;

DO $check$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = 'public.generate_recurring_vouchers(uuid)'::regprocedure)
       NOT IN ('975df63001a1c9650016f5c49adb04db', '8bbfb14381ac90810737a07a48209fea') THEN
    RAISE EXCEPTION 'Thân hàm generate_recurring_vouchers đã thay đổi' USING ERRCODE = '55000';
  END IF;
END
$check$;

-- Ngày đến hạn của lịch không đổi theo ngày thực chi. Bảng nội bộ chỉ dùng qua bộ sinh.
CREATE TABLE IF NOT EXISTS app_private.recurring_voucher_periods (
  parent_voucher_id uuid NOT NULL REFERENCES public.income_expenses(id) ON DELETE CASCADE,
  cycle text NOT NULL CHECK (cycle IN ('NONE', 'WEEK', 'MONTH', 'QUARTER', 'YEAR')),
  period_start date NOT NULL,
  due_date date NOT NULL,
  child_voucher_id uuid REFERENCES public.income_expenses(id) ON DELETE SET NULL,
  is_root boolean NOT NULL DEFAULT false,
  organization_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (parent_voucher_id, cycle, period_start)
);
ALTER TABLE app_private.recurring_voucher_periods ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.recurring_voucher_periods FROM PUBLIC, anon, authenticated;
CREATE UNIQUE INDEX IF NOT EXISTS recurring_voucher_periods_root
  ON app_private.recurring_voucher_periods(parent_voucher_id) WHERE is_root;
CREATE INDEX IF NOT EXISTS recurring_voucher_periods_due
  ON app_private.recurring_voucher_periods(parent_voucher_id, due_date);
CREATE INDEX IF NOT EXISTS recurring_voucher_periods_child
  ON app_private.recurring_voucher_periods(child_voucher_id) WHERE child_voucher_id IS NOT NULL;

WITH parents AS (
  SELECT p.id, p.organization_id, p.voucher_date, COALESCE(p.repeat_cycle::text, 'NONE') AS cycle
  FROM public.income_expenses p
  WHERE p.repeat_parent_id IS NULL
    AND (p.repeat_cycle <> 'NONE' OR EXISTS (SELECT 1 FROM public.income_expenses c WHERE c.repeat_parent_id = p.id))
), children AS (
  SELECT p.id AS parent_voucher_id, p.cycle, p.organization_id, c.id AS child_voucher_id, c.created_at,
    c.deleted_at IS NULL AND c.approval_status IS DISTINCT FROM 'CANCELLED' AS live,
    CASE
      -- Đúng ngày lịch cũ nhận ra thì ngày đó ưu tiên hơn ô kỳ trên dòng hạng mục.
      WHEN p.cycle <> 'NONE' AND EXISTS (
        SELECT 1 FROM generate_series(1, 240) k
         WHERE public.add_cycle(p.voucher_date, p.cycle, k) = c.voucher_date
      ) THEN c.voucher_date
      WHEN item.first_day IS NULL OR (p.cycle IN ('MONTH', 'NONE')
        AND date_trunc('month', item.first_day) = date_trunc('month', c.voucher_date)) THEN c.voucher_date
      ELSE item.first_day
    END AS due_date
  FROM parents p
  JOIN public.income_expenses c ON c.repeat_parent_id = p.id
  LEFT JOIN LATERAL (
    SELECT min(i.start_date) AS first_day FROM public.income_expense_items i WHERE i.income_expense_id = c.id
  ) item ON true
), candidates AS (
  SELECT parent_voucher_id, cycle, due_date, child_voucher_id, organization_id,
         false AS is_root, live, created_at
    FROM children
  UNION ALL
  SELECT id, cycle, voucher_date, NULL::uuid, organization_id, true, true, NULL
    FROM parents
), periods AS (
  SELECT *, CASE WHEN cycle = 'NONE' THEN due_date ELSE date_trunc(lower(cycle), due_date)::date END AS period_start
    FROM candidates
), chosen AS (
  SELECT DISTINCT ON (parent_voucher_id, cycle, period_start) *
    FROM periods
    ORDER BY parent_voucher_id, cycle, period_start, is_root, live DESC, created_at, child_voucher_id
)
INSERT INTO app_private.recurring_voucher_periods
  (parent_voucher_id, cycle, period_start, due_date, child_voucher_id, is_root, organization_id)
SELECT c.parent_voucher_id, c.cycle, c.period_start, c.due_date, c.child_voucher_id, c.is_root, c.organization_id
  FROM chosen c
 WHERE NOT EXISTS (
   SELECT 1 FROM app_private.recurring_voucher_periods r
    WHERE r.parent_voucher_id = c.parent_voucher_id
      AND ((c.is_root AND r.is_root) OR r.child_voucher_id = c.child_voucher_id))
 ORDER BY c.is_root, c.parent_voucher_id, c.period_start
ON CONFLICT DO NOTHING;

-- Hai kỳ có quyền trùng ngày thực chi. Khoá chống lập đôi nay nằm trên bảng kỳ.
DO $index$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_index
              WHERE indexrelid = to_regclass('public.uniq_ie_repeat_child_date') AND indisunique) THEN
    DROP INDEX public.uniq_ie_repeat_child_date;
  END IF;
END
$index$;
CREATE INDEX IF NOT EXISTS uniq_ie_repeat_child_date
  ON public.income_expenses(repeat_parent_id, voucher_date)
  WHERE repeat_parent_id IS NOT NULL AND deleted_at IS NULL;

CREATE OR REPLACE FUNCTION public.generate_recurring_vouchers(p_user_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(parent_id uuid, child_id uuid, voucher_date date)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  parent   RECORD;
  v_child  uuid;
  v_target date;
  v_ky date;
  v_ky_sau date;
  v_bo_goc int;
  v_cu uuid;
  v_chi_goc boolean;
  k        int;
  v_total  int;
  v_status text;   -- G5 26/09/2026
  v_gate   jsonb;  -- G5 26/09/2026: cổng bộ máy chi
  v_thang_dau  date;     -- 22/10/2026: tháng chứa ngày kỳ
  v_thang_cuoi date;
  v_ky_dau     date;     -- 22/10/2026: kỳ ghi trên dòng phiếu con
  v_ky_cuoi    date;
  v_nghi_trung text;     -- 22/10/2026: mã phiếu khác cùng toà × hạng mục × tháng
  v_lech_muc   text;     -- 22/10/2026: hạng mục lệch mức mặc định building_fee_accounts
  v_can_ra     text;     -- 22/10/2026: ghi chú giữ CHỜ DUYỆT; NULL ⇒ đi như cũ
  v_tu_duyet   boolean;  -- 22/10/2026: phiếu cha cho tự duyệt VÀ không cần rà
  v_mot_duong  boolean;  -- 25/12/2026: phiếu chi lặp sinh ở Chưa chi, người giữ sổ bấm Chi
BEGIN
  -- 25/12/2026: khoá các phiếu cha theo mã trước vòng lặp, cùng thứ tự với nút Chi nhiều phiếu, để hai bên không chờ chéo.
  PERFORM 1 FROM income_expenses ie
    WHERE ie.repeat_cycle <> 'NONE' AND ie.deleted_at IS NULL AND ie.repeat_parent_id IS NULL
      AND ie.approval_status IN ('APPROVED', 'UNAPPROVED')
      AND (p_user_id IS NULL OR ie.user_id = p_user_id) AND (ie.repeat_infinity OR ie.repeat_count > 0)
    ORDER BY ie.id FOR NO KEY UPDATE;

  FOR parent IN
    SELECT *
    FROM income_expenses ie
    WHERE ie.repeat_cycle <> 'NONE'
      AND ie.deleted_at IS NULL
      AND ie.repeat_parent_id IS NULL
      -- 25/12/2026: phiếu gốc chưa chi vẫn là lịch lặp đang chạy.
      AND (ie.approval_status = 'APPROVED'
           OR (ie.type = 'EXPENSE' AND ie.approval_status = 'UNAPPROVED' AND app_private.thu_chi_mot_duong_v1(ie.organization_id)))
      AND (p_user_id IS NULL OR ie.user_id = p_user_id)
      AND (ie.repeat_infinity OR ie.repeat_count > 0)
    ORDER BY ie.created_at, ie.id  -- 22/10/2026: thứ tự cố định ⇒ phiếu cha lập sau mới bị giữ khi trùng
  LOOP
    v_mot_duong := parent.type = 'EXPENSE' AND app_private.thu_chi_mot_duong_v1(parent.organization_id);
    -- Ghi một lần để dời ngày phiếu gốc không mở lại kỳ của chính nó.
    INSERT INTO app_private.recurring_voucher_periods
      (parent_voucher_id, cycle, period_start, due_date, is_root, organization_id)
    VALUES (parent.id, parent.repeat_cycle, date_trunc(lower(parent.repeat_cycle), parent.voucher_date)::date,
            parent.voucher_date, true, parent.organization_id)
    ON CONFLICT DO NOTHING;

    v_bo_goc := 0;
    k := 1;
    LOOP
      v_target := public.add_cycle(parent.voucher_date, parent.repeat_cycle, k);

      EXIT WHEN v_target > public.org_today_v1(NULL);
      EXIT WHEN (NOT parent.repeat_infinity) AND k - v_bo_goc > parent.repeat_count;
      EXIT WHEN k > 240;

      v_ky := date_trunc(lower(parent.repeat_cycle), v_target)::date;
      v_ky_sau := public.add_cycle(v_ky, parent.repeat_cycle, 1);

      -- Lưới dự phòng cho phiếu cũ chưa có kỳ hoặc nạp lúc lịch đang tắt.
      -- Một phiếu đã có kỳ thật dù dời đến đúng ngày kỳ khác cũng không chiếm kỳ đó.
      SELECT c.id INTO v_cu
        FROM income_expenses c
       WHERE c.repeat_parent_id = parent.id AND c.voucher_date = v_target
         AND NOT EXISTS (
           SELECT 1 FROM app_private.recurring_voucher_periods r
            WHERE r.child_voucher_id = c.id AND r.cycle <> 'NONE')
       ORDER BY c.deleted_at IS NULL AND c.approval_status IS DISTINCT FROM 'CANCELLED' DESC,
                c.created_at, c.id
       LIMIT 1;
      IF v_cu IS NOT NULL THEN
        INSERT INTO app_private.recurring_voucher_periods
          (parent_voucher_id, cycle, period_start, due_date, child_voucher_id, organization_id)
        VALUES (parent.id, parent.repeat_cycle, v_ky, v_target, v_cu, parent.organization_id)
        ON CONFLICT DO NOTHING;
        IF FOUND THEN
          DELETE FROM app_private.recurring_voucher_periods r
           WHERE r.parent_voucher_id = parent.id AND r.child_voucher_id = v_cu AND r.cycle = 'NONE';
        END IF;
      END IF;

      -- Không lọc theo cycle: đổi từ tháng sang quý vẫn phải nhận ra kỳ đã lập.
      SELECT bool_and(r.is_root) INTO v_chi_goc
        FROM app_private.recurring_voucher_periods r
       WHERE r.parent_voucher_id = parent.id AND r.due_date >= v_ky AND r.due_date < v_ky_sau;
      IF v_chi_goc AND v_cu IS NULL THEN
        v_bo_goc := v_bo_goc + 1;
      ELSIF v_chi_goc IS NULL AND v_cu IS NULL THEN
        BEGIN
          -- Giữ chỗ cùng khối ngoại lệ với việc lập phiếu: lỗi thì trả lại cả kỳ.
          INSERT INTO app_private.recurring_voucher_periods
            (parent_voucher_id, cycle, period_start, due_date, organization_id)
          VALUES (parent.id, parent.repeat_cycle, v_ky, v_target, parent.organization_id)
          ON CONFLICT DO NOTHING;
          IF FOUND THEN
          -- 22/10/2026 (F58): phí theo tháng ⇒ kỳ cả tháng chứa ngày kỳ; chu kỳ khác giữ một ngày.
          v_thang_dau  := date_trunc('month', v_target)::date;
          v_thang_cuoi := (date_trunc('month', v_target) + interval '1 month' - interval '1 day')::date;
          IF parent.repeat_cycle = 'MONTH' THEN
            v_ky_dau := v_thang_dau;  v_ky_cuoi := v_thang_cuoi;
          ELSE
            v_ky_dau := v_target;     v_ky_cuoi := v_target;
          END IF;

          -- 22/10/2026 (F01): phiếu KHÁC chưa huỷ/chưa xoá, cùng toà, cùng loại, có dòng cùng hạng
          -- mục hoặc cùng fee_category, kỳ dòng phủ tháng này. Không tính chính phiếu cha và các
          -- kỳ khác của nó.
          SELECT string_agg(x.ma, ', ' ORDER BY x.ma)
            INTO v_nghi_trung
          FROM (
            SELECT DISTINCT COALESCE(o.code, 'phiếu chưa có mã') AS ma
            FROM income_expense_items pi
            LEFT JOIN income_expense_types pt ON pt.id = pi.income_expense_type_id
            JOIN income_expenses o
              ON o.building_id = parent.building_id
             AND o.type = parent.type
             AND o.id <> parent.id
             AND o.repeat_parent_id IS DISTINCT FROM parent.id
             AND o.deleted_at IS NULL
             AND o.approval_status <> 'CANCELLED'
            JOIN income_expense_items oi ON oi.income_expense_id = o.id
            LEFT JOIN income_expense_types ot ON ot.id = oi.income_expense_type_id
            WHERE pi.income_expense_id = parent.id
              AND (oi.income_expense_type_id = pi.income_expense_type_id
                   OR (pt.fee_category IS NOT NULL AND ot.fee_category = pt.fee_category))
              AND COALESCE(oi.start_date, o.voucher_date) <= v_thang_cuoi
              AND COALESCE(oi.end_date, oi.start_date, o.voucher_date) >= v_thang_dau
          ) x;

          -- 22/10/2026 (F40): tổng dòng cùng fee_category khác mức mặc định của khoản phí ở toà.
          SELECT string_agg(
                   format('%s %sđ khác mức mặc định %sđ',
                          l.ten,
                          replace(to_char(round(l.so_tien), 'FM999,999,999,999,990'), ',', '.'),
                          replace(to_char(round(f.default_amount), 'FM999,999,999,999,990'), ',', '.')),
                   '; ' ORDER BY l.ten)
            INTO v_lech_muc
          FROM (
            SELECT pt.fee_category, min(pt.name) AS ten, sum(pi.quantity * pi.unit_price) AS so_tien
            FROM income_expense_items pi
            JOIN income_expense_types pt ON pt.id = pi.income_expense_type_id
            WHERE pi.income_expense_id = parent.id
              AND pt.fee_category IS NOT NULL
            GROUP BY pt.fee_category
          ) l
          JOIN building_fee_accounts f
            ON f.building_id = parent.building_id
           AND f.fee_category = l.fee_category
           AND f.deleted_at IS NULL
           AND NOT f.not_applicable
           AND f.default_amount IS NOT NULL
          WHERE l.so_tien IS DISTINCT FROM f.default_amount;

          v_can_ra := NULLIF(concat_ws(' ',
                        CASE WHEN v_nghi_trung IS NOT NULL THEN
                          format('Có thể trùng %s (cùng toà, cùng hạng mục, kỳ %s).',
                                 v_nghi_trung, to_char(v_thang_dau, 'MM/YYYY')) END,
                        CASE WHEN v_lech_muc IS NOT NULL THEN
                          format('Số tiền lệch: %s.', v_lech_muc) END), '');
          IF v_can_ra IS NOT NULL THEN
            v_can_ra := CASE WHEN v_mot_duong THEN '[Cần rà trước khi chi] ' ELSE '[Cần rà trước khi duyệt] ' END || v_can_ra
                        || CASE WHEN v_mot_duong THEN ' Phiếu chưa vào sổ quỹ.' ELSE ' Máy không tự duyệt, chưa ghi sổ quỹ.' END;
          END IF;
          v_tu_duyet := parent.repeat_auto_approve AND v_can_ra IS NULL AND NOT v_mot_duong;

          -- G5 (26/09/2026): phiếu con định kỳ cũng hỏi bộ máy chi. Cổng chưa áp ⇒ y như cũ
          -- (theo repeat_auto_approve của phiếu cha).
          -- 22/10/2026: cần rà ⇒ hỏi cổng như phiếu cha không tự duyệt (sổ NULL).
          v_status := CASE WHEN v_tu_duyet THEN 'APPROVED' ELSE 'UNAPPROVED' END;
          IF parent.type = 'EXPENSE' AND parent.organization_id IS NOT NULL THEN
            v_gate := app_private.ie_spend_gate_v1(
              parent.organization_id, parent.building_id, 'EXPENSE', 'generate_recurring_vouchers', NULL,
              CASE WHEN v_tu_duyet THEN parent.account_id ELSE NULL END,
              v_target,
              (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                        'type_id', ii.income_expense_type_id,
                        'amount', ii.quantity * ii.unit_price,
                        'start_date', v_ky_dau, 'end_date', v_ky_cuoi)), '[]'::jsonb)
                 FROM income_expense_items ii WHERE ii.income_expense_id = parent.id),
              NULL,
              jsonb_build_object('recurring_auto_approve', v_tu_duyet));
            IF COALESCE((v_gate->>'enforce')::boolean, false) THEN
              v_status := v_gate->>'status';
            END IF;
          END IF;
          -- 22/10/2026: cần rà ⇒ luôn CHỜ DUYỆT, kể cả khi cổng áp.
          IF v_can_ra IS NOT NULL OR v_mot_duong THEN
            v_status := 'UNAPPROVED';
          END IF;
          INSERT INTO income_expenses (
            user_id, type, name, building_id, room_id, tenant_id,
            contract_id, account_id, payer_name,
            approval_status, review_state, approved_at, approved_by,
            business_result_accounting, counts_in_business_result,
            attachments, notes,
            receive_bank_name, receive_bank_account,
            creator_name,
            voucher_date, invoice_id, repeat_parent_id,
            repeat_cycle, repeat_infinity, repeat_count, repeat_remaining
          ) VALUES (
            parent.user_id, parent.type,
            parent.name || ' (tự động lập)',
            parent.building_id, parent.room_id, parent.tenant_id,
            NULL,
            -- DRAFT MODE: sổ trống + NHÁP, điền sổ/ảnh khi thanh toán thật
            -- 22/10/2026: phiếu cần rà cũng đi luồng nháp.
            CASE WHEN v_tu_duyet THEN parent.account_id ELSE NULL END,
            parent.payer_name,
            v_status,
            CASE WHEN v_mot_duong AND v_can_ra IS NOT NULL THEN 'CHANGES_REQUESTED' END,
            CASE WHEN v_status = 'APPROVED' THEN now() ELSE NULL END,
            CASE WHEN v_status = 'APPROVED' THEN parent.user_id ELSE NULL END,
            parent.business_result_accounting, parent.counts_in_business_result,
            CASE WHEN v_mot_duong THEN '[]'::jsonb ELSE parent.attachments END,  -- ảnh của kỳ trước không phải chứng từ của kỳ này
            CASE WHEN v_can_ra IS NULL THEN parent.notes
                 ELSE concat_ws(E'\n', v_can_ra, parent.notes) END,  -- 22/10/2026
            parent.receive_bank_name, parent.receive_bank_account,
            parent.creator_name,
            v_target, NULL, parent.id,
            'NONE', false, 0, 0
          ) RETURNING id INTO v_child;

          INSERT INTO income_expense_items (
            income_expense_id, income_expense_type_id,
            description, quantity, unit_price, start_date, end_date
          )
          SELECT v_child, ii.income_expense_type_id,
                 ii.description, ii.quantity, ii.unit_price, v_ky_dau, v_ky_cuoi
          FROM income_expense_items ii
          WHERE ii.income_expense_id = parent.id;

          -- Tháng đã chốt lợi nhuận theo luật cũ: không sinh phiếu không bao giờ chi được.
          IF v_mot_duong THEN
            PERFORM 1 FROM income_expenses x
             WHERE x.id = v_child AND app_private.thu_chi_thang_da_chot_v1(x, 'lập phiếu') IS NOT NULL;
            IF FOUND THEN RAISE EXCEPTION 'Tháng % đã chốt lợi nhuận', to_char(v_target, 'MM/YYYY'); END IF;
          END IF;

          UPDATE app_private.recurring_voucher_periods r SET child_voucher_id = v_child
           WHERE r.parent_voucher_id = parent.id AND r.cycle = parent.repeat_cycle AND r.period_start = v_ky;
          RETURN QUERY SELECT parent.id, v_child, v_target;
          END IF;
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'recurring child skipped parent=% date=%: %', parent.id, v_target, SQLERRM;
        END;
      END IF;

      k := k + 1;
    END LOOP;

    -- Mỗi kỳ con đã giữ, kể cả đã huỷ/xoá mềm, tính một lần xuyên các chu kỳ.
    SELECT count(*) INTO v_total
    FROM app_private.recurring_voucher_periods r
    WHERE r.parent_voucher_id = parent.id AND NOT r.is_root;

    BEGIN
      UPDATE income_expenses
      SET repeat_remaining = CASE
            WHEN parent.repeat_infinity THEN 0
            ELSE GREATEST(0, parent.repeat_count - v_total)
          END,
          repeat_next_date = CASE
            WHEN parent.repeat_infinity OR v_total < parent.repeat_count
              THEN public.add_cycle(parent.voucher_date, parent.repeat_cycle, v_total + v_bo_goc + 1)
            ELSE NULL
          END
      WHERE id = parent.id;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'recurring bookkeeping skipped parent=%: %', parent.id, SQLERRM;
    END;
  END LOOP;
END;
$function$;
