package vn.ihome.diemdanh;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;

import java.util.ArrayList;
import java.util.List;

import vn.ihome.smsgateway.BuildConfig;

/**
 * Encrypted outbox: a record is written here before any attempt to send it. Check-in slots and the
 * calls of the call log (vn.ihome.cuocgoi) share it; each keeps its own history of sent records.
 */
public final class QueueStore {
    private static final Object LOCK = new Object();
    /** Sent records kept per kind of event, for the status screens. */
    static final int KEEP_SENT = 300;
    /** The server refuses records older than 14 days, so nothing older is worth keeping. */
    private static final long MAX_AGE_MS = 15L * 24L * 60L * 60L * 1000L;
    /** Receipt statuses of a call the CRM keeps; ignored_disabled and ignored_too_old end it unkept. */
    private static final String STORED_CALL = "('accepted', 'duplicate')";
    private static Database sharedDatabase;

    private final Database database;

    public QueueStore(Context context) {
        synchronized (LOCK) {
            if (sharedDatabase == null) sharedDatabase = new Database(context.getApplicationContext());
            database = sharedDatabase;
        }
    }

    public static final class Stats {
        public int pending;
        /** Confirmed; for calls only those the CRM stored (accepted or duplicate). */
        public int sent;
        public int failed;
        /** Calls only: done, but the CRM kept nothing (company switched off, or too old). */
        public int ignored;
    }

    static final class Pending {
        final String id;
        final String destinationHash;
        final String event;
        final String encryptedPayload;

        Pending(String id, String destinationHash, String event, String encryptedPayload) {
            this.id = id;
            this.destinationHash = destinationHash;
            this.event = event;
            this.encryptedPayload = encryptedPayload;
        }

        String payload() throws Exception {
            return SecureStorage.decrypt(encryptedPayload, purpose(id));
        }
    }

    /** What the status screen shows for a slot; holds no coordinates. */
    public static final class SlotRow {
        public final long slotMs;
        public final String fixStatus;
        public final String reason;
        public final String state;
        public final String receiptStatus;

        SlotRow(long slotMs, String fixStatus, String reason, String state, String receiptStatus) {
            this.slotMs = slotMs;
            this.fixStatus = fixStatus;
            this.reason = reason;
            this.state = state;
            this.receiptStatus = receiptStatus;
        }
    }

    private static String purpose(String id) {
        return "outbox.v1:" + id;
    }

    /** The primary key makes a repeated slot a no-op, so the first stored payload is what is sent. */
    void enqueuePing(CheckinSettings.State state, String id, String wire, long slotMs, String fixStatus,
                     String fixReason) throws Exception {
        ContentValues values = baseValues(state, id, wire, CheckinPolicy.EVENT_PING);
        values.put("slot_at", slotMs);
        values.put("fix_status", fixStatus);
        values.put("fix_reason", fixReason);
        synchronized (LOCK) {
            database.getWritableDatabase().insertWithOnConflict("outbox", null, values, SQLiteDatabase.CONFLICT_IGNORE);
        }
    }

    /** Only the newest health report matters, so an offline phone keeps one instead of a backlog. */
    void enqueueDeviceState(CheckinSettings.State state, String id, String wire) throws Exception {
        ContentValues values = baseValues(state, id, wire, CheckinPolicy.EVENT_STATE);
        synchronized (LOCK) {
            SQLiteDatabase db = database.getWritableDatabase();
            db.beginTransaction();
            try {
                db.delete("outbox", "event = ? AND state = ?", new String[]{CheckinPolicy.EVENT_STATE, "pending"});
                db.insertWithOnConflict("outbox", null, values, SQLiteDatabase.CONFLICT_REPLACE);
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
        }
    }

    /**
     * One call is one record, so a call read twice is a no-op. {@code slot_at} holds when the call
     * began, on the corrected clock; the check-in screen never reads call records.
     */
    public void enqueueCall(CheckinSettings.State state, String id, String wire, long startedMs) throws Exception {
        ContentValues values = baseValues(state, id, wire, CheckinPolicy.EVENT_CALL);
        values.put("slot_at", startedMs);
        synchronized (LOCK) {
            database.getWritableDatabase().insertWithOnConflict("outbox", null, values, SQLiteDatabase.CONFLICT_IGNORE);
        }
    }

    private ContentValues baseValues(CheckinSettings.State state, String id, String wire, String event) throws Exception {
        long now = System.currentTimeMillis();
        ContentValues values = new ContentValues();
        values.put("id", id);
        values.put("destination_hash", CheckinPolicy.destinationBinding(BuildConfig.INGEST_ENDPOINT, state.token));
        values.put("event", event);
        values.put("payload", SecureStorage.encrypt(wire, purpose(id)));
        values.put("state", "pending");
        values.put("created_at", now);
        values.put("updated_at", now);
        return values;
    }

    List<Pending> pending(int limit) {
        return pending(limit, true);
    }

    /**
     * Records waiting to be sent: the health report first, then check-in slots, then the calls of
     * the call log, each oldest first (in the order written, within one millisecond), so a long
     * line of calls never holds a slot back.
     */
    List<Pending> pending(int limit, boolean withCalls) {
        List<Pending> result = new ArrayList<>();
        synchronized (LOCK) {
            try (Cursor cursor = database.getReadableDatabase().query("outbox",
                    new String[]{"id", "destination_hash", "event", "payload"},
                    withCalls ? "state = ?" : "state = ? AND event != ?",
                    withCalls ? new String[]{"pending"} : new String[]{"pending", CheckinPolicy.EVENT_CALL},
                    null, null,
                    "CASE event WHEN '" + CheckinPolicy.EVENT_STATE + "' THEN 0 WHEN '" + CheckinPolicy.EVENT_CALL
                            + "' THEN 2 ELSE 1 END, created_at ASC, rowid ASC", Integer.toString(limit))) {
                while (cursor.moveToNext()) {
                    result.add(new Pending(cursor.getString(0), cursor.getString(1), cursor.getString(2), cursor.getString(3)));
                }
            }
        }
        return result;
    }

    /** A check-in record (anything but a call) waits to be sent. */
    boolean hasPendingCheckin() {
        synchronized (LOCK) {
            try (Cursor cursor = database.getReadableDatabase().query("outbox", new String[]{"id"},
                    "state = ? AND event != ?", new String[]{"pending", CheckinPolicy.EVENT_CALL}, null, null, null, "1")) {
                return cursor.moveToFirst();
            }
        }
    }

    boolean isPending(String id) {
        synchronized (LOCK) {
            try (Cursor cursor = database.getReadableDatabase().query("outbox", new String[]{"id"},
                    "id = ? AND state = ?", new String[]{id, "pending"}, null, null, null)) {
                return cursor.moveToFirst();
            }
        }
    }

    boolean hasPending() {
        synchronized (LOCK) {
            try (Cursor cursor = database.getReadableDatabase().query("outbox", new String[]{"id"},
                    "state = ?", new String[]{"pending"}, null, null, null, "1")) {
                return cursor.moveToFirst();
            }
        }
    }

    /** Drops the ciphertext once the server has confirmed the record. */
    void markSent(String id, String receiptStatus) {
        synchronized (LOCK) {
            SQLiteDatabase db = database.getWritableDatabase();
            db.beginTransaction();
            try {
                ContentValues values = new ContentValues();
                values.put("state", "sent");
                values.putNull("payload");
                values.putNull("reason");
                values.put("receipt_status", receiptStatus);
                values.put("updated_at", System.currentTimeMillis());
                db.update("outbox", values, "id = ?", new String[]{id});
                db.delete("outbox", "state = ? AND event = ?", new String[]{"sent", CheckinPolicy.EVENT_STATE});
                // Trimmed per kind: a busy phone line must not push the recent slots off the check-in screen.
                List<String> events = new ArrayList<>();
                try (Cursor cursor = db.rawQuery("SELECT DISTINCT event FROM outbox WHERE state = 'sent'", null)) {
                    while (cursor.moveToNext()) events.add(cursor.getString(0));
                }
                for (String event : events) {
                    db.execSQL("DELETE FROM outbox WHERE state = 'sent' AND event = ? AND id NOT IN "
                            + "(SELECT id FROM outbox WHERE state = 'sent' AND event = ? ORDER BY updated_at DESC LIMIT "
                            + KEEP_SENT + ")", new Object[]{event, event});
                }
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
        }
    }

    void markFailed(String id, String reason) {
        updateState(id, "failed", reason);
    }

    void noteRetry(String id, String reason) {
        updateState(id, "pending", reason);
    }

    private void updateState(String id, String state, String reason) {
        ContentValues values = new ContentValues();
        values.put("state", state);
        values.put("reason", reason);
        values.put("updated_at", System.currentTimeMillis());
        synchronized (LOCK) {
            database.getWritableDatabase().update("outbox", values, "id = ?", new String[]{id});
        }
    }

    /** Check-in slots only. */
    public Stats stats() {
        return statsOf(CheckinPolicy.EVENT_PING);
    }

    /** Calls of the call log only; a call the CRM answered but did not keep counts as ignored, not sent. */
    public Stats callStats() {
        return statsOf(CheckinPolicy.EVENT_CALL);
    }

    private Stats statsOf(String event) {
        Stats result = new Stats();
        synchronized (LOCK) {
            try (Cursor cursor = database.getReadableDatabase().rawQuery(
                    "SELECT CASE WHEN state = 'sent' AND event = ? AND COALESCE(receipt_status, '') NOT IN "
                            + STORED_CALL + " THEN 'ignored' ELSE state END AS kind, COUNT(*) "
                            + "FROM outbox WHERE event = ? GROUP BY kind",
                    new String[]{CheckinPolicy.EVENT_CALL, event})) {
                while (cursor.moveToNext()) {
                    switch (cursor.getString(0)) {
                        case "pending": result.pending = cursor.getInt(1); break;
                        case "sent": result.sent = cursor.getInt(1); break;
                        case "failed": result.failed = cursor.getInt(1); break;
                        case "ignored": result.ignored = cursor.getInt(1); break;
                        default: break;
                    }
                }
            }
        }
        return result;
    }

    /** Most recent slots first, for the status screen. */
    public List<SlotRow> recentSlots(int limit) {
        List<SlotRow> rows = new ArrayList<>();
        synchronized (LOCK) {
            try (Cursor cursor = database.getReadableDatabase().query("outbox",
                    new String[]{"slot_at", "fix_status", "fix_reason", "state", "receipt_status"},
                    "event = ?", new String[]{CheckinPolicy.EVENT_PING}, null, null,
                    "slot_at DESC", Integer.toString(limit))) {
                while (cursor.moveToNext()) {
                    rows.add(new SlotRow(cursor.getLong(0), cursor.getString(1), cursor.getString(2),
                            cursor.getString(3), cursor.getString(4)));
                }
            }
        }
        return rows;
    }

    /** When the most recent call that the CRM stored began, or 0 when there is none. */
    public long lastSentCallMs() {
        synchronized (LOCK) {
            try (Cursor cursor = database.getReadableDatabase().rawQuery(
                    "SELECT MAX(slot_at) FROM outbox WHERE event = ? AND state = ? AND receipt_status IN " + STORED_CALL,
                    new String[]{CheckinPolicy.EVENT_CALL, "sent"})) {
                return cursor.moveToFirst() && !cursor.isNull(0) ? cursor.getLong(0) : 0L;
            }
        }
    }

    /** Check-in records only; the call screen retries its own. */
    public void retryFailed() {
        retry("event != ?", CheckinPolicy.EVENT_CALL);
    }

    public void retryFailedCalls() {
        retry("event = ?", CheckinPolicy.EVENT_CALL);
    }

    private void retry(String eventClause, String event) {
        ContentValues values = new ContentValues();
        values.put("state", "pending");
        values.putNull("reason");
        values.put("updated_at", System.currentTimeMillis());
        synchronized (LOCK) {
            database.getWritableDatabase().update("outbox", values,
                    "state = ? AND payload IS NOT NULL AND " + eventClause, new String[]{"failed", event});
        }
    }

    /** Turning the call log off: calls not yet confirmed are deleted, never sent later. */
    public int dropUnsentCalls() {
        synchronized (LOCK) {
            return database.getWritableDatabase().delete("outbox", "event = ? AND state != ?",
                    new String[]{CheckinPolicy.EVENT_CALL, "sent"});
        }
    }

    /** Removes records the server would refuse anyway because they are too old. */
    void prune() {
        long cutoff = System.currentTimeMillis() - MAX_AGE_MS;
        synchronized (LOCK) {
            database.getWritableDatabase().delete("outbox", "state != ? AND created_at < ?",
                    new String[]{"sent", Long.toString(cutoff)});
        }
    }

    void clearAll() {
        synchronized (LOCK) {
            database.getWritableDatabase().delete("outbox", null, null);
        }
    }

    private static final class Database extends SQLiteOpenHelper {
        Database(Context context) {
            super(context, "diemdanh_outbox.db", null, 1);
            setWriteAheadLoggingEnabled(true);
        }

        @Override public void onCreate(SQLiteDatabase db) {
            db.execSQL("CREATE TABLE outbox (id TEXT PRIMARY KEY, destination_hash TEXT NOT NULL, payload TEXT, "
                    + "event TEXT NOT NULL, state TEXT NOT NULL, reason TEXT, slot_at INTEGER, fix_status TEXT, "
                    + "fix_reason TEXT, receipt_status TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)");
            db.execSQL("CREATE INDEX outbox_state_created ON outbox(state, created_at)");
        }

        @Override public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
            throw new IllegalStateException("Thiếu nâng cấp cơ sở dữ liệu.");
        }
    }
}
