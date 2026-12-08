package vn.ihome.cuocgoi;

import android.Manifest;
import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.Uri;
import android.os.SystemClock;
import android.provider.CallLog;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.TextView;

import androidx.test.core.app.ActivityScenario;
import androidx.test.core.app.ApplicationProvider;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.work.WorkInfo;
import androidx.work.WorkManager;

import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.IOException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Function;

import vn.ihome.diemdanh.BootReceiver;
import vn.ihome.diemdanh.CheckinAccess;
import vn.ihome.diemdanh.CheckinPolicy;
import vn.ihome.diemdanh.CheckinSettings;
import vn.ihome.diemdanh.QueueStore;
import vn.ihome.diemdanh.SafetyNetWork;
import vn.ihome.smsgateway.HomeActivity;

import static org.junit.Assert.*;

/**
 * The call log on the disposable CI emulator. Rows are added to the emulator's own call log by the
 * shell user (`content insert`), with synthetic numbers 0900000000–0900000099 only, and removed
 * again; a fake transport keeps every test off the network.
 */
@RunWith(AndroidJUnit4.class)
public final class CuocGoiDeviceTest {
    /** Selection for the rows these tests add; written without spaces for the shell's tokenizer. */
    private static final String SEEDED = "number>='0900000000'AND(number<='0900000099')";
    private static final int ALLOWED = CallPolicy.PRESENTATION_ALLOWED;
    private static final int RESTRICTED = 2;
    private static final long MINUTE_MS = 60_000L;
    private static final long DAY_MS = 24L * 60L * MINUTE_MS;
    /** The device block of 2.0.0, the only one a server without the call log accepts. */
    private static final Set<String> DEVICE_200 = new TreeSet<>(Arrays.asList("manufacturer", "model", "sdkInt",
            "appVersion", "batteryPct", "charging", "idle", "powerSave", "locationEnabled", "locationPermission",
            "batteryOptimizationIgnored", "exactAlarmAllowed", "paused"));
    private static final String HEADLINE_OFF = "Chưa bật trên máy này";
    private static final String HEADLINE_SENDING = "Đang gửi nhật ký cuộc gọi";
    private static final String ENABLE = "Bật gửi nhật ký cuộc gọi";
    private static final String DISABLE = "Tắt gửi nhật ký cuộc gọi";
    /** Null until the first row of this run: whether the shell user's `content insert` adds rows here. */
    private static Boolean shellWrites;

    private Instrumentation instrumentation;
    private Context context;
    private UiAutomation automation;
    private CallSettings calls;
    private final List<String> posted = Collections.synchronizedList(new ArrayList<>());

    @Before public void isolate() throws Exception {
        instrumentation = InstrumentationRegistry.getInstrumentation();
        context = ApplicationProvider.getApplicationContext();
        automation = instrumentation.getUiAutomation();
        refuseEverything();
        CheckinAccess.reset(context);
        calls = new CallSettings(context);
        calls.clearForTest();
        automation.grantRuntimePermission(context.getPackageName(), Manifest.permission.READ_CALL_LOG);
        // READ_CALL_LOG is a restricted permission; adb installs allow it, so the grant must hold here.
        assertTrue("READ_CALL_LOG must be granted for these tests", CallLogReader.granted(context));
        clearSeededCalls();
    }

    @After public void removeFixture() throws Exception {
        refuseEverything();
        CheckinAccess.reset(context);
        calls.clearForTest();
        clearSeededCalls();
    }

    // ---- Reading the log ---------------------------------------------------------------------

    @Test public void turningOnSendsNoEarlierCallAndQueuesTheNextOnesAsTheServerExpects() throws Exception {
        CheckinSettings.State state = pairWithCallLog(true);
        long now = System.currentTimeMillis();
        seed("0900000011", 1, now - 60L * MINUTE_MS, 30, ALLOWED);
        long markId = seed("0900000012", 2, now - 30L * MINUTE_MS, 75, ALLOWED);
        assertEquals(CallPolicy.Status.OFF, CallFeature.status(context));
        assertFalse("Nothing is read before the person turns it on", CallFeature.sync(context));
        assertTrue(pendingCalls().isEmpty());

        assertEquals(CallPolicy.Status.SENDING, CallFeature.enable(context));
        assertTrue(calls.load().optIn);
        assertEquals("The mark is the newest row at the moment it is turned on", markId, calls.load().lastId);
        assertTrue("Calls from before turning it on are never queued", pendingCalls().isEmpty());
        awaitTrigger(true);

        long incomingAt = now - 5L * MINUTE_MS;
        long missedAt = now - 4L * MINUTE_MS;
        long hiddenAt = now - 3L * MINUTE_MS;
        seed("0900000001", 1, incomingAt, 42, ALLOWED);
        seed("0900000002", 3, missedAt, 0, ALLOWED);
        seed("0900000003", 5, hiddenAt, 0, RESTRICTED);
        // Written to the log now, but older than the server keeps.
        long newest = seed("0900000004", 2, now - 20L * DAY_MS, 61, ALLOWED);
        assertTrue(CallFeature.sync(context));
        long offset = new CheckinSettings(context).load().clockOffsetMs;
        assertEquals("The too old row is passed over, not left behind", newest, calls.load().lastId);

        Map<String, JSONObject> byId = byId(pendingCalls());
        assertEquals(byId.keySet().toString(), 3, byId.size());
        expectCall(byId, state, incomingAt, offset, "incoming", 42, "0900000001");
        expectCall(byId, state, missedAt, offset, "missed", 0, "0900000002");
        expectCall(byId, state, hiddenAt, offset, "rejected", 0, null);
        for (JSONObject event : byId.values()) {
            assertFalse("A hidden number is never sent", event.toString().contains("0900000003"));
        }

        assertTrue(CallFeature.sync(context));
        assertEquals("A second look adds nothing", 3, pendingCalls().size());

        CheckinAccess.respond(answering(id -> "accepted"));
        assertEquals("DONE", CheckinAccess.drain(context));
        QueueStore queue = new QueueStore(context);
        QueueStore.Stats stats = queue.callStats();
        assertEquals(3, stats.sent);
        assertEquals(0, stats.pending);
        assertEquals(0, stats.failed);
        assertTrue(posted.containsAll(byId.keySet()));
        assertEquals("The check-in screen counts only its own slots", 0, queue.stats().sent);
        assertEquals(hiddenAt + offset, queue.lastSentCallMs());
    }

    @Test public void everyCallReceiptStatusEndsTheRecordAndAnUnknownOneDoesNot() throws Exception {
        pairWithCallLog(true);
        assertEquals(CallPolicy.Status.SENDING, CallFeature.enable(context));
        long now = System.currentTimeMillis();
        for (int call = 1; call <= 5; call++) seed("090000002" + call, 1, now - call * MINUTE_MS, call, ALLOWED);
        assertTrue(CallFeature.sync(context));
        List<JSONObject> queued = pendingCalls();
        assertEquals(5, queued.size());
        String[] statuses = {"accepted", "duplicate", "ignored_disabled", "ignored_too_old", "ignored_out_of_window"};
        Map<String, String> statusById = new HashMap<>();
        for (int index = 0; index < statuses.length; index++) statusById.put(queued.get(index).getString("id"), statuses[index]);

        CheckinAccess.respond(answering(statusById::get));
        assertEquals("DONE", CheckinAccess.drain(context));
        QueueStore queue = new QueueStore(context);
        assertEquals(4, queue.callStats().sent);
        assertEquals("A check-in status is no receipt for a call", 1, queue.callStats().failed);

        queue.retryFailed();
        assertEquals("The check-in screen's retry leaves calls alone", 1, queue.callStats().failed);
        queue.retryFailedCalls();
        assertEquals(0, queue.callStats().failed);
        assertEquals(1, queue.callStats().pending);
    }

    @Test public void turningItOffDropsUnsentCallsStopsTheTriggerAndTellsTheCrm() throws Exception {
        pairWithCallLog(true);
        assertEquals(CallPolicy.Status.SENDING, CallFeature.enable(context));
        awaitTrigger(true);
        long now = System.currentTimeMillis();
        seed("0900000031", 2, now - 2L * MINUTE_MS, 20, ALLOWED);
        seed("0900000032", 2, now - MINUTE_MS, 25, ALLOWED);
        assertTrue(CallFeature.sync(context));
        List<JSONObject> queued = pendingCalls();
        assertEquals(2, queued.size());
        String refused = queued.get(0).getString("id");
        // The first call is refused for good, the second waits for a server that is busy.
        CheckinAccess.respond(answering(id -> id.equals(refused) ? null : "busy"));
        CheckinAccess.drain(context);
        QueueStore queue = new QueueStore(context);
        assertEquals(1, queue.callStats().failed);
        assertEquals(1, queue.callStats().pending);

        refuseEverything();
        CallFeature.disable(context);
        assertFalse(calls.load().optIn);
        assertEquals("Neither the waiting nor the failed call is sent later", 0, queue.callStats().pending);
        assertEquals(0, queue.callStats().failed);
        awaitTrigger(false);
        List<JSONObject> states = CheckinAccess.pending(context, CheckinPolicy.EVENT_STATE);
        assertEquals(1, states.size());
        assertEquals("The CRM sees it turned off", CallPolicy.DEVICE_OFF,
                states.get(0).getJSONObject("device").getString("callLog"));

        seed("0900000033", 1, System.currentTimeMillis(), 5, ALLOWED);
        assertFalse(CallFeature.sync(context));
        assertTrue("Nothing is read once it is off", pendingCalls().isEmpty());
        assertEquals(CallPolicy.Status.OFF, CallFeature.status(context));
    }

    @Test public void withoutTheServerOrWithTheCompanyOffNothingIsReadAndCheckInIsUnchanged() throws Exception {
        // A server from before the feature: its settings have no callLog object.
        CheckinAccess.pair(context, CheckinAccess.quietSettings(3));
        calls.setOptIn(true);
        seed("0900000041", 1, System.currentTimeMillis() - MINUTE_MS, 9, ALLOWED);
        assertFalse(CallFeature.sync(context));
        CallFeature.heal(context);
        assertTrue(pendingCalls().isEmpty());
        assertEquals(CallPolicy.Status.COMPANY_OFF, CallFeature.status(context));
        awaitTrigger(false);

        // Turned on and permitted, yet check-in sends exactly what 2.0.0 sent: that server refuses unknown keys.
        assertEquals(DEVICE_200, keysOf(CheckinAccess.deviceBlock(context)));
        SafetyNetWork.reportDeviceState(context, new CheckinSettings(context).load());
        CheckinAccess.recordSlot(context, Instant.parse("2026-01-05T01:30:00Z").toEpochMilli());
        JSONObject state = single(CheckinAccess.pending(context, CheckinPolicy.EVENT_STATE));
        JSONObject ping = single(CheckinAccess.pending(context, CheckinPolicy.EVENT_PING));
        assertEquals(setOf("schemaVersion", "event", "id", "deviceId", "recordedAt", "device"), keysOf(state));
        assertEquals(DEVICE_200, keysOf(state.getJSONObject("device")));
        assertEquals(setOf("schemaVersion", "event", "id", "deviceId", "recordedAt", "slotAt", "settingsVersion",
                "fix", "reason", "device"), keysOf(ping));
        assertEquals(DEVICE_200, keysOf(ping.getJSONObject("device")));
        CheckinPolicy.validateEvent(state);
        CheckinPolicy.validateEvent(ping);

        // A server that knows the feature, with the company's switch off: still nothing is read.
        CheckinAccess.applyServerSettings(context, CheckinAccess.withCallLog(CheckinAccess.quietSettings(3), false));
        assertEquals("Turning it on is refused while the company has it off",
                CallPolicy.Status.COMPANY_OFF, CallFeature.enable(context));
        seed("0900000042", 1, System.currentTimeMillis(), 9, ALLOWED);
        assertFalse(CallFeature.sync(context));
        assertTrue(pendingCalls().isEmpty());
        awaitTrigger(false);
        JSONObject device = CheckinAccess.deviceBlock(context);
        Set<String> withCallLog = new TreeSet<>(DEVICE_200);
        withCallLog.add("callLog");
        assertEquals(withCallLog, keysOf(device));
        assertEquals(CallPolicy.DEVICE_ON, device.getString("callLog"));
    }

    @Test public void theTriggerOnTheLogReadsANewCallWithoutBeingAsked() throws Exception {
        CheckinSettings.State state = pairWithCallLog(true);
        assertEquals(CallPolicy.Status.SENDING, CallFeature.enable(context));
        awaitTrigger(true);
        // WorkManager records the work before it hands it to JobScheduler, which then starts watching the log.
        SystemClock.sleep(2_000L);
        long dateMs = System.currentTimeMillis() - MINUTE_MS;
        seed("0900000051", 1, dateMs, 12, ALLOWED);
        // No sync here: only the work triggered by the change of the log can read it.
        long deadline = SystemClock.uptimeMillis() + 90_000L;
        while (pendingCalls().isEmpty() && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(500L);
        List<JSONObject> queued = pendingCalls();
        assertEquals("The content trigger read the new call", 1, queued.size());
        assertEquals(CallPolicy.callId(state.deviceId, dateMs, "incoming", "0900000051"), queued.get(0).getString("id"));
        // Having run, it waits for the next change of the log.
        awaitTrigger(true);
    }

    @Test public void aClearedLogTakesAFreshMarkAndKeepsReading() throws Exception {
        pairWithCallLog(true);
        long now = System.currentTimeMillis();
        seed("0900000061", 1, now - 3L * MINUTE_MS, 10, ALLOWED);
        long markId = seed("0900000062", 1, now - 2L * MINUTE_MS, 10, ALLOWED);
        assertEquals(CallPolicy.Status.SENDING, CallFeature.enable(context));
        assertEquals(markId, calls.load().lastId);

        clearSeededCalls();
        long deadline = SystemClock.uptimeMillis() + 10_000L;
        while (newestId() >= markId && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(100L);
        long newest = newestId();
        assertTrue(newest < markId);
        assertTrue(CallFeature.sync(context));
        assertEquals("The mark follows the cleared log down", newest, calls.load().lastId);
        assertTrue(pendingCalls().isEmpty());

        long dateMs = System.currentTimeMillis() - MINUTE_MS;
        seed("0900000063", 3, dateMs, 0, ALLOWED);
        assertTrue(CallFeature.sync(context));
        List<JSONObject> queued = pendingCalls();
        assertEquals(1, queued.size());
        assertEquals("0900000063", queued.get(0).getJSONObject("call").getString("number"));
    }

    @Test public void aRefusedAccountStopsReadingAndStartsAfreshOnceAllowedAgain() throws Exception {
        pairWithCallLog(true);
        assertEquals(CallPolicy.Status.SENDING, CallFeature.enable(context));
        awaitTrigger(true);
        seed("0900000071", 1, System.currentTimeMillis() - MINUTE_MS, 8, ALLOWED);
        assertTrue(CallFeature.sync(context));
        assertEquals(1, pendingCalls().size());

        CheckinAccess.respond((id, payload) -> {
            posted.add(id);
            return new CheckinAccess.Reply(403, "{\"error\":\"forbidden\"}");
        });
        assertEquals("SUSPENDED", CheckinAccess.drain(context));
        assertEquals(CallPolicy.Status.SUSPENDED, CallFeature.status(context));
        awaitTrigger(false);
        long meanwhileAt = System.currentTimeMillis() - 30_000L;
        seed("0900000072", 1, meanwhileAt, 8, ALLOWED);
        assertFalse("No reading while the account is refused", CallFeature.sync(context));
        assertEquals("The call read before waits for the account", 1, pendingCalls().size());

        CheckinAccess.respond(answering(id -> "accepted"));
        assertEquals("DONE", CheckinAccess.drain(context));
        assertEquals(CallPolicy.Status.SENDING, CallFeature.status(context));
        CallFeature.heal(context);
        awaitTrigger(true);
        long laterAt = System.currentTimeMillis();
        seed("0900000073", 1, laterAt, 8, ALLOWED);
        assertTrue(CallFeature.sync(context));
        List<JSONObject> queued = pendingCalls();
        assertEquals(1, queued.size());
        assertEquals("0900000073", queued.get(0).getJSONObject("call").getString("number"));
        for (JSONObject event : queued) assertFalse(event.toString().contains("0900000072"));
    }

    @Test public void aRemovedPhoneStopsReadingAndAPhonePairedAgainStartsAfresh() throws Exception {
        pairWithCallLog(true);
        assertEquals(CallPolicy.Status.SENDING, CallFeature.enable(context));
        awaitTrigger(true);
        CheckinSettings.State before = new CheckinSettings(context).load();
        SafetyNetWork.reportDeviceState(context, before);
        CheckinAccess.respond((id, payload) -> {
            posted.add(id);
            return new CheckinAccess.Reply(401, "{\"error\":\"unauthorized\"}");
        });
        assertEquals("REVOKED", CheckinAccess.drain(context));
        assertEquals(CallPolicy.Status.REVOKED, CallFeature.status(context));
        awaitTrigger(false);
        seed("0900000081", 1, System.currentTimeMillis() - MINUTE_MS, 8, ALLOWED);
        assertFalse(CallFeature.sync(context));
        assertTrue(pendingCalls().isEmpty());

        // Paired again with a new code: the person's choice stays, the mark is new.
        refuseEverything();
        CheckinAccess.pairAgain(context, "HGFEDCBA23", CheckinAccess.withCallLog(CheckinAccess.quietSettings(4), true));
        assertEquals(CallPolicy.Status.SENDING, CallFeature.status(context));
        assertTrue(CallFeature.sync(context));
        assertTrue("A call from before the new pairing is never sent", pendingCalls().isEmpty());
        seed("0900000082", 1, System.currentTimeMillis(), 8, ALLOWED);
        assertTrue(CallFeature.sync(context));
        JSONObject queued = single(pendingCalls());
        assertEquals("0900000082", queued.getJSONObject("call").getString("number"));
        assertEquals(new CheckinSettings(context).load().deviceId, queued.getString("deviceId"));
    }

    @Test public void aRestartIsNotAFreshStartAndSetsTheTriggerAgain() throws Exception {
        pairWithCallLog(true);
        assertEquals(CallPolicy.Status.SENDING, CallFeature.enable(context));
        awaitTrigger(true);
        // What a reboot does to the trigger before the app runs again.
        CallTriggerWork.cancel(context);
        awaitTrigger(false);
        seed("0900000091", 2, System.currentTimeMillis() - MINUTE_MS, 33, ALLOWED);

        new BootReceiver().onReceive(context, new Intent(Intent.ACTION_BOOT_COMPLETED));
        JSONObject queued = single(pendingCalls());
        assertEquals("A call made while the phone was off is still sent", "0900000091",
                queued.getJSONObject("call").getString("number"));
        awaitTrigger(true);
    }

    // ---- Screens -----------------------------------------------------------------------------

    @Test public void theScreensSayWhyNothingIsSentAndOfferNothingToTurnOn() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            awaitShown(scenario, "Máy chưa ghép với tài khoản CRM");
            awaitShown(scenario, "Mở phần Điểm danh");
            scenario.onActivity(activity -> {
                View root = activity.getWindow().getDecorView();
                assertNotNull(shown(root, MainActivity.DISCLOSURE));
                assertNull(shown(root, ENABLE));
                assertNull(shown(root, DISABLE));
            });
        }
        expectHomeLine(CallPolicy.Status.NOT_PAIRED);

        pairWithCallLog(false);
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            awaitShown(scenario, "Công ty chưa bật nhật ký cuộc gọi");
            scenario.onActivity(activity -> {
                View root = activity.getWindow().getDecorView();
                assertNull("Nothing to turn on while the company has it off", shown(root, ENABLE));
                assertNull(shown(root, "Mở phần Điểm danh"));
            });
            instrumentation.waitForIdleSync();
            CheckinAccess.screenshot(automation, "cuocgoi-company-off");
        }
        expectHomeLine(CallPolicy.Status.COMPANY_OFF);
        awaitTrigger(false);
        assertFalse(calls.load().optIn);
    }

    @Test public void turningItOnAndOffOnTheScreenAndWhatTheScreensShowMeanwhile() throws Exception {
        CheckinSettings.State state = pairWithCallLog(true);
        long markId = seed("0900000095", 1, System.currentTimeMillis() - 10L * MINUTE_MS, 50, ALLOWED);
        Instrumentation.ActivityMonitor permissionRequests = instrumentation.addMonitor(
                new IntentFilter("android.content.pm.action.REQUEST_PERMISSIONS"), null, false);
        try {
            try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
                awaitShown(scenario, HEADLINE_OFF);
                awaitShown(scenario, ENABLE);
                instrumentation.waitForIdleSync();
                CheckinAccess.screenshot(automation, "cuocgoi-off");
                click(scenario, ENABLE);
                awaitShown(scenario, HEADLINE_SENDING);
                awaitShown(scenario, DISABLE);
            }
            assertEquals("Granted already, so Android is not asked again", 0, permissionRequests.getHits());
        } finally {
            instrumentation.removeMonitor(permissionRequests);
        }
        assertTrue(calls.load().optIn);
        assertEquals(markId, calls.load().lastId);
        assertTrue(pendingCalls().isEmpty());
        awaitTrigger(true);

        long dateMs = System.currentTimeMillis() - MINUTE_MS;
        seed("0900000096", 1, dateMs, 64, ALLOWED);
        assertTrue(CallFeature.sync(context));
        CheckinAccess.respond(answering(id -> "accepted"));
        assertEquals("DONE", CheckinAccess.drain(context));
        assertEquals(1, new QueueStore(context).callStats().sent);
        refuseEverything();

        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            awaitShown(scenario, "Đã gửi 1 cuộc · đang chờ 0 · lỗi 0");
            scenario.onActivity(activity -> {
                View root = activity.getWindow().getDecorView();
                assertNotNull(shown(root, HEADLINE_SENDING));
                assertNotNull(shown(root, DISABLE));
                assertNull(shown(root, ENABLE));
                assertNull("The time of the last call is shown", shown(root, "Cuộc gọi gần nhất đã gửi: chưa có"));
                assertNotNull(shown(root, "Cuộc gọi gần nhất đã gửi: "));
                assertNull("No phone number on screen", shown(root, "090000"));
            });
            instrumentation.waitForIdleSync();
            CheckinAccess.screenshot(automation, "cuocgoi-status");
        }
        try (ActivityScenario<HomeActivity> scenario = ActivityScenario.launch(HomeActivity.class)) {
            awaitShown(scenario, CallPolicy.homeLine(CallPolicy.Status.SENDING));
            scenario.onActivity(activity -> assertNull(shown(activity.getWindow().getDecorView(), "090000")));
            instrumentation.waitForIdleSync();
            CheckinAccess.screenshot(automation, "cuocgoi-home");
        }

        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            awaitShown(scenario, DISABLE);
            click(scenario, DISABLE);
            awaitShown(scenario, HEADLINE_OFF);
        }
        assertFalse(calls.load().optIn);
        awaitTrigger(false);
        expectHomeLine(CallPolicy.Status.OFF);
        assertEquals(state.deviceId, new CheckinSettings(context).load().deviceId);
    }

    // ---- Helpers -----------------------------------------------------------------------------

    private CheckinSettings.State pairWithCallLog(boolean enabled) throws Exception {
        return CheckinAccess.pair(context, CheckinAccess.withCallLog(CheckinAccess.quietSettings(3), enabled));
    }

    /** Every request fails as a busy server would, so nothing is delivered unless a test says so. */
    private void refuseEverything() {
        CheckinAccess.respond((id, payload) -> {
            posted.add(id);
            return new CheckinAccess.Reply(503, "");
        });
    }

    /**
     * A valid receipt for each record: a call gets the status named for its id (null = a 400 refusal,
     * "busy" = 503), a device state gets "state".
     */
    private CheckinAccess.Responder answering(Function<String, String> callStatus) throws Exception {
        JSONObject settings = CheckinAccess.withCallLog(CheckinAccess.quietSettings(3), true);
        return (id, payload) -> {
            posted.add(id);
            try {
                String event = new JSONObject(payload).getString("event");
                String status = CallPolicy.EVENT.equals(event) ? callStatus.apply(id)
                        : CheckinPolicy.EVENT_STATE.equals(event) ? "state" : "accepted";
                if (status == null) return new CheckinAccess.Reply(400, "{\"error\":\"invalid\"}");
                if ("busy".equals(status)) return new CheckinAccess.Reply(503, "");
                return new CheckinAccess.Reply(201, CheckinAccess.receipt(id, status, settings));
            } catch (Exception error) {
                throw new IOException(error);
            }
        };
    }

    /**
     * Adds a row as the phone app does after a call and waits until this app reads it; returns its _ID.
     * The shell user's `content insert` comes first. Where it leaves no row (Android 10), the row goes
     * through CallLogSeeder of the test APK instead; ci-device.sh records which way each release took.
     */
    private long seed(String number, int type, long dateMs, int durationSec, int presentation) throws Exception {
        long before = newestId();
        String output = "";
        if (!Boolean.FALSE.equals(shellWrites)) {
            output = shell("content insert --uri content://call_log/calls --bind number:s:" + number
                    + " --bind type:i:" + type + " --bind date:l:" + dateMs + " --bind duration:i:" + durationSec
                    + " --bind presentation:i:" + presentation);
            long after = awaitRowAbove(before);
            if (after > before) {
                if (shellWrites == null) noteSeedPath(true);
                return after;
            }
            assertNull("The shell added rows earlier in this run and now did not: " + output.trim(), shellWrites);
            noteSeedPath(false);
        }
        ContentValues row = new ContentValues();
        row.put(CallLog.Calls.NUMBER, number);
        row.put(CallLog.Calls.TYPE, type);
        row.put(CallLog.Calls.DATE, dateMs);
        row.put(CallLog.Calls.DURATION, durationSec);
        row.put(CallLog.Calls.NUMBER_PRESENTATION, presentation);
        context.getContentResolver().insert(seeder(), row);
        long after = awaitRowAbove(before);
        assertTrue("Neither the shell (" + output.trim() + ") nor the test APK added a row to the call log",
                after > before);
        return after;
    }

    /** The newest _ID once it is above {@code before}, or {@code before} after 8 seconds. */
    private long awaitRowAbove(long before) {
        long deadline = SystemClock.uptimeMillis() + 8_000L;
        long after = newestId();
        while (after <= before && SystemClock.uptimeMillis() < deadline) {
            SystemClock.sleep(100L);
            after = newestId();
        }
        return after;
    }

    /** Decided once per run, and left in /data/local/tmp for ci-device.sh to put in the evidence. */
    private void noteSeedPath(boolean byShell) throws IOException {
        shellWrites = byShell;
        if (!byShell) {
            // As `pm grant` would; adb installs allow this restricted permission for the test APK.
            automation.grantRuntimePermission(testPackage(), Manifest.permission.WRITE_CALL_LOG);
        }
        shell("touch /data/local/tmp/cuocgoi-seed-" + (byShell ? "shell" : "test-apk"));
    }

    private static String testPackage() {
        return InstrumentationRegistry.getInstrumentation().getContext().getPackageName();
    }

    private static Uri seeder() {
        return Uri.parse("content://" + testPackage() + ".callseed/calls");
    }

    private long newestId() {
        Long newest = CallLogReader.newestId(context);
        assertNotNull("The app must be able to read the call log", newest);
        return newest;
    }

    private void clearSeededCalls() throws IOException {
        shell("content delete --uri content://call_log/calls --where " + SEEDED);
        if (Boolean.FALSE.equals(shellWrites)) {
            context.getContentResolver().delete(seeder(), SEEDED, null);
        }
    }

    private String shell(String command) throws IOException {
        return CheckinAccess.shell(automation, command);
    }

    private List<JSONObject> pendingCalls() throws Exception {
        return CheckinAccess.pending(context, CallPolicy.EVENT);
    }

    private static Map<String, JSONObject> byId(List<JSONObject> events) throws Exception {
        Map<String, JSONObject> result = new HashMap<>();
        for (JSONObject event : events) result.put(event.getString("id"), event);
        return result;
    }

    private static JSONObject single(List<JSONObject> events) {
        assertEquals(1, events.size());
        return events.get(0);
    }

    private static void expectCall(Map<String, JSONObject> byId, CheckinSettings.State state, long dateMs, long offsetMs,
                                   String type, int durationSec, String number) throws Exception {
        JSONObject event = byId.get(CallPolicy.callId(state.deviceId, dateMs, type, number));
        assertNotNull(type + " must be queued under the id of the raw DATE", event);
        assertEquals(setOf("schemaVersion", "event", "id", "deviceId", "recordedAt", "call"), keysOf(event));
        assertEquals(1, event.getInt("schemaVersion"));
        assertEquals(CallPolicy.EVENT, event.getString("event"));
        assertEquals(state.deviceId, event.getString("deviceId"));
        JSONObject call = event.getJSONObject("call");
        assertEquals(setOf("startedAt", "type", "durationSec", "number"), keysOf(call));
        assertEquals(CheckinPolicy.formatInstant(dateMs + offsetMs), call.getString("startedAt"));
        assertEquals(type, call.getString("type"));
        assertEquals(durationSec, call.getInt("durationSec"));
        if (number == null) {
            assertTrue(call.has("number"));
            assertTrue(call.isNull("number"));
        } else {
            assertEquals(number, call.getString("number"));
        }
        CallPolicy.validateEvent(event);
    }

    private List<WorkInfo> triggerWork() throws Exception {
        return WorkManager.getInstance(context).getWorkInfosForUniqueWork(CallTriggerWork.UNIQUE_NAME).get();
    }

    /** Waiting = a trigger is enqueued and none is running; gone = nothing left to run. */
    private void awaitTrigger(boolean waiting) throws Exception {
        long deadline = SystemClock.uptimeMillis() + 15_000L;
        boolean matched = false;
        while (!matched && SystemClock.uptimeMillis() < deadline) {
            boolean enqueued = false;
            boolean unfinished = false;
            for (WorkInfo info : triggerWork()) {
                if (info.getState() == WorkInfo.State.ENQUEUED) enqueued = true;
                if (!info.getState().isFinished()) unfinished = true;
            }
            matched = waiting ? enqueued : !unfinished;
            if (!matched) SystemClock.sleep(100L);
        }
        assertTrue(waiting ? "The trigger on the call log must be waiting" : "No trigger may be left", matched);
    }

    private void expectHomeLine(CallPolicy.Status status) {
        try (ActivityScenario<HomeActivity> scenario = ActivityScenario.launch(HomeActivity.class)) {
            awaitShown(scenario, CallPolicy.homeLine(status));
            scenario.onActivity(activity -> assertNotNull(shown(activity.getWindow().getDecorView(), "Cuộc gọi")));
        }
    }

    private static <A extends Activity> void awaitShown(ActivityScenario<A> scenario, String text) {
        long deadline = SystemClock.uptimeMillis() + 10_000L;
        AtomicReference<TextView> found = new AtomicReference<>();
        while (found.get() == null && SystemClock.uptimeMillis() < deadline) {
            scenario.onActivity(activity -> found.set(shown(activity.getWindow().getDecorView(), text)));
            if (found.get() == null) SystemClock.sleep(50L);
        }
        assertNotNull("Expected on screen: " + text, found.get());
    }

    private static <A extends Activity> void click(ActivityScenario<A> scenario, String label) {
        scenario.onActivity(activity -> {
            TextView view = shown(activity.getWindow().getDecorView(), label);
            assertTrue(label, view instanceof Button);
            assertTrue(view.performClick());
        });
    }

    /** A visible text view that contains {@code text}; views hidden by the screen do not count. */
    private static TextView shown(View view, String text) {
        if (!view.isShown()) return null;
        if (view instanceof TextView && ((TextView) view).getText().toString().contains(text)) return (TextView) view;
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int index = 0; index < group.getChildCount(); index++) {
                TextView found = shown(group.getChildAt(index), text);
                if (found != null) return found;
            }
        }
        return null;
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
}
