package vn.ihome.cuocgoi;

import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.time.DateTimeException;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;

import vn.ihome.diemdanh.CheckinPolicy;

/**
 * Pure rules of the call log, shared by the app and its JVM tests; no Android imports. The wire
 * format mirrors the call.log event of {@code supabase/functions/gps-checkin-ingest}.
 */
public final class CallPolicy {
    public static final String EVENT = CheckinPolicy.EVENT_CALL;

    public static final String TYPE_INCOMING = "incoming";
    public static final String TYPE_OUTGOING = "outgoing";
    public static final String TYPE_MISSED = "missed";
    public static final String TYPE_REJECTED = "rejected";
    public static final String TYPE_BLOCKED = "blocked";
    public static final String TYPE_VOICEMAIL = "voicemail";
    public static final String TYPE_ANSWERED_ELSEWHERE = "answered_elsewhere";
    public static final String TYPE_OTHER = "other";

    /** The device.callLog values: turned on with the permission, not turned on, turned on but the permission is gone. */
    public static final String DEVICE_ON = "on";
    public static final String DEVICE_OFF = "off";
    public static final String DEVICE_DENIED = "denied";

    /** CallLog.Calls.PRESENTATION_ALLOWED: the only presentation whose number may be sent. */
    public static final int PRESENTATION_ALLOWED = 1;
    public static final int MAX_NUMBER_CHARS = 64;
    public static final long MAX_DURATION_SEC = 86_400L;
    /** The server refuses calls older than this, so they are never queued. */
    public static final long MAX_AGE_MS = 14L * 24L * 60L * 60L * 1000L;
    /** Rows read from the call log per query. */
    public static final int BATCH = 200;

    /** What the server says about the feature in the settings block of its receipts. */
    public enum Support { UNSUPPORTED, DISABLED, ENABLED }

    /** One line for the home screen; the call screen shows the details. */
    public enum Status { NOT_PAIRED, REVOKED, SUSPENDED, COMPANY_OFF, OFF, NO_PERMISSION, SENDING }

    private static final List<String> EVENT_FIELDS = Arrays.asList(
            "schemaVersion", "event", "id", "deviceId", "recordedAt", "call");
    private static final List<String> CALL_FIELDS = Arrays.asList("startedAt", "type", "durationSec", "number");
    private static final List<String> TYPES = Arrays.asList(TYPE_INCOMING, TYPE_OUTGOING, TYPE_MISSED,
            TYPE_REJECTED, TYPE_BLOCKED, TYPE_VOICEMAIL, TYPE_ANSWERED_ELSEWHERE, TYPE_OTHER);
    private static final String HEX_64 = "[a-f0-9]{64}";
    private static final String UUID_REGEX =
            "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
    private static final String TIMESTAMP_REGEX = "\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,9})?Z";

    private CallPolicy() {}

    // ---- One row of the call log ------------------------------------------------------------

    /** CallLog.Calls.TYPE to the wire value. */
    public static String type(int callLogType) {
        switch (callLogType) {
            case 1: return TYPE_INCOMING;
            case 2: return TYPE_OUTGOING;
            case 3: return TYPE_MISSED;
            case 4: return TYPE_VOICEMAIL;
            case 5: return TYPE_REJECTED;
            case 6: return TYPE_BLOCKED;
            case 7: return TYPE_ANSWERED_ELSEWHERE;
            default: return TYPE_OTHER;
        }
    }

    /**
     * The number as sent, or null: a hidden, restricted or unknown caller is never sent. A digit of
     * any script becomes its ASCII digit; anything else outside printable ASCII is dropped. A number
     * without a single digit left is null as well.
     */
    public static String cleanNumber(String raw, int presentation) {
        if (presentation != PRESENTATION_ALLOWED || raw == null) return null;
        StringBuilder out = new StringBuilder();
        boolean anyDigit = false;
        int index = 0;
        while (index < raw.length() && out.length() < MAX_NUMBER_CHARS) {
            int point = raw.codePointAt(index);
            index += Character.charCount(point);
            int digit = Character.digit(point, 10);
            if (digit >= 0) {
                out.append((char) ('0' + digit));
                anyDigit = true;
            } else if (point >= 0x20 && point <= 0x7E) {
                out.append((char) point);
            }
        }
        return anyDigit ? out.toString() : null;
    }

    public static long durationSec(long raw) {
        return Math.max(0L, Math.min(raw, MAX_DURATION_SEC));
    }

    /**
     * Uses the raw DATE of the row, before the clock offset, so a corrected phone clock never turns
     * one call into two records.
     */
    public static String callId(String deviceId, long dateMs, String type, String number) {
        return CheckinPolicy.sha256(deviceId + "|call|" + dateMs + "|" + type + "|" + (number == null ? "" : number));
    }

    /** Older than the server keeps; such a row is skipped, never queued. */
    public static boolean tooOld(long startedMs, long nowMs) {
        return nowMs - startedMs > MAX_AGE_MS;
    }

    /**
     * When the call began on the corrected clock, never later than {@code nowMs}, the moment it is
     * read: a phone clock set ahead must not date a call after its own recordedAt.
     */
    public static long startedMs(long dateMs, long offsetMs, long nowMs) {
        return Math.min(dateMs + offsetMs, nowMs);
    }

    /**
     * The call.log event for one row. {@code nowMs} is the corrected clock when the row is read and
     * {@code offsetMs} the server clock offset now; {@code dateMs} is the row's own DATE.
     */
    public static JSONObject callEvent(String deviceId, long nowMs, long offsetMs, long dateMs, int callLogType,
                                       long rawDurationSec, String rawNumber, int presentation) throws JSONException {
        String type = type(callLogType);
        String number = cleanNumber(rawNumber, presentation);
        JSONObject call = new JSONObject();
        call.put("startedAt", CheckinPolicy.formatInstant(startedMs(dateMs, offsetMs, nowMs)));
        call.put("type", type);
        call.put("durationSec", durationSec(rawDurationSec));
        call.put("number", number == null ? JSONObject.NULL : number);
        JSONObject event = new JSONObject();
        event.put("schemaVersion", 1);
        event.put("event", EVENT);
        event.put("id", callId(deviceId, dateMs, type, number));
        event.put("deviceId", deviceId);
        event.put("recordedAt", CheckinPolicy.formatInstant(nowMs));
        event.put("call", call);
        validateEvent(event);
        return event;
    }

    /** Same rules as the server, so a local bug cannot queue a permanent 400. */
    public static void validateEvent(JSONObject event) {
        if (!exactKeys(event, EVENT_FIELDS)
                || !Integer.valueOf(1).equals(event.opt("schemaVersion"))
                || !EVENT.equals(event.opt("event"))
                || !matches(event.opt("id"), HEX_64)
                || !matches(event.opt("deviceId"), UUID_REGEX)
                || !validTimestamp(event.opt("recordedAt"))) {
            throw invalid("envelope");
        }
        Object value = event.opt("call");
        if (!(value instanceof JSONObject)) throw invalid("call");
        JSONObject call = (JSONObject) value;
        Object duration = call.opt("durationSec");
        Object number = call.opt("number");
        if (!exactKeys(call, CALL_FIELDS)
                || !validTimestamp(call.opt("startedAt"))
                || !TYPES.contains(call.opt("type"))
                || !((duration instanceof Integer || duration instanceof Long)
                        && ((Number) duration).longValue() >= 0L && ((Number) duration).longValue() <= MAX_DURATION_SEC)
                || !(number == JSONObject.NULL || validNumber(number))) {
            throw invalid("call");
        }
        byte[] wire = event.toString().getBytes(StandardCharsets.UTF_8);
        if (wire.length > CheckinPolicy.MAX_WIRE_BYTES) throw invalid("size");
    }

    private static boolean validNumber(Object value) {
        if (!(value instanceof String)) return false;
        String text = (String) value;
        if (text.isEmpty() || text.length() > MAX_NUMBER_CHARS) return false;
        for (int index = 0; index < text.length(); index++) {
            char item = text.charAt(index);
            if (item < 0x20 || item > 0x7E) return false;
        }
        return true;
    }

    // ---- The mark: where reading resumes -----------------------------------------------------

    /**
     * Rows above {@code lastId} are new, unless their DATE is before {@code sinceMs}, the phone's
     * clock (the clock of CallLog.DATE) when the feature last became active.
     */
    public static final class Mark {
        public final long lastId;
        public final long sinceMs;

        Mark(long lastId, long sinceMs) {
            this.lastId = lastId;
            this.sinceMs = sinceMs;
        }
    }

    /**
     * The mark after one look at the newest _ID of the log, or null to keep it as it is.
     * <ul>
     * <li>Not yet marked for this pairing (just turned on, permission back, company back, account
     * allowed again, paired again): the newest row and this moment.</li>
     * <li>An answer of 0 never lowers the mark: Android or the phone maker can show an app an
     * empty log without taking its permission, and that is not a cleared log.</li>
     * <li>A newest row below the mark means rows were deleted: the mark follows it down so a call
     * written later is not passed over, and the time stays, so the rows read again are no older.</li>
     * </ul>
     */
    public static Mark nextMark(boolean marked, long lastId, long sinceMs, long newestId, long nowMs) {
        if (!marked) return new Mark(Math.max(0L, newestId), nowMs);
        if (newestId > 0L && newestId < lastId) return new Mark(newestId, sinceMs);
        return null;
    }

    /**
     * A row above the mark but dated before it is never sent: a restored backup or an imported log
     * brings old calls back under new _IDs. A clock set back after the mark makes new calls look
     * older too; those are then missed, which is the side to err on, since history is never sent.
     */
    public static boolean beforeMark(long dateMs, long sinceMs) {
        return dateMs < sinceMs;
    }

    // ---- What the server and the phone allow -------------------------------------------------

    /** settings.callLog of a receipt. A server that predates the feature sends no such object. */
    public static Support support(JSONObject settings) {
        Object block = settings == null ? null : settings.opt("callLog");
        if (!(block instanceof JSONObject)) return Support.UNSUPPORTED;
        return Boolean.TRUE.equals(((JSONObject) block).opt("enabled")) ? Support.ENABLED : Support.DISABLED;
    }

    public static String deviceValue(boolean optIn, boolean granted) {
        if (!optIn) return DEVICE_OFF;
        return granted ? DEVICE_ON : DEVICE_DENIED;
    }

    /**
     * Adds device.callLog only for a server that advertises the feature: an older server refuses an
     * unknown key with 400, which would fail every check-in record. Returns the same block.
     */
    public static JSONObject putDeviceValue(JSONObject device, JSONObject settings, boolean optIn, boolean granted)
            throws JSONException {
        if (support(settings) != Support.UNSUPPORTED) device.put("callLog", deviceValue(optIn, granted));
        return device;
    }

    /** The feature reads the log only in SENDING; the earlier states win in this order. */
    public static Status status(boolean paired, boolean revoked, boolean suspended, Support support,
                                boolean optIn, boolean granted) {
        if (!paired) return Status.NOT_PAIRED;
        if (revoked) return Status.REVOKED;
        if (suspended) return Status.SUSPENDED;
        if (support != Support.ENABLED) return Status.COMPANY_OFF;
        if (!optIn) return Status.OFF;
        if (!granted) return Status.NO_PERMISSION;
        return Status.SENDING;
    }

    /**
     * Whether Android will not show its permission dialog again, judged from one answer. No answer
     * (the dialog was closed or interrupted) says nothing. A refusal is final when Android offers no
     * explanation any more although it did before this request, or after an earlier refusal; a
     * refusal with no explanation either side and none before is a dismissed dialog on Android 11+.
     */
    public static boolean refusedForGood(boolean answered, boolean granted, boolean explainedBefore,
                                         boolean explainedAfter, boolean refusedEarlier) {
        return answered && !granted && !explainedAfter && (explainedBefore || refusedEarlier);
    }

    // ---- Text --------------------------------------------------------------------------------

    public static String homeLine(Status status) {
        switch (status) {
            case NOT_PAIRED: return "Chưa ghép máy — ghép ở phần Điểm danh trước.";
            case REVOKED: return "Máy đã bị gỡ khỏi CRM — ghép lại ở phần Điểm danh.";
            case SUSPENDED: return "Tài khoản chưa được phép — đã ngừng gửi.";
            case COMPANY_OFF: return "Công ty chưa bật nhật ký cuộc gọi.";
            case OFF: return "Chưa bật trên máy này.";
            case NO_PERMISSION: return "Đã bật — thiếu quyền, bấm để xử lý.";
            default: return "Đang gửi nhật ký cuộc gọi.";
        }
    }

    // ---- Helpers -----------------------------------------------------------------------------

    private static boolean exactKeys(JSONObject json, List<String> keys) {
        if (json == null || json.length() != keys.size()) return false;
        for (String key : keys) {
            if (!json.has(key)) return false;
        }
        return true;
    }

    private static boolean matches(Object value, String regex) {
        return value instanceof String && ((String) value).matches(regex);
    }

    private static boolean validTimestamp(Object value) {
        if (!matches(value, TIMESTAMP_REGEX)) return false;
        try {
            Instant.parse((String) value);
            return true;
        } catch (DateTimeException error) {
            return false;
        }
    }

    private static IllegalArgumentException invalid(String field) {
        return new IllegalArgumentException("Không hợp lệ: " + field);
    }
}
