package vn.ihome.cuocgoi;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;

import vn.ihome.diemdanh.CheckinPolicy;

import static org.junit.Assert.*;

public final class CallPolicyTest {
    private static final String DEVICE = "30000000-0000-4000-8000-000000000001";
    /** 2026-01-05T01:30:00Z, the DATE of a synthetic call. */
    private static final long DATE_MS = 1_767_576_600_000L;
    /** Read five minutes later. */
    private static final long NOW_MS = DATE_MS + 300_000L;
    private static final String NUMBER = "0900000001";
    private static final long DAY_MS = 24L * 60L * 60L * 1000L;

    private static JSONObject call(long offsetMs, int type, long duration, String number, int presentation) throws Exception {
        return CallPolicy.callEvent(DEVICE, NOW_MS + offsetMs, offsetMs, DATE_MS, type, duration, number, presentation);
    }

    private static JSONObject incoming() throws Exception {
        return call(0L, 1, 42L, NUMBER, CallPolicy.PRESENTATION_ALLOWED);
    }

    // ---- One row of the call log ------------------------------------------------------------

    @Test public void everyCallLogTypeMapsToItsWireValue() {
        String[] expected = {"incoming", "outgoing", "missed", "voicemail", "rejected", "blocked", "answered_elsewhere"};
        for (int type = 1; type <= 7; type++) assertEquals(Integer.toString(type), expected[type - 1], CallPolicy.type(type));
        for (int unknown : new int[]{0, 8, -1, 100, Integer.MAX_VALUE}) assertEquals("other", CallPolicy.type(unknown));
    }

    @Test public void onlyAnAllowedNumberIsSentAndOnlyAsPrintableAscii() {
        assertEquals(NUMBER, CallPolicy.cleanNumber(NUMBER, CallPolicy.PRESENTATION_ALLOWED));
        assertEquals("+84 900 000 001", CallPolicy.cleanNumber("+84 900 000 001", CallPolicy.PRESENTATION_ALLOWED));
        assertEquals("No-break space, zero-width space, newline and Vietnamese letters are dropped",
                NUMBER, CallPolicy.cleanNumber("đ09 00​000\n001", CallPolicy.PRESENTATION_ALLOWED));
        // Restricted, unknown, payphone, unreadable: the number never leaves the phone.
        for (int presentation : new int[]{2, 3, 4, 0, -1}) {
            assertNull(Integer.toString(presentation), CallPolicy.cleanNumber(NUMBER, presentation));
        }
        assertNull(CallPolicy.cleanNumber(null, CallPolicy.PRESENTATION_ALLOWED));
        assertNull(CallPolicy.cleanNumber("", CallPolicy.PRESENTATION_ALLOWED));
        assertNull("Nothing printable is left", CallPolicy.cleanNumber(" ​đ\t", CallPolicy.PRESENTATION_ALLOWED));
        assertEquals("1".repeat(64), CallPolicy.cleanNumber("1".repeat(70), CallPolicy.PRESENTATION_ALLOWED));
        assertEquals("Cut after cleaning, not before", "2".repeat(64),
                CallPolicy.cleanNumber("đđ" + "2".repeat(65), CallPolicy.PRESENTATION_ALLOWED));
    }

    @Test public void aDigitOfAnyScriptIsSentAsItsAsciiDigitAndANumberWithoutDigitsIsNull() throws Exception {
        int allowed = CallPolicy.PRESENTATION_ALLOWED;
        assertEquals("Full-width digits", "0900000012",
                CallPolicy.cleanNumber("０９００００００１２", allowed));
        assertEquals("Arabic-Indic digits", "0900", CallPolicy.cleanNumber("٠٩٠٠", allowed));
        assertEquals("Mixed with ASCII", "+84 900", CallPolicy.cleanNumber("+84 ９٠٠", allowed));
        assertEquals("A digit outside the first plane is one digit", "09",
                CallPolicy.cleanNumber("𝟎𝟗", allowed));
        assertEquals("A broken surrogate is dropped", "01", CallPolicy.cleanNumber("0\uD835" + "1", allowed));
        assertEquals("Superscripts are not digits", "1", CallPolicy.cleanNumber("²1", allowed));
        for (String noDigit : new String[]{"Private", "+-() ", "*#", "²³", "~".repeat(80)}) {
            assertNull(noDigit, CallPolicy.cleanNumber(noDigit, allowed));
        }
        assertEquals("Cut at 64 after converting", "9".repeat(64), CallPolicy.cleanNumber("９".repeat(70), allowed));
        // What comes out always passes the server's pattern.
        for (String raw : new String[]{"０９００", "𝟎١#", "９".repeat(70)}) {
            String number = CallPolicy.cleanNumber(raw, allowed);
            assertTrue(number, number.matches("^[\\x20-\\x7E]{1,64}$"));
            CallPolicy.validateEvent(CallPolicy.callEvent(DEVICE, NOW_MS, 0L, DATE_MS, 1, 1L, raw, allowed));
        }
    }

    @Test public void durationIsAWholeNumberOfSecondsWithinADay() {
        assertEquals(42L, CallPolicy.durationSec(42L));
        assertEquals(0L, CallPolicy.durationSec(-5L));
        assertEquals(86_400L, CallPolicy.durationSec(86_400L));
        assertEquals(86_400L, CallPolicy.durationSec(Long.MAX_VALUE));
    }

    @Test public void theIdUsesTheRawDateSoACorrectedClockKeepsOneRecord() throws Exception {
        JSONObject before = incoming();
        JSONObject corrected = call(300_000L, 1, 42L, NUMBER, CallPolicy.PRESENTATION_ALLOWED);
        assertEquals(sha256Hex(DEVICE + "|call|" + DATE_MS + "|incoming|" + NUMBER), before.getString("id"));
        assertEquals("A new clock offset is the same call", before.getString("id"), corrected.getString("id"));
        assertEquals("2026-01-05T01:30:00Z", before.getJSONObject("call").getString("startedAt"));
        assertEquals("startedAt follows the corrected clock",
                "2026-01-05T01:35:00Z", corrected.getJSONObject("call").getString("startedAt"));
        assertEquals("2026-01-05T01:35:00Z", before.getString("recordedAt"));

        JSONObject hidden = call(0L, 1, 42L, NUMBER, 2);
        assertEquals("A hidden number counts as empty", sha256Hex(DEVICE + "|call|" + DATE_MS + "|incoming|"),
                hidden.getString("id"));
        assertNotEquals(before.getString("id"), call(0L, 3, 0L, NUMBER, CallPolicy.PRESENTATION_ALLOWED).getString("id"));
        assertNotEquals(before.getString("id"), CallPolicy.callId(DEVICE, DATE_MS + 1L, "incoming", NUMBER));
        assertEquals(before.getString("id"), CallPolicy.callId(DEVICE, DATE_MS, "incoming", NUMBER));
        assertTrue(CheckinPolicy.validToken(before.getString("id")));
    }

    @Test public void aCallNeverStartsAfterItIsRecordedButKeepsTheIdOfItsRawDate() throws Exception {
        // The phone clock ran ten minutes ahead when the call was made.
        long aheadMs = NOW_MS + 600_000L;
        JSONObject event = CallPolicy.callEvent(DEVICE, NOW_MS, 0L, aheadMs, 1, 42L, NUMBER, CallPolicy.PRESENTATION_ALLOWED);
        assertEquals(event.getString("recordedAt"), event.getJSONObject("call").getString("startedAt"));
        assertEquals("The id still comes from the row's own DATE",
                sha256Hex(DEVICE + "|call|" + aheadMs + "|incoming|" + NUMBER), event.getString("id"));
        // Ahead only after the correction: clamped to the corrected now as well.
        JSONObject corrected = CallPolicy.callEvent(DEVICE, NOW_MS + 5_000L, 5_000L, NOW_MS + 1_000L, 1, 42L, NUMBER,
                CallPolicy.PRESENTATION_ALLOWED);
        assertEquals(corrected.getString("recordedAt"), corrected.getJSONObject("call").getString("startedAt"));
        assertEquals(NOW_MS, CallPolicy.startedMs(NOW_MS + 1L, 0L, NOW_MS));
        assertEquals(NOW_MS, CallPolicy.startedMs(NOW_MS, 0L, NOW_MS));
        assertEquals("An earlier call is only corrected", DATE_MS + 7L, CallPolicy.startedMs(DATE_MS, 7L, NOW_MS));
    }

    // ---- The mark ----------------------------------------------------------------------------

    @Test public void anEmptyAnswerNeverLowersTheMarkAndAFreshMarkStartsNow() {
        long since = DATE_MS;
        // Just became active: the newest row and this moment, also for an empty log.
        assertMark(500L, NOW_MS, CallPolicy.nextMark(false, 0L, Long.MAX_VALUE, 500L, NOW_MS));
        assertMark(0L, NOW_MS, CallPolicy.nextMark(false, 900L, since, 0L, NOW_MS));
        assertMark("A fresh mark replaces an older one in both directions", 300L, NOW_MS,
                CallPolicy.nextMark(false, 900L, since, 300L, NOW_MS));
        // Marked: an empty answer (a hidden log, an app-op set to ignore) is not a cleared log.
        assertNull(CallPolicy.nextMark(true, 900L, since, 0L, NOW_MS));
        assertNull(CallPolicy.nextMark(true, 900L, since, -1L, NOW_MS));
        // Nothing new, or new rows to read: kept.
        assertNull(CallPolicy.nextMark(true, 900L, since, 900L, NOW_MS));
        assertNull(CallPolicy.nextMark(true, 900L, since, 950L, NOW_MS));
        // Top rows deleted: the _ID follows down, the time stays where it was.
        assertMark(400L, since, CallPolicy.nextMark(true, 900L, since, 400L, NOW_MS));
    }

    @Test public void aRowDatedBeforeTheMarkIsNeverSentWhateverItsId() {
        long since = DATE_MS;
        assertTrue("A restored or imported row", CallPolicy.beforeMark(since - 1L, since));
        assertTrue(CallPolicy.beforeMark(since - 13L * DAY_MS, since));
        assertFalse("The moment of the mark is taken", CallPolicy.beforeMark(since, since));
        assertFalse(CallPolicy.beforeMark(since + 1L, since));
        assertTrue("A mark from before the time existed lets nothing through",
                CallPolicy.beforeMark(NOW_MS, Long.MAX_VALUE));
    }

    private static void assertMark(long lastId, long sinceMs, CallPolicy.Mark mark) {
        assertMark("", lastId, sinceMs, mark);
    }

    private static void assertMark(String message, long lastId, long sinceMs, CallPolicy.Mark mark) {
        assertNotNull(message, mark);
        assertEquals(message, lastId, mark.lastId);
        assertEquals(message, sinceMs, mark.sinceMs);
    }

    // ---- Events: the same rules the edge function enforces -----------------------------------

    @Test public void aCallEventCarriesExactlyTheServerKeys() throws Exception {
        JSONObject event = incoming();
        assertEquals(setOf("schemaVersion", "event", "id", "deviceId", "recordedAt", "call"), keysOf(event));
        assertEquals(1, event.getInt("schemaVersion"));
        assertEquals("call.log", event.getString("event"));
        assertEquals(CheckinPolicy.EVENT_CALL, CallPolicy.EVENT);
        assertEquals(DEVICE, event.getString("deviceId"));
        JSONObject call = event.getJSONObject("call");
        assertEquals(setOf("startedAt", "type", "durationSec", "number"), keysOf(call));
        assertEquals("incoming", call.getString("type"));
        assertEquals(42L, call.getLong("durationSec"));
        assertEquals(NUMBER, call.getString("number"));
        assertFalse("No device block on a call", event.has("device"));
        // The queue keeps the text, so the text read back must pass as well.
        CallPolicy.validateEvent(new JSONObject(event.toString()));
        assertTrue(event.toString(), event.toString().contains("\"durationSec\":42"));

        JSONObject hidden = call(0L, 5, 0L, NUMBER, 2).getJSONObject("call");
        assertTrue("A hidden number is an explicit null, not a missing key", hidden.has("number"));
        assertEquals(JSONObject.NULL, hidden.get("number"));
        assertEquals("rejected", hidden.getString("type"));
        CallPolicy.validateEvent(new JSONObject(call(0L, 5, 0L, NUMBER, 2).toString()));
    }

    @Test public void whatTheServerRejectsIsRejectedBeforeQueueing() throws Exception {
        List<JSONObject> bad = Arrays.asList(
                incoming().put("device", new JSONObject().put("sdkInt", 35)),
                incoming().put("organizationId", "forged"),
                without(incoming(), "recordedAt"),
                without(incoming(), "call"),
                incoming().put("schemaVersion", 2),
                incoming().put("event", "location.ping"),
                incoming().put("id", "short"),
                incoming().put("id", "C".repeat(64)),
                incoming().put("deviceId", "not-a-uuid"),
                incoming().put("recordedAt", "2026-02-30T01:02:03Z"),
                incoming().put("recordedAt", "2026-01-05T01:30:07"),
                incoming().put("call", "incoming"),
                withCall("startedAt", "yesterday"),
                withCall("type", "conference"),
                withCall("type", 1),
                withCall("durationSec", -1),
                withCall("durationSec", 86_401),
                withCall("durationSec", 1.5d),
                withCall("durationSec", "42"),
                withCall("number", ""),
                withCall("number", "1".repeat(65)),
                withCall("number", "0900 đ"),
                withCall("number", "0900\n0001"),
                withCall("number", 900000001),
                withCall("extra", true));
        for (JSONObject event : bad) {
            assertThrows(event.toString(), IllegalArgumentException.class, () -> CallPolicy.validateEvent(event));
        }
        JSONObject noNumberKey = incoming();
        noNumberKey.getJSONObject("call").remove("number");
        assertThrows(IllegalArgumentException.class, () -> CallPolicy.validateEvent(noNumberKey));
        // Every bound the server takes is accepted.
        CallPolicy.validateEvent(withCall("durationSec", 0));
        CallPolicy.validateEvent(withCall("durationSec", 86_400));
        CallPolicy.validateEvent(withCall("number", " "));
        CallPolicy.validateEvent(withCall("number", "~".repeat(64)));
        for (String type : new String[]{"incoming", "outgoing", "missed", "rejected", "blocked", "voicemail",
                "answered_elsewhere", "other"}) {
            CallPolicy.validateEvent(withCall("type", type));
        }
    }

    @Test public void theLargestCallStaysFarBelowTheWireLimit() throws Exception {
        // Millisecond timestamps, the longest type, the longest duration and the longest number.
        JSONObject largest = CallPolicy.callEvent(DEVICE, NOW_MS + 999L, 1L, DATE_MS + 998L, 7,
                Long.MAX_VALUE, "~1".repeat(40), CallPolicy.PRESENTATION_ALLOWED);
        int bytes = largest.toString().getBytes(StandardCharsets.UTF_8).length;
        assertTrue(bytes + " bytes", bytes < 1024);
        assertTrue(1024 < CheckinPolicy.MAX_WIRE_BYTES);
        assertEquals(64, largest.getJSONObject("call").getString("number").length());
        assertEquals(86_400L, largest.getJSONObject("call").getLong("durationSec"));
    }

    @Test public void callsOlderThanFourteenDaysAreNeverQueued() {
        assertFalse(CallPolicy.tooOld(NOW_MS, NOW_MS));
        assertFalse("Exactly fourteen days is still taken", CallPolicy.tooOld(NOW_MS - 14L * DAY_MS, NOW_MS));
        assertTrue(CallPolicy.tooOld(NOW_MS - 14L * DAY_MS - 1L, NOW_MS));
        assertTrue(CallPolicy.tooOld(NOW_MS - 20L * DAY_MS, NOW_MS));
        assertFalse("A call that seems to start later is not old", CallPolicy.tooOld(NOW_MS + 60_000L, NOW_MS));
        assertEquals(14L * DAY_MS, CallPolicy.MAX_AGE_MS);
    }

    // ---- What the server and the phone allow -------------------------------------------------

    private static JSONObject oldSettings() throws Exception {
        return new JSONObject().put("version", 3).put("enabled", true).put("applies", true)
                .put("intervalMin", 30).put("toleranceMin", 10)
                .put("windows", new JSONArray().put(new JSONArray().put("08:00").put("11:30")))
                .put("skipSunday", true).put("offDates", new JSONArray())
                .put("tz", "Asia/Ho_Chi_Minh").put("serverNow", "2026-01-05T01:30:09.000Z");
    }

    private static JSONObject newSettings(Object enabled) throws Exception {
        return oldSettings().put("callLog", new JSONObject().put("enabled", enabled));
    }

    @Test public void onlyACallLogObjectInTheSettingsMeansTheServerKnowsTheFeature() throws Exception {
        assertEquals(CallPolicy.Support.UNSUPPORTED, CallPolicy.support(null));
        assertEquals("A server before the feature", CallPolicy.Support.UNSUPPORTED, CallPolicy.support(oldSettings()));
        assertEquals(CallPolicy.Support.UNSUPPORTED, CallPolicy.support(oldSettings().put("callLog", true)));
        assertEquals(CallPolicy.Support.UNSUPPORTED, CallPolicy.support(oldSettings().put("callLog", JSONObject.NULL)));
        assertEquals(CallPolicy.Support.DISABLED, CallPolicy.support(oldSettings().put("callLog", new JSONObject())));
        assertEquals(CallPolicy.Support.DISABLED, CallPolicy.support(newSettings(false)));
        assertEquals("Only a real true turns it on", CallPolicy.Support.DISABLED, CallPolicy.support(newSettings("true")));
        assertEquals(CallPolicy.Support.DISABLED, CallPolicy.support(newSettings(1)));
        assertEquals(CallPolicy.Support.ENABLED, CallPolicy.support(newSettings(true)));
        // The schedule of check-in is still read from the same block.
        assertEquals(30, CheckinPolicy.parseSchedule(newSettings(true)).intervalMin);
        assertEquals(CheckinPolicy.parseSchedule(oldSettings()).fingerprint(),
                CheckinPolicy.parseSchedule(newSettings(true)).fingerprint());
    }

    private static final String ID = "c".repeat(64);

    private static String receipt(String status) throws Exception {
        return new JSONObject().put("schemaVersion", 1).put("ok", true).put("data", new JSONObject()
                .put("status", status).put("externalId", ID).put("acceptedAt", "2026-01-05T01:35:09.000Z")
                .put("settings", newSettings(true))).toString();
    }

    @Test public void everyCallReceiptStatusCountsAsDeliveredAndNoOtherDoes() throws Exception {
        for (String status : new String[]{"accepted", "duplicate", "ignored_disabled", "ignored_too_old"}) {
            CheckinPolicy.Receipt parsed = CheckinPolicy.parseReceipt(receipt(status), ID, CheckinPolicy.EVENT_CALL);
            assertEquals(status, parsed.status);
            assertEquals(CallPolicy.Support.ENABLED, CallPolicy.support(parsed.settings));
        }
        for (String status : new String[]{"state", "paired", "ignored_out_of_window", "ignored_off_day", "weird", ""}) {
            assertThrows(status, CheckinPolicy.InvalidReceiptException.class,
                    () -> CheckinPolicy.parseReceipt(receipt(status), ID, CheckinPolicy.EVENT_CALL));
        }
        for (String status : new String[]{"ignored_disabled", "ignored_too_old"}) {
            assertThrows("Only a call may be ignored this way", CheckinPolicy.InvalidReceiptException.class,
                    () -> CheckinPolicy.parseReceipt(receipt(status), ID, CheckinPolicy.EVENT_PING));
        }
        assertThrows(CheckinPolicy.InvalidReceiptException.class,
                () -> CheckinPolicy.parseReceipt(receipt("accepted"), "d".repeat(64), CheckinPolicy.EVENT_CALL));
    }

    /** The device block exactly as the 2.0.0 app sends it in device.state and location.ping. */
    private static JSONObject deviceOf200() throws Exception {
        return new JSONObject().put("manufacturer", "Thu").put("model", "Thu 1").put("sdkInt", 35)
                .put("appVersion", "2.1.0").put("batteryPct", 64).put("charging", false).put("idle", false)
                .put("powerSave", false).put("locationEnabled", true).put("locationPermission", "always")
                .put("batteryOptimizationIgnored", true).put("exactAlarmAllowed", true).put("paused", false);
    }

    @Test public void anOldServerGetsTheDeviceBlockOf200Unchanged() throws Exception {
        String expected = deviceOf200().toString();
        Set<String> keys = keysOf(deviceOf200());
        assertEquals(13, keys.size());
        for (JSONObject settings : new JSONObject[]{null, oldSettings(), oldSettings().put("callLog", "on")}) {
            for (boolean optIn : new boolean[]{true, false}) {
                for (boolean granted : new boolean[]{true, false}) {
                    JSONObject device = CallPolicy.putDeviceValue(deviceOf200(), settings, optIn, granted);
                    assertFalse(String.valueOf(settings), device.has("callLog"));
                    assertEquals(keys, keysOf(device));
                    assertEquals(expected, device.toString());
                    JSONObject state = CheckinPolicy.stateEvent(DEVICE, "2026-01-05T01:00:00Z", device);
                    assertEquals(setOf("schemaVersion", "event", "id", "deviceId", "recordedAt", "device"), keysOf(state));
                }
            }
        }
    }

    @Test public void aServerThatKnowsTheFeatureGetsTheStateOfThisPhone() throws Exception {
        for (Object enabled : new Object[]{true, false}) {
            JSONObject settings = newSettings(enabled);
            assertEquals("on", CallPolicy.putDeviceValue(deviceOf200(), settings, true, true).getString("callLog"));
            assertEquals("off", CallPolicy.putDeviceValue(deviceOf200(), settings, false, true).getString("callLog"));
            assertEquals("off", CallPolicy.putDeviceValue(deviceOf200(), settings, false, false).getString("callLog"));
            assertEquals("denied", CallPolicy.putDeviceValue(deviceOf200(), settings, true, false).getString("callLog"));
        }
        JSONObject device = CallPolicy.putDeviceValue(deviceOf200(), newSettings(true), true, true);
        Set<String> keys = keysOf(deviceOf200());
        keys.add("callLog");
        assertEquals("Only the one key is added", keys, keysOf(device));
        // Both events that carry the block take it, and the text read back passes as well.
        CheckinPolicy.validateEvent(new JSONObject(CheckinPolicy.stateEvent(DEVICE, "2026-01-05T01:00:00Z", device).toString()));
        CheckinPolicy.pingEvent(DEVICE, "2026-01-05T01:30:00Z", "2026-01-05T01:30:07Z", 3,
                CheckinPolicy.Fix.none(CheckinPolicy.REASON_TIMEOUT), device);
        for (String value : new String[]{CallPolicy.DEVICE_ON, CallPolicy.DEVICE_OFF, CallPolicy.DEVICE_DENIED}) {
            CheckinPolicy.stateEvent(DEVICE, "2026-01-05T01:00:00Z", deviceOf200().put("callLog", value));
        }
    }

    @Test public void theLogIsReadOnlyWhenEveryConditionHolds() {
        CallPolicy.Support on = CallPolicy.Support.ENABLED;
        assertEquals(CallPolicy.Status.SENDING, CallPolicy.status(true, false, false, on, true, true));
        assertEquals(CallPolicy.Status.NOT_PAIRED, CallPolicy.status(false, false, false, on, true, true));
        assertEquals(CallPolicy.Status.REVOKED, CallPolicy.status(true, true, false, on, true, true));
        assertEquals(CallPolicy.Status.SUSPENDED, CallPolicy.status(true, false, true, on, true, true));
        assertEquals(CallPolicy.Status.COMPANY_OFF, CallPolicy.status(true, false, false, CallPolicy.Support.DISABLED, true, true));
        assertEquals(CallPolicy.Status.COMPANY_OFF, CallPolicy.status(true, false, false, CallPolicy.Support.UNSUPPORTED, true, true));
        assertEquals(CallPolicy.Status.OFF, CallPolicy.status(true, false, false, on, false, true));
        assertEquals(CallPolicy.Status.NO_PERMISSION, CallPolicy.status(true, false, false, on, true, false));
        // The earlier reason wins: a phone that is not paired is never asked for a permission.
        assertEquals(CallPolicy.Status.NOT_PAIRED, CallPolicy.status(false, true, true, CallPolicy.Support.UNSUPPORTED, false, false));
        assertEquals(CallPolicy.Status.REVOKED, CallPolicy.status(true, true, true, CallPolicy.Support.DISABLED, false, false));
        assertEquals(CallPolicy.Status.COMPANY_OFF, CallPolicy.status(true, false, false, CallPolicy.Support.DISABLED, false, false));
        assertEquals(CallPolicy.Status.OFF, CallPolicy.status(true, false, false, on, false, false));
    }

    @Test public void onlyARealRefusalForGoodPointsToTheSettings() {
        // answered, granted, explained before, explained after, refused earlier
        assertFalse("Dialog closed: no answer", CallPolicy.refusedForGood(false, false, false, false, false));
        assertFalse(CallPolicy.refusedForGood(false, false, true, false, true));
        assertFalse("Granted", CallPolicy.refusedForGood(true, true, true, false, true));
        assertFalse("First refusal: Android will explain next time", CallPolicy.refusedForGood(true, false, false, true, false));
        assertFalse("Dismissed on Android 11+, never refused before", CallPolicy.refusedForGood(true, false, false, false, false));
        assertFalse("Refused before, may still ask", CallPolicy.refusedForGood(true, false, true, true, true));
        assertTrue("Second refusal: no explanation any more", CallPolicy.refusedForGood(true, false, true, false, false));
        assertTrue("Answered without a dialog after a refusal", CallPolicy.refusedForGood(true, false, false, false, true));
    }

    @Test public void everyStateHasItsOwnHomeLineWithoutANumber() {
        Set<String> lines = new HashSet<>();
        for (CallPolicy.Status status : CallPolicy.Status.values()) {
            String line = CallPolicy.homeLine(status);
            assertFalse(status.name(), line.isEmpty());
            assertFalse(status.name(), line.matches(".*\\d.*"));
            lines.add(line);
        }
        assertEquals(CallPolicy.Status.values().length, lines.size());
        assertEquals("Đang gửi nhật ký cuộc gọi.", CallPolicy.homeLine(CallPolicy.Status.SENDING));
        assertEquals("Công ty chưa bật nhật ký cuộc gọi.", CallPolicy.homeLine(CallPolicy.Status.COMPANY_OFF));
    }

    // ---- Helpers -----------------------------------------------------------------------------

    private static JSONObject withCall(String key, Object value) throws Exception {
        JSONObject event = incoming();
        event.getJSONObject("call").put(key, value);
        return event;
    }

    private static JSONObject without(JSONObject json, String key) {
        json.remove(key);
        return json;
    }

    private static Set<String> keysOf(JSONObject json) {
        Set<String> keys = new TreeSet<>();
        Iterator<String> iterator = json.keys();
        while (iterator.hasNext()) keys.add(iterator.next());
        return keys;
    }

    private static Set<String> setOf(String... values) {
        return new TreeSet<>(Arrays.asList(values));
    }

    private static String sha256Hex(String value) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
        StringBuilder out = new StringBuilder();
        for (byte item : digest) out.append(String.format("%02x", item));
        return out.toString();
    }
}
