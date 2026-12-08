package vn.ihome.cuocgoi;

import android.content.Context;
import android.util.Log;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.List;
import java.util.function.BooleanSupplier;

import vn.ihome.diemdanh.CheckinPolicy;
import vn.ihome.diemdanh.CheckinSettings;
import vn.ihome.diemdanh.DeliveryWork;
import vn.ihome.diemdanh.QueueStore;
import vn.ihome.diemdanh.SafetyNetWork;
import vn.ihome.smsgateway.BuildConfig;

/**
 * The call log rides on check-in: the same pairing, credential, outbox and delivery. It reads the
 * log only while paired, allowed by the server, turned on by the person for this pairing and
 * permitted by Android; whenever it becomes active it starts from the newest row and from that
 * moment, so no earlier call is ever sent.
 */
public final class CallFeature {
    private static final String TAG = "CuocGoi";
    /** One reader at a time: the trigger, the safety net, the screens and boot all come through here. */
    private static final Object SYNC = new Object();
    /** Queries of CallPolicy.BATCH rows per look; anything beyond waits for the next look. */
    private static final int MAX_QUERIES = 5;

    private CallFeature() {}

    /** The pairing an opt-in and a mark belong to: the credential, as the outbox binds records to it. */
    static String pairing(CheckinSettings.State checkin) {
        return CheckinPolicy.destinationBinding(BuildConfig.INGEST_ENDPOINT, checkin.token);
    }

    /** Only reads: no permission is requested and nothing is scheduled. */
    public static CallPolicy.Status status(Context context) {
        Context app = context.getApplicationContext();
        CheckinSettings.State checkin = new CheckinSettings(app).load();
        if (!checkin.paired) return CallPolicy.Status.NOT_PAIRED;
        CallSettings.State local = new CallSettings(app).load();
        return CallPolicy.status(checkin.paired, checkin.revoked, checkin.suspended,
                CallPolicy.support(checkin.serverSettings()), local.optedIn(pairing(checkin)), CallLogReader.granted(app));
    }

    /** Whether the person turned it on for the current pairing. Only reads. */
    static boolean optedIn(Context context) {
        Context app = context.getApplicationContext();
        CheckinSettings.State checkin = new CheckinSettings(app).load();
        return checkin.paired && new CallSettings(app).load().optedIn(pairing(checkin));
    }

    /**
     * What opening the app, the safety net, a reboot and a new pairing run: catch up on new calls,
     * and keep the trigger on the log only while active. An unpaired phone is left alone. Never throws.
     */
    public static void heal(Context context) {
        Context app = context.getApplicationContext();
        try {
            if (!new CheckinSettings(app).load().paired) return;
            // Decided and scheduled under the lock, so a turn-off that comes meanwhile is never undone.
            synchronized (SYNC) {
                if (sync(app)) CallTriggerWork.ensure(app);
                else CallTriggerWork.cancel(app);
            }
        } catch (RuntimeException error) {
            Log.w(TAG, "heal failed: " + error.getClass().getSimpleName());
        }
    }

    /**
     * What the trigger runs when the log changed: read, then wait for the next change only while
     * still active. Under the lock, so a turn-off or a refusal by the server is never undone by a
     * trigger that was running at that moment.
     */
    static void onLogChanged(Context context, BooleanSupplier stopped) {
        Context app = context.getApplicationContext();
        synchronized (SYNC) {
            boolean active;
            try {
                active = sync(app);
            } catch (RuntimeException error) {
                // Storage trouble: keep listening, the next change or the safety net tries again.
                Log.w(TAG, "sync failed: " + error.getClass().getSimpleName());
                active = true;
            }
            if (!active || stopped.getAsBoolean()) return;
            CallTriggerWork.waitForNextChange(app);
            // A call that ended while this run read the log changed it before the next trigger was
            // set; one more look catches it. A change after this look and before the next trigger
            // watches the log waits for the next change or the safety net.
            try {
                if (unread(app)) sync(app);
            } catch (RuntimeException error) {
                Log.w(TAG, "second look failed: " + error.getClass().getSimpleName());
            }
        }
    }

    private static boolean unread(Context app) {
        CallSettings.State local = new CallSettings(app).load();
        if (local.markedFor.isEmpty()) return false;
        Long newest = CallLogReader.newestId(app);
        return newest != null && newest > local.lastId;
    }

    /**
     * Looks at the log once and queues the calls that are new since the mark. Returns whether the
     * feature is active. Throws only when the encrypted state or the outbox cannot be written.
     */
    public static boolean sync(Context context) {
        Context app = context.getApplicationContext();
        synchronized (SYNC) {
            CheckinSettings.State checkin = new CheckinSettings(app).load();
            CallSettings store = new CallSettings(app);
            CallSettings.State local = store.load();
            String pairing = pairing(checkin);
            boolean optedIn = checkin.paired && local.optedIn(pairing);
            if (!optedIn) {
                // Off, or turned on by whoever held an earlier pairing: none of those calls is sent,
                // and that choice does not carry over. The calls go first, so a crash in between
                // never leaves calls of a choice already undone.
                new QueueStore(app).dropUnsentCalls();
                if (!local.optInFor.isEmpty()) store.optOut();
            }
            CallPolicy.Status status = CallPolicy.status(checkin.paired, checkin.revoked, checkin.suspended,
                    CallPolicy.support(checkin.serverSettings()), optedIn, CallLogReader.granted(app));
            if (status != CallPolicy.Status.SENDING) {
                if (!local.markedFor.isEmpty()) store.unmark();
                return false;
            }
            Long newest = CallLogReader.newestId(app);
            if (newest == null) return false;
            CallPolicy.Mark next = CallPolicy.nextMark(pairing.equals(local.markedFor), local.lastId, local.sinceMs,
                    newest, System.currentTimeMillis());
            if (next != null) {
                // Became active (nothing above the newest row to read yet), or the log lost its top rows.
                store.mark(pairing, next.lastId, next.sinceMs);
                return true;
            }
            int[] queued = new int[1];
            try {
                readNew(app, store, checkin, local, newest, queued);
            } finally {
                // Also after a failure part-way: what was queued before it is sent.
                if (queued[0] > 0) DeliveryWork.schedule(app);
            }
            return true;
        }
    }

    private static void readNew(Context app, CallSettings store, CheckinSettings.State checkin, CallSettings.State mark,
                                long newest, int[] queued) {
        QueueStore queue = new QueueStore(app);
        long lastId = mark.lastId;
        for (int query = 0; query < MAX_QUERIES && lastId < newest; query++) {
            List<CallLogReader.Row> rows = CallLogReader.after(app, lastId, CallPolicy.BATCH);
            if (rows == null || rows.isEmpty()) break;
            long nowMs = checkin.correctedNow();
            for (CallLogReader.Row row : rows) {
                long startedMs = CallPolicy.startedMs(row.dateMs, checkin.clockOffsetMs, nowMs);
                if (!CallPolicy.beforeMark(row.dateMs, mark.sinceMs) && !CallPolicy.tooOld(startedMs, nowMs)) {
                    JSONObject event = null;
                    try {
                        event = CallPolicy.callEvent(checkin.deviceId, nowMs, checkin.clockOffsetMs, row.dateMs,
                                row.type, row.durationSec, row.number, row.presentation);
                    } catch (JSONException | IllegalArgumentException malformed) {
                        // The server would refuse this row forever; it is passed over, never retried.
                        Log.w(TAG, "row skipped: " + malformed.getClass().getSimpleName());
                    }
                    if (event != null) {
                        try {
                            queue.enqueueCall(checkin, event.getString("id"), event.toString(), startedMs);
                        } catch (Exception storage) {
                            // The mark stays before this row, so the next look reads it again.
                            store.advance(lastId);
                            throw new IllegalStateException("Không ghi được cuộc gọi vào hàng đợi.", storage);
                        }
                        queued[0]++;
                    }
                }
                lastId = row.id;
            }
            store.advance(lastId);
            if (rows.size() < CallPolicy.BATCH) break;
        }
    }

    /**
     * The person turned it on, with the permission already granted. Refused while the company has
     * the feature off. The mark is taken now, so nothing from before this moment is read.
     */
    static CallPolicy.Status enable(Context context) {
        Context app = context.getApplicationContext();
        synchronized (SYNC) {
            CheckinSettings.State checkin = new CheckinSettings(app).load();
            if (!checkin.paired || CallPolicy.support(checkin.serverSettings()) != CallPolicy.Support.ENABLED) {
                return status(app);
            }
            new CallSettings(app).optIn(pairing(checkin));
            if (sync(app)) CallTriggerWork.ensure(app);
        }
        reportState(app);
        return status(app);
    }

    /** Turned off: no more reading, no trigger, and the calls not yet confirmed are deleted unsent. */
    static void disable(Context context) {
        Context app = context.getApplicationContext();
        synchronized (SYNC) {
            // Deleted before the choice is saved: if the app dies in between it still shows on, and
            // nothing the person turned off is left to send.
            new QueueStore(app).dropUnsentCalls();
            new CallSettings(app).optOut();
            CallTriggerWork.cancel(app);
        }
        reportState(app);
    }

    /** The server refused the phone (401) or the account (403): stop reading, as check-in stops capturing. */
    public static void stop(Context context) {
        Context app = context.getApplicationContext();
        try {
            synchronized (SYNC) {
                CallTriggerWork.cancel(app);
                new CallSettings(app).unmark();
            }
        } catch (RuntimeException error) {
            Log.w(TAG, "stop failed: " + error.getClass().getSimpleName());
        }
    }

    /**
     * Adds the optional device.callLog to a check-in device block, only once the stored settings show
     * a server that knows the key. Never throws: on any trouble the block stays as it was.
     */
    public static void describeDevice(Context context, CheckinSettings.State checkin, JSONObject device) {
        try {
            JSONObject settings = checkin.serverSettings();
            if (CallPolicy.support(settings) == CallPolicy.Support.UNSUPPORTED) return;
            Context app = context.getApplicationContext();
            boolean optedIn = new CallSettings(app).load().optedIn(pairing(checkin));
            CallPolicy.putDeviceValue(device, settings, optedIn, CallLogReader.granted(app));
        } catch (JSONException | RuntimeException error) {
            Log.w(TAG, "device state without call log: " + error.getClass().getSimpleName());
        }
    }

    /** Lets the CRM see the change at once instead of at the next safety-net run. */
    private static void reportState(Context app) {
        try {
            CheckinSettings.State checkin = new CheckinSettings(app).load();
            if (checkin.isActive()) SafetyNetWork.reportDeviceState(app, checkin);
        } catch (Exception error) {
            Log.w(TAG, "device state not queued: " + error.getClass().getSimpleName());
        }
    }
}
