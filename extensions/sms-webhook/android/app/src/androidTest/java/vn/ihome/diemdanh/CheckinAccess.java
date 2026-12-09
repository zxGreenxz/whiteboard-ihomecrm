package vn.ihome.diemdanh;

import android.app.Activity;
import android.app.UiAutomation;
import android.content.Context;
import android.view.View;

import androidx.test.core.app.ActivityScenario;
import androidx.work.WorkManager;

import org.json.JSONObject;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

/**
 * Test-only bridge: the call-log device tests live in their own package and reach the check-in
 * fixtures and package-private hooks through here, so the app's own API is not widened for them.
 * Every reply stays inside the process; nothing here reaches a server.
 */
public final class CheckinAccess {
    public static final String JSON = "application/json; charset=utf-8";

    private CheckinAccess() {}

    public interface Responder {
        Reply respond(String id, String payload) throws IOException;
    }

    public static final class Reply {
        final int status;
        final String body;

        public Reply(int status, String body) {
            this.status = status;
            this.body = body;
        }
    }

    /** No work, no alarm, no pairing and an empty outbox. */
    public static void reset(Context context) throws Exception {
        WorkManager.getInstance(context).cancelAllWork().getResult().get();
        SlotScheduler.cancel(context);
        new CheckinSettings(context).clearForTest();
        new QueueStore(context).clearAll();
    }

    /** The thread inside {@link #drain}; only it gets the test's answers. */
    private static volatile Thread draining;

    /**
     * Replaces the transport of DeliveryWork with a fake; every reply is JSON. The app schedules
     * DeliveryWork by itself whenever it queues a record; such a background run is answered 503,
     * which leaves its records pending, so only the test's own drain decides what is delivered.
     */
    public static void respond(Responder responder) {
        DeliveryWork.transport = (endpoint, token, id, payload) -> {
            if (Thread.currentThread() != draining) return new DeliveryWork.HttpResult(503, "", JSON);
            Reply reply = responder.respond(id, payload);
            return new DeliveryWork.HttpResult(reply.status, reply.body, JSON);
        };
    }

    /**
     * One run of the delivery loop in this thread, holding the lock of DeliveryWork so a background
     * run cannot work on the same records meanwhile; returns the name of its outcome.
     */
    public static String drain(Context context) {
        DeliveryWork.SENDING.lock();
        draining = Thread.currentThread();
        try {
            return DeliveryWork.drain(context, () -> false).name();
        } finally {
            draining = null;
            DeliveryWork.SENDING.unlock();
        }
    }

    public static JSONObject quietSettings(int version) throws Exception {
        return Fixtures.quietSettings(version);
    }

    /** The settings block of a server that knows the call log. */
    public static JSONObject withCallLog(JSONObject settings, boolean enabled) throws Exception {
        return settings.put("callLog", new JSONObject().put("enabled", enabled));
    }

    public static CheckinSettings.State pair(Context context, JSONObject settings) {
        return Fixtures.pair(new CheckinSettings(context), settings);
    }

    /**
     * A new code gives a new credential, as pairing again from the CRM does, through the app's own
     * pairing: only this thread's request is answered, with a valid receipt; others get 503.
     */
    public static CheckinSettings.State pairAgain(Context context, String code, JSONObject settings) {
        Thread caller = Thread.currentThread();
        DeliveryWork.Transport previous = DeliveryWork.transport;
        DeliveryWork.transport = (endpoint, token, id, payload) -> {
            if (Thread.currentThread() != caller) return new DeliveryWork.HttpResult(503, "", JSON);
            try {
                return new DeliveryWork.HttpResult(200, Fixtures.receipt(id, "paired", settings), JSON);
            } catch (Exception error) {
                throw new IOException(error);
            }
        };
        try {
            Pairing.Result result = Pairing.pair(context, code);
            if (!result.paired) throw new AssertionError("Pairing again failed: " + result.message);
        } finally {
            DeliveryWork.transport = previous;
        }
        return new CheckinSettings(context).load();
    }

    /** What a valid receipt does to the stored settings. */
    public static void applyServerSettings(Context context, JSONObject settings) {
        long now = System.currentTimeMillis();
        new CheckinSettings(context).applyServerSettings(settings, now, now);
    }

    /** Decrypted payloads of the records of one event that still wait to be sent. */
    public static List<JSONObject> pending(Context context, String event) throws Exception {
        List<JSONObject> result = new ArrayList<>();
        for (QueueStore.Pending row : new QueueStore(context).pending(1_000)) {
            if (event.equals(row.event)) result.add(new JSONObject(row.payload()));
        }
        return result;
    }

    public static String receipt(String id, String status, JSONObject settings) throws Exception {
        return Fixtures.receipt(id, status, settings);
    }

    /** The device block check-in would send now, built by the app's own code. */
    public static JSONObject deviceBlock(Context context) throws Exception {
        return DeviceHealth.snapshot(context, new CheckinSettings(context).load());
    }

    /** Records a slot without a location through the app's own recording path. */
    public static void recordSlot(Context context, long slotMs) throws Exception {
        SlotRecorder.record(context, slotMs, new CheckinSettings(context).load(),
                CheckinPolicy.Fix.none(CheckinPolicy.REASON_TIMEOUT), null);
    }

    public static String shell(UiAutomation automation, String command) throws IOException {
        return Fixtures.shell(automation, command);
    }

    /** {@code file} is the name ci-device.sh pulls, without .png. */
    public static void screenshot(UiAutomation automation, String file) throws IOException {
        Fixtures.screenshotFile(automation, file);
    }

    public static <A extends Activity> void waitForText(ActivityScenario<A> scenario, String text) {
        Fixtures.waitForText(scenario, text);
    }

    public static boolean containsText(View view, String text) {
        return Fixtures.containsText(view, text);
    }
}
