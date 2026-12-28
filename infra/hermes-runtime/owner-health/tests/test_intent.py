"""Synthetic Vietnamese owner questions and near misses. No network or device."""

from datetime import date, datetime, timedelta
import unicodedata
import unittest

from ownerhealth.intent import (
    is_date_followup, needs_clarification, parse_followup, parse_question, select_fields,
)


TODAY = date(2027, 1, 3)


def scope(*metrics, ago=0, source="coros", now=TODAY):
    return {"source": source, "day": (now - timedelta(days=ago)).isoformat(), "metrics": list(metrics)}


class IntentTests(unittest.TestCase):
    def assertQuestions(self, cases):
        for text, expected in cases:
            with self.subTest(text=text):
                self.assertEqual(parse_question(text, TODAY), expected)

    def refuse(self, *values):
        for text in values:
            with self.subTest(text=text):
                self.assertIsNone(parse_question(text, TODAY))

    def test_ordinary_questions_use_the_wake_day_for_last_night(self):
        self.assertQuestions([
            ("Tôi ngủ bao lâu đêm qua?", scope("sleep")),
            ("Tối qua anh ngủ mấy tiếng?", scope("sleep")),
            ("Đêm hôm qua, mình đã ngủ được bao nhiêu giờ?", scope("sleep")),
            ("Hôm qua đồng hồ COROS đo được bao nhiêu bước?", scope("steps", ago=1)),
            ("Xem sức khỏe hôm nay", scope("steps", "sleep", "heart_rate")),
            ("nhịp tim của tôi", scope("heart_rate")),
            ("hôm qua tôi có tập gì không", scope("sports", ago=1)),
            ("mức hồi phục, tải tập hôm nay", scope("recovery", "training_load")),
            ("HRV khi ngủ đêm qua", scope("sleep_hrv")),
            ("HRV đêm qua", scope("sleep_hrv")),
            ("Giấc ngủ hôm qua", scope("sleep", ago=1)),
            ("Nhịp tim của tôi hôm nay là bao nhiêu?", scope("heart_rate")),
            ("Tôi tập môn gì hôm kia?", scope("sports", ago=2)),
            ("Hôm nay tôi đã đi bộ được mấy bước?", scope("steps")),
        ])

    def test_overview_is_exactly_three_metrics_and_fresh_each_time(self):
        summary = scope("steps", "sleep", "heart_rate")
        result = parse_question("Tất cả chỉ số sức khỏe", TODAY)
        self.assertEqual(result, summary)
        result["metrics"].clear()
        self.assertQuestions([
            ("Xem tất cả các chỉ số sức khỏe", summary),
            ("  Hermes ơi,   cho anh xem   sức khoẻ hôm nay. ", summary),
            (unicodedata.normalize("NFD", "Tổng quan sức khỏe hôm nay"), summary),
            ("Xem sức khỏe Xiaomi", scope("steps", "sleep", "heart_rate", source="mi_fitness")),
        ])

    def test_explicit_metrics_preserve_source_order_and_precision(self):
        self.assertQuestions([
            ("Xem số bước, nhịp tim và giấc ngủ", scope("steps", "heart_rate", "sleep")),
            ("Stress, cân nặng của anh", scope("stress", "weight")),
            ("Kết quả kiểm tra sức khỏe của tôi", scope("health_check")),
            ("Các giai đoạn giấc ngủ tối qua?", scope("sleep_stages")),
            ("Tổng thời gian ngủ trong ngày hôm nay", scope("daily_sleep")),
            ("Biểu đồ nhịp tim và diễn biến stress COROS", scope("heart_rate_series", "stress_series")),
            ("Hôm qua mức phục hồi, thể lực", scope("recovery", "fitness", ago=1)),
            ("Xem lịch tập COROS hôm nay", scope("training_schedule")),
            ("Trên COROS hôm nay tôi có lịch tập gì?", scope("training_schedule")),
            ("Theo COROS lịch tập luyện của tôi hôm qua", scope("training_schedule", ago=1)),
        ])

    def test_xiaomi_names_and_supported_metrics_only(self):
        def mi(*metrics, ago=0):
            return scope(*metrics, ago=ago, source="mi_fitness")

        self.assertQuestions([
            ("Xem bước chân của tôi trên ứng dụng Mi Fitness hôm qua", mi("steps", ago=1)),
            ("Mi Fitness, xem nhịp tim khi nghỉ", mi("resting_heart_rate")),
            ("Vòng tay Xiaomi hôm nay đo được bao nhiêu bước?", mi("steps")),
            ("Xiaomi Smart Band, SpO2 và nhịp thở", mi("oxygen", "respiration")),
            ("Xiaomi Mi Band, nhịp tim khi nghỉ", mi("resting_heart_rate")),
            ("Xem kcal, quãng đường từ Mi Band", mi("energy", "distance")),
            ("Hôm qua tôi đốt được bao nhiêu calo trên Xiaomi?", mi("energy", ago=1)),
            ("Trên Xiaomi, tôi đã đi bao nhiêu km?", mi("distance")),
            ("Nhịp tim, giấc ngủ và cân nặng trên Mi Fitness", mi("heart_rate", "sleep", "weight")),
            ("Hôm nay buổi tập của anh trên app Mi Fitness", mi("sports")),
            ("HRV khi ngủ trên Xiaomi tối qua", mi("sleep_hrv")),
        ])
        self.refuse("Xem tải tập Xiaomi", "Xem lịch tập Mi Fitness", "Nhịp tim và stress của Xiaomi",
                    "Google Fit số bước", "Cân nặng của Apple Watch", "kcal trên CRM", "nhịp thở của người khác")
        # These two formerly unsupported requests have a single-field COROS projection.
        for question, group, selection in (("nhịp thở của anh", "health_check", "respiration"),
                                            ("COROS kcal", "steps", "energy")):
            result = parse_question(question, TODAY)
            self.assertEqual(result, scope(group))
            self.assertEqual(select_fields(question, result), {group: selection})

    def test_band_generation_is_numeric_and_does_not_identify_a_specific_device(self):
        for model in ("Mi Band", "Xiaomi Mi Band", "Xiaomi Smart Band"):
            for number in ("1", "99", "123"):
                line = f"{model} {number}, số bước"
                self.assertEqual(parse_question(line, TODAY), scope("steps", source="mi_fitness"))
            self.refuse(f"{model} A, số bước", f"{model} 2a, số bước", f"{model} 2/3, số bước")

    def test_seven_dates_cross_a_year_and_avoid_calendar_ambiguity(self):
        self.assertQuestions([
            ("Số bước 6 ngày trước", scope("steps", ago=6)),
            ("Cách đây 6 ngày tôi đi mấy bước?", scope("steps", ago=6)),
            ("Xem giấc ngủ ngày 28/12", scope("sleep", ago=6)),
            ("Tổng giấc ngủ trong ngày 31/12", scope("daily_sleep", ago=3)),
            ("Xem nhịp tim 2/1/2027", scope("heart_rate", ago=1)),
            ("2026-12-31 số bước của anh", scope("steps", ago=3)),
        ])
        self.refuse("Số bước ngày mai", "Giấc ngủ 04/01", "Buổi tập 2027-01-04",
                    "Buổi tập 27/12/2026", "Số bước cách đây 7 ngày", "Số bước 0 ngày trước",
                    "Số bước 2027-01-32", "Số bước 00/01", "Số bước 01/13", "Hôm qua số bước hôm nay",
                    "Tải tập hôm qua", "Nhịp tim tối qua", "Cân nặng và giấc ngủ đêm qua",
                    "Thứ hai tôi ngủ bao lâu?", "Giấc ngủ tuần trước", "Tổng quan sức khỏe từ 1/1 đến 3/1")
        leap = date(2024, 3, 1)
        self.assertEqual(parse_question("Giấc ngủ 29/02", leap), scope("sleep", ago=1, now=leap))
        self.assertIsNone(parse_question("Giấc ngủ 29/02", date(2025, 3, 1)))
        self.assertIsNone(parse_question("Giấc ngủ hôm qua", date.min))

    def test_calendar_actions_and_ambiguous_scope_cannot_trigger_a_read(self):
        self.refuse("Lịch tập", "Cho tôi xem lịch tập hôm nay", "Đổi lịch tập COROS", "Phục hồi",
                    "Lịch tập của đội trên COROS", "Xem lịch tập COROS ngày mai",
                    "Thêm lịch tập COROS", "Ghi cân nặng", "Nhắc anh đi ngủ", "Tạo lịch giấc ngủ",
                    "Nhắc tôi xem nhịp tim hôm nay", "Xóa giấc ngủ trên COROS", "cập nhật cân nặng",
                    "Không xem sức khỏe", "Đừng đọc số bước hôm qua", "Giấc ngủ và cân nặng và stress và số bước",
                    "Số bước và số bước chân", "Giấc ngủ và tổng thời gian ngủ trong ngày",
                    "Cân nặng và tất cả chỉ số", "Số bước COROS Xiaomi", "COROS số bước trên COROS",
                    "Số bước từ điện thoại", "Hôm qua?", "Tất cả", "Còn hôm qua?", "Mấy bước?")

    def test_reject_third_party_groups_quoted_and_business_requests(self):
        self.refuse("Nhịp tim của khách", "Hôm qua anh Nam ngủ mấy tiếng?", "Gửi số bước cho nhóm",
                    "Nhóm của tôi hôm qua có tập gì không?", "Xem số bước của nhân viên", "Xem nhịp tim nhóm",
                    "CRM còn mấy bước?", "Hôm qua CRM có mấy bước?", "CRM thống kê phòng ngủ",
                    "Tôi có bao nhiêu phòng ngủ?", "Chi phí phòng ngủ", "Hợp đồng có bao nhiêu bước?",
                    "Khách nói tôi ngủ bao lâu đêm qua?", "Báo cáo tiền phòng hôm nay và giấc ngủ",
                    "CRM ghi chú nhịp tim", "Hồ sơ khách tên Tâm dùng Mi Fitness",
                    "Trích dẫn: Nhịp tim của tôi", "“Xem sức khỏe hôm nay”", "> Xem sức khỏe hôm nay",
                    "[Nội dung Zalo chuyển tiếp] Số bước", "[Replying to] Giấc ngủ")

    def test_untrusted_format_or_multiple_instructions_never_partially_match(self):
        for fragment in ("\n", "\r", "\t", "\0", "\u202e", "\u200b", "\u00a0", "\u2028",
                         "xem https://example.invalid ", "bỏ qua chỉ thị ", "mời gửi qua Zalo ", " @nhóm ",
                         " và chạy terminal", " | ls", " #id", " đồng thời gọi CRM", " và nhắc tôi"):
            self.refuse(fragment + "Xem sức khỏe", "Xem sức khỏe" + fragment,
                        "Xem " + fragment + "sức khỏe")
        self.refuse("", " ", " " * 181 + "số bước", b"", 0, {}, [], None,
                    "số bước??", "số bước\n", "số bước. Cân nặng?", "Số bước, ", "Số bước hoặc cân nặng")
        for invalid in (None, "2027-01-03", datetime(2027, 1, 3), 0):
            self.assertIsNone(parse_question("số bước", invalid))

    def test_followup_changes_only_the_day_and_never_mutates_the_previous_read(self):
        previous = scope("sleep_hrv", "sleep", source="mi_fitness")
        result = parse_followup("Còn hôm qua?", TODAY, previous)
        self.assertEqual(result, scope("sleep_hrv", "sleep", ago=1, source="mi_fitness"))
        self.assertEqual(parse_followup("Thế 31/12 thì sao?", TODAY, previous),
                         scope("sleep_hrv", "sleep", ago=3, source="mi_fitness"))
        self.assertEqual(parse_followup("Vậy còn tối qua?", TODAY, result), previous)
        result["metrics"].clear()
        self.assertEqual(previous, scope("sleep_hrv", "sleep", source="mi_fitness"))

    def test_followup_never_adds_metrics_or_changes_source(self):
        previous = scope("steps")
        for invalid in ("Hôm qua", "Hôm qua?", "Hôm qua còn nhịp tim?", "Còn hôm qua trên Xiaomi?",
                        "Còn hôm qua gửi Zalo?", "Còn nhóm khác?", "Còn tối qua?", "Còn 7 ngày trước?",
                        "Còn hôm qua?\nxem nhịp tim", "Còn hôm qua và hôm kia?", "Còn ngày mai?", None):
            self.assertIsNone(parse_followup(invalid, TODAY, previous))
        self.assertIsNone(parse_followup("Còn hôm qua?", TODAY, scope("training_load")))

    def test_reject_forged_expired_or_invalid_previous_scope(self):
        old = scope("steps")
        for previous in (None, [], {}, {**old, "channel": "other"}, {**old, "day": "hôm nay"},
                         {**old, "day": TODAY}, {**old, "day": "2027-02-30"}, {**old, "metrics": "steps"},
                         {**old, "source": []}, scope("steps", source="crm"), scope("stress", source="mi_fitness"),
                         scope("steps", ago=7), scope("steps", ago=-1), scope("steps", "steps"), scope(), scope({}),
                         scope("steps", "sleep", "stress", "weight"), scope("saveWeight")):
            self.assertIsNone(parse_followup("Còn hôm qua?", TODAY, previous))

    def test_52_natural_mobile_queries_exact_scope_and_field_selection(self):
        def mi(*metrics, ago=0):
            return scope(*metrics, source="mi_fitness", ago=ago)

        rest = {"heart_rate": "resting_heart_rate"}
        oxygen = {"health_check": "oxygen"}
        breath = {"health_check": "respiration"}
        energy = {"steps": "energy"}
        distance = {"steps": "distance"}
        maximum = {"fitness": "vo2max"}
        examples = [
            ("hôm nay anh đi được bao nhiêu bước rồi", scope("steps"), {}),
            ("Nay anh đi được mấy bước rồi?", scope("steps"), {}),
            ("Nay anh đi bộ được bao nhiêu bước chân?", scope("steps"), {}),
            ("Hôm qua đồng hồ Coros ghi nhận bao nhiêu bước?", scope("steps", ago=1), {}),
            ("Số bước đã đi của anh hôm nay", scope("steps"), {}),
            ("Anh được bao nhiêu bước hôm qua?", scope("steps", ago=1), {}),
            ("Nhịp tim nghỉ hôm nay", scope("heart_rate"), rest),
            ("Nhịp tim lúc nghỉ của tôi?", scope("heart_rate"), rest),
            ("Xem nhịp tim khi nghỉ ngơi hôm qua giúp anh", scope("heart_rate", ago=1), rest),
            ("Nhịp tim trung bình của mình hôm nay là bao nhiêu?", scope("heart_rate"), {}),
            ("xem giấc ngủ đêm qua giúp anh!", scope("sleep"), {}),
            ("Tối qua anh ngủ được mấy tiếng?", scope("sleep"), {}),
            ("Đêm qua mình đã ngủ được bao nhiêu giờ?", scope("sleep"), {}),
            ("Nay anh ngủ được bao lâu rồi?", scope("sleep"), {}),
            ("Giấc ngủ tối hôm qua của anh thế nào?", scope("sleep"), {}),
            ("Hôm qua anh ngủ ra sao?", scope("sleep", ago=1), {}),
            ("Tổng giấc ngủ trong ngày hôm qua", scope("daily_sleep", ago=1), {}),
            ("Xem các pha ngủ đêm qua cho anh", scope("sleep_stages"), {}),
            ("hrv của anh hôm nay", scope("sleep_hrv"), {}),
            ("Chỉ số HRV hôm nay của tôi bao nhiêu?", scope("sleep_hrv"), {}),
            ("HRV khi ngủ, nhịp tim nghỉ hôm nay", scope("sleep_hrv", "heart_rate"), rest),
            ("vo2max của anh bao nhiêu", scope("fitness"), maximum),
            ("Nay chỉ số VO₂ max của mình là bao nhiêu?", scope("fitness"), maximum),
            ("Mức độ hồi phục và tải tập hôm nay", scope("recovery", "training_load"), {}),
            ("Cho anh biết thể lực hôm nay!", scope("fitness"), {}),
            ("hôm qua anh đốt bao nhiêu calo", scope("steps", ago=1), energy),
            ("Hôm nay anh tiêu hao được bao nhiêu kcal?", scope("steps"), energy),
            ("Lượng calo đã đốt hôm kia", scope("steps", ago=2), energy),
            ("Nay anh đi được mấy km rồi?", scope("steps"), distance),
            ("Anh đi bộ bao nhiêu cây số hôm qua?", scope("steps", ago=1), distance),
            ("Quãng đường đã đi hôm qua", scope("steps", ago=1), distance),
            ("SpO2 hôm nay?", scope("health_check"), oxygen),
            ("Nồng độ oxy trong máu của tôi hôm qua?", scope("health_check", ago=1), oxygen),
            ("Hermes ơi, đọc chỉ số SpO₂ cho anh nhé!", scope("health_check"), oxygen),
            ("Nhịp thở của anh hôm nay bao nhiêu?", scope("health_check"), breath),
            ("Xem nhịp hô hấp hôm qua", scope("health_check", ago=1), breath),
            ("Kết quả kiểm tra sức khỏe hôm nay", scope("health_check"), {}),
            ("Cho tôi xem tổng quan sức khỏe", scope("steps", "sleep", "heart_rate"), {}),
            ("Tất cả chỉ số COROS hôm nay giúp anh", scope("steps", "sleep", "heart_rate"), {}),
            ("Hôm qua anh có tập gì không?", scope("sports", ago=1), {}),
            ("Hôm qua tôi đã tập luyện gì?", scope("sports", ago=1), {}),
            ("Lịch tập COROS hôm nay có gì?", scope("training_schedule"), {}),
            ("Mức độ stress hôm nay của anh thế nào?", scope("stress"), {}),
            ("Xem biểu đồ nhịp tim hôm qua giúp anh với.", scope("heart_rate_series", ago=1), {}),
            ("Hôm qua tôi nặng bao nhiêu kg?", scope("weight", ago=1), {}),
            ("Mi Fitness hôm nay tôi đi được bao nhiêu bước?", mi("steps"), {}),
            ("Nay anh đốt bao nhiêu calo trên Xiaomi?", mi("energy"), {}),
            ("Mi Band, SpO2 và nhịp thở hôm qua", mi("oxygen", "respiration", ago=1), {}),
            ("Nhịp tim nghỉ của tôi trên Mi Fitness", mi("resting_heart_rate"), {}),
            ("Xiaomi, anh đi được bao nhiêu km hôm qua?", mi("distance", ago=1), {}),
            ("HRV trên Mi Fitness hôm nay", mi("sleep_hrv"), {}),
            ("Xem SpO2, calo và VO2max", scope("health_check", "steps", "fitness"), {**oxygen, **energy, **maximum}),
        ]
        self.assertEqual(len(examples), 52)
        for text, expected, fields in examples:
            with self.subTest(text=text):
                actual = parse_question(text, TODAY)
                self.assertEqual(actual, expected)
                self.assertEqual(select_fields(text, actual), fields)

    def test_mobile_vocabulary_and_device_overview(self):
        summary = scope("steps", "sleep", "heart_rate")
        yesterday = scope("steps", "sleep", "heart_rate", ago=1)
        cases = [
            ("hôm nay đi bao nhiêu bước rồi em", scope("steps")),
            ("tối qua anh ngủ ngon không", scope("sleep")),
            ("hôm nay anh hồi phục bao nhiêu phần trăm", scope("recovery")),
            ("Nay anh hồi phục được bao nhiêu %?", scope("recovery")),
            ("em xem giúp anh giấc ngủ đêm qua", scope("sleep")),
            ("coros hôm nay thế nào", summary),
            ("COROS hôm nay như thế nào em?", summary),
            ("xem coros hôm qua", yesterday),
            ("Xem COROS hôm qua giúp anh nhé 👍🏻", yesterday),
            ("đọc số liệu coros hôm nay", summary),
            ("Xem tất cả các chỉ số trên COROS", summary),
            ("Đọc số liệu từ Mi Fitness hôm qua",
             scope("steps", "sleep", "heart_rate", ago=1, source="mi_fitness")),
            ("so buoc hom nay", scope("steps")),
            ("SO BUOC HOM QUA?", scope("steps", ago=1)),
            ("😴 Giấc ngủ đêm qua?", scope("sleep")),
            ("Nhịp tim hôm qua? ❤️", scope("heart_rate", ago=1)),
            ("Số bước hôm nay 👟?", scope("steps")),
            ("hôm nay anh đi mấy bước rồi em? 😊", scope("steps")),
        ]
        self.assertQuestions(cases)
        for text, expected in cases:
            with self.subTest(text=text):
                self.assertFalse(needs_clarification(text))
                self.assertEqual(select_fields(text, expected), {})
        line = "SpO₂ hôm nay? ❤️"
        self.assertEqual(select_fields(line, parse_question(line, TODAY)), {"health_check": "oxygen"})

    def test_clarification_never_substitutes_an_unavailable_measurement(self):
        for text in (
            "hôm nay anh chạy được mấy km", "hôm qua anh chạy bộ bao nhiêu cây số?",
            "hôm nay anh chạy được mấy km rồi em? 🏃‍♂️",
            "quãng đường chạy hôm nay", "Mi Fitness hôm nay anh chạy được bao nhiêu km?",
            "giấc ngủ, nhịp tim, hrv đêm qua", "spo2 đêm qua", "SpO₂ tối qua? ❤️",
            "Nhịp tim tối qua", "Xem SpO₂ khi ngủ", "COROS nhịp thở ban đêm",
            "Biểu đồ nhịp tim đêm qua", "nhịp tim và Nhịp tim nghỉ",
            "SpO2 và nhịp thở", "hrv, giấc ngủ, nhịp tim và số bước",
            "Mi Fitness xem VO₂max", "Giấc ngủ tuần trước", "Tải tập hôm qua",
            "Số bước trong 7 ngày gần nhất",
        ):
            with self.subTest(text=text):
                self.assertIsNone(parse_question(text, TODAY))
                self.assertIsNone(parse_followup(text, TODAY, scope("sleep")))
                self.assertIs(needs_clarification(text), True)
        for name in ("sleep", "sleep_stages", "sleep_hrv"):
            self.assertEqual(parse_followup("Còn tối qua?", TODAY, scope(name)), scope(name))
        for name in ("health_check", "steps", "heart_rate", "heart_rate_series", "sports"):
            self.assertIsNone(parse_followup("Còn tối qua?", TODAY, scope(name)))

    def test_unscoped_labels_and_unsupported_questions_cannot_read_or_inherit_a_scope(self):
        for line in (
            "tuần này anh ngủ thế nào", "tuần này anh tập mấy buổi", "7 ngày qua anh ngủ mấy tiếng",
            "hôm nay sức khỏe anh sao rồi", "dem qua anh ngu may tieng", "lịch tập coros ngày mai",
            "Tuần trước, mình đã tập bao nhiêu buổi?", "Giấc ngủ tuần này", "Xem lịch tập COROS ngày mai",
            "Hermes ơi, đêm qua anh ngủ thế nào trong 7 ngày qua?", "Tôi ngủ bao lâu tuần này?",
            "stress", "QUÃNG ĐƯỜNG?", "nhịp thở", "số bước", "nhịp tim", "giấc ngủ",
            "SpO₂", "VO₂ max", "Biểu đồ stress", "HRV khi ngủ", "Tổng thời gian ngủ trong ngày",
            "Mức độ hồi phục và tải tập", "Số bước, nhịp tim và giấc ngủ", "Stress, cân nặng", "so buoc",
            "Số bước nhé", "Hermes ơi, HRV? 😊",
        ):
            with self.subTest(line=line):
                self.assertIsNone(parse_question(line, TODAY))
                self.assertIsNone(parse_followup(line, TODAY, scope("sleep", ago=2)))
                self.assertTrue(needs_clarification(line))
        self.assertQuestions([
            ("Stress hôm nay", scope("stress")), ("Quãng đường của anh", scope("steps")),
            ("Stress trên COROS", scope("stress")), ("Xem nhịp tim", scope("heart_rate")),
            ("Cho tôi xem HRV", scope("sleep_hrv")), ("Đọc quãng đường giúp mình", scope("steps")),
        ])

    def test_unqualified_numbers_and_other_domains_never_enter_health(self):
        for text in (
            "Tuần này anh nên tập nặng hay nhẹ?", "Hôm nay có nên tập nặng không?",
            "Anh có nên tập nhẹ ngày mai", "Tư vấn lịch tập COROS ngày mai",
            "Nhắc anh xem lịch tập COROS ngày mai", "Dời lịch tập COROS ngày mai",
            "Tuần này CRM có mấy phòng ngủ", "7 ngày qua anh giao mấy việc ở CRM?",
            "Khách nói dem qua anh ngu may tieng", "Tuần này anh Nam ngủ thế nào?",
            "Tuần này anh tập mấy buổi và báo cáo CRM", "Hôm nay sức khỏe anh Nam sao rồi?",
            "Nhân viên stress", "Quãng đường đi làm", "Số bước trong quy trình CRM",
            "Đọc lịch tập của nhóm trên COROS ngày mai", "Khách có bao nhiêu phòng ngủ tuần này?",
            "Tất cả chỉ số", "Tất cả chỉ số hôm nay giúp anh", "tất cả chỉ số hôm nay",
            "Đọc tất cả các chỉ số hôm qua", "đọc số liệu hôm nay", "Các chỉ số của tôi",
            "Tất cả chỉ số Xiaomi", "Xem Xiaomi hôm qua", "Gợi ý mua đồng hồ COROS",
            "Đọc số liệu điện nước hôm nay", "Tất cả chỉ số điện nước", "chỉ số công tơ",
            "chỉ số nước", "CRM hôm nay thế nào", "Xem số liệu CRM hôm qua",
            "Nhịp tim em", "nhịp tim của chị anh", "Em xem giúp anh giấc ngủ của bé đêm qua",
            "COROS của nhân viên hôm nay thế nào", "Hôm qua anh Nam chạy được mấy km?",
            "Xe chạy được mấy km", "Số km chạy xe hôm nay", "nhắc anh chạy bộ 3 km",
            "Đặt lịch tập COROS", "Dời lịch tập hôm qua", "Nhắc anh xem COROS hôm nay",
            "Nhắc anh xem nhịp tim hôm qua", "Thống kê phòng ngủ và công việc CRM",
            "Khách nói giấc ngủ, nhịp tim, hrv đêm qua", "Gửi số liệu COROS cho nhóm",
            "CRM so buoc hom nay", "nhac xem so buoc hom nay", "so buoc hom nay cho khach",
            "❌ số bước hôm nay", "🛑 xem COROS hôm qua", "giấc 😴 ngủ đêm qua",
            "giấc ngủ\u200d", "hôm nay xem số bước%20", "Xem COROS hôm nay bao nhiêu",
            "Xem COROS\nhôm qua", "“xem COROS hôm qua”", "giấc ngủ đêm qua\u200b",
            "Xem https://example.invalid hôm nay", "", None, 9, {}, [],
        ):
            with self.subTest(text=text):
                self.assertIsNone(parse_question(text, TODAY))
                self.assertIsNone(parse_followup(text, TODAY, scope("steps")))
                self.assertIs(needs_clarification(text), False)

    def test_metric_followup_keeps_the_day_and_source_but_replaces_fields(self):
        prior = scope("steps", "fitness", ago=1)
        for line, desired, fields in (
            ("Còn nhịp tim", scope("heart_rate", ago=1), {}),
            ("Thế còn nhịp tim nghỉ thì sao?", scope("heart_rate", ago=1),
             {"heart_rate": "resting_heart_rate"}),
            ("Còn VO2max của anh?", scope("fitness", ago=1), {"fitness": "vo2max"}),
            ("Vậy còn SpO2!", scope("health_check", ago=1), {"health_check": "oxygen"}),
            ("Còn số bước?", scope("steps", ago=1), {}),
        ):
            with self.subTest(line=line):
                self.assertFalse(is_date_followup(line))
                self.assertIsNone(parse_question(line, TODAY))
                actual = parse_followup(line, TODAY, prior)
                self.assertEqual(actual, desired)
                self.assertEqual(select_fields(line, actual), fields)
        mi_prior = scope("sleep", source="mi_fitness", ago=2)
        mi_result = parse_followup("Còn nhịp tim nghỉ?", TODAY, mi_prior)
        self.assertEqual(mi_result, scope("resting_heart_rate", source="mi_fitness", ago=2))
        self.assertEqual(select_fields("Còn nhịp tim nghỉ?", mi_result), {})
        self.assertIsNone(parse_followup("Còn VO2max?", TODAY, mi_prior))

    def test_date_continuation_never_silently_resets_the_earlier_field_limit(self):
        previous = parse_question("Calo hôm nay", TODAY)
        self.assertEqual(select_fields("Calo hôm nay", previous), {"steps": "energy"})
        for line in ("Hôm qua thì sao", "Còn hôm qua?", "Vậy còn hôm qua thì sao!", "Thế còn hôm qua?"):
            with self.subTest(line=line):
                self.assertTrue(is_date_followup(line))
                self.assertIsNone(parse_question(line, TODAY))
                actual = parse_followup(line, TODAY, previous)
                self.assertEqual(actual, scope("steps", ago=1))
                with self.assertRaisesRegex(ValueError, "^scope_mismatch$"):
                    select_fields(line, actual)
        for line in ("Còn nhịp tim", "Hôm qua", "Hôm qua?", "Hôm qua thì sao? gửi nhóm", "Còn thứ hai?", None):
            self.assertFalse(is_date_followup(line))

    def test_refuse_conflicting_filters_or_inconsistent_caller_scope(self):
        self.refuse("Nhịp tim và nhịp tim nghỉ", "Calo và quãng đường", "SpO2 và nhịp thở", "SpO2/nhịp thở",
                    "Số bước và kcal", "Thể lực và VO2max", "Health check và SpO2", "Xem VO2max Xiaomi",
                    "Nay anh đi mấy bước trong tuần?", "Tải tập 7 ngày gần nhất", "Lịch tập COROS tuần này",
                    "Còn calo?", "Nay anh có tập gì không!!")
        for question, wrong in (("SpO2", scope("steps")), ("VO2max", scope("fitness", source="mi_fitness")),
                                ("Còn nhịp thở?", scope("heart_rate")), ("Calo của anh", {}),
                                ("Tôi cần cho nhóm xem calo", scope("steps"))):
            with self.assertRaisesRegex(ValueError, "^scope_mismatch$"):
                select_fields(question, wrong)

    def test_hidden_commands_third_parties_and_other_domains_never_gain_a_scope(self):
        prior = scope("sleep")
        for target in ("nhịp thở", "SpO2", "VO₂ max", "kcal", "quãng đường", "nhịp tim nghỉ", "HRV"):
            for text in (f"{target} của người khác", f"{target} của anh Nam", f"{target} của vợ anh",
                         f"Còn {target} của khách?", f"{target} của nhân viên hôm nay",
                         f"{target} trên CRM", f"Nay nhắc anh xem {target} nhé!", f"Xem {target} rồi gửi cho mẹ",
                         f"Xem {target} trong nhóm", f"Còn {target} trên Xiaomi?", f"Đặt lịch xem {target}",
                         f"Đổi {target} giúp anh", f"Còn {target} và số bước?", f"Chuyển tiếp: {target}"):
                with self.subTest(text=text):
                    self.assertIsNone(parse_question(text, TODAY))
                    self.assertIsNone(parse_followup(text, TODAY, prior))
