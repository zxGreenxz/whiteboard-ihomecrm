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
 * log only while paired, allowed by the server, turned on by the person and permitted by Android;
 * whenever it becomes active it starts from the newest row, so no earlier call is ever sent.
 */
public final class CallFeature {
    private static final String TAG = "CuocGoi";
    /** One reader at a time: the trigger, the safety net, the screens and boot all come through here. */
    private static final Object SYNC = new Object();
    /** Queries of CallPolicy.BATCH rows per look; anything beyond waits for the next look. */
    private static final int MAX_QUERIES = 5;

    private CallFeature() {}

    /** Only reads: no permission is requested and nothing is scheduled. */
    public static CallPolicy.Status status(Context context) {
        Context app = context.getApplicationContext();
        CheckinSettings.State checkin = new CheckinSettings(app).load();
        if (!checkin.paired) return CallPolicy.Status.NOT_PAIRED;
        CallSettings.State local = new CallSettings(app).load();
        return CallPolicy.status(checkin.paired, checkin.revoked, checkin.suspended,
                CallPolicy.support(checkin.serverSettings()), local.optIn, CallLogReader.granted(app));
    }

    /**
     * What opening the app, the safety net and a reboot run: catch up on new calls, and keep the
     * trigger on the log only while active. An unpaired phone is left alone. Never throws.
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
            if (active && !stopped.getAsBoolean()) CallTriggerWork.waitForNextChange(app);
        }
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
            CallPolicy.Status status = CallPolicy.status(checkin.paired, checkin.revoked, checkin.suspended,
                    CallPolicy.support(checkin.serverSettings()), local.optIn, CallLogReader.granted(app));
            if (status != CallPolicy.Status.SENDING) {
                if (!local.markedFor.isEmpty()) store.unmark();
                return false;
            }
            Long newest = CallLogReader.newestId(app);
            if (newest == null) return false;
            String pairing = CheckinPolicy.destinationBinding(BuildConfig.INGEST_ENDPOINT, checkin.token);
            if (!pairing.equals(local.markedFor) || newest < local.lastId) {
                // Just became active (turned on, permission back, company back, paired again), or the
                // log was cleared: only calls after this moment are sent.
                store.mark(pairing, newest);
                return true;
            }
            int[] queued = new int[1];
            try {
                readNew(app, store, checkin, local.lastId, newest, queued);
            } finally {
                // Also after a failure part-way: what was queued before it is sent.
                if (queued[0] > 0) DeliveryWork.schedule(app);
            }
            return true;
        }
    }

    private static void readNew(Context app, CallSettings store, CheckinSettings.State checkin, long fromId,
                                long newest, int[] queued) {
        QueueStore queue = new QueueStore(app);
        long lastId = fromId;
        for (int query = 0; query < MAX_QUERIES && lastId < newest; query++) {
            List<CallLogReader.Row> rows = CallLogReader.after(app, lastId, CallPolicy.BATCH);
            if (rows == null || rows.isEmpty()) break;
            long nowMs = checkin.correctedNow();
            for (CallLogReader.Row row : rows) {
                long startedMs = row.dateMs + checkin.clockOffsetMs;
                if (!CallPolicy.tooOld(startedMs, nowMs)) {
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
            if (CallPolicy.support(checkin.serverSettings()) != CallPolicy.Support.ENABLED) return status(app);
            new CallSettings(app).setOptIn(true);
            if (sync(app)) CallTriggerWork.ensure(app);
        }
        reportState(app);
        return status(app);
    }

    /** Turned off: no more reading, no trigger, and the calls not yet confirmed are deleted unsent. */
    static void disable(Context context) {
        Context app = context.getApplicationContext();
        synchronized (SYNC) {
            new CallSettings(app).setOptIn(false);
            CallTriggerWork.cancel(app);
            new QueueStore(app).dropUnsentCalls();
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
            CallPolicy.putDeviceValue(device, settings, new CallSettings(app).load().optIn, CallLogReader.granted(app));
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
