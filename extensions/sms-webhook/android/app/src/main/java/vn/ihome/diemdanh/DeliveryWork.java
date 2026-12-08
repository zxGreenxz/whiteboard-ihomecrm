package vn.ihome.diemdanh;

import android.content.Context;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.BooleanSupplier;

import javax.net.ssl.HttpsURLConnection;

import vn.ihome.cuocgoi.CallFeature;
import vn.ihome.smsgateway.BuildConfig;

/**
 * Sends the outbox, check-in records and call-log calls alike; a record is done only after a
 * receipt pinned to its id.
 */
public final class DeliveryWork extends Worker {
    private static final String TAG = "DiemDanhDelivery";
    private static final String UNIQUE_NAME = "diemdanh-outbox";
    private static final int BATCH = 30;
    private static final int MAX_RECEIPT_BYTES = 16 * 1024;
    /** One drain at a time; package-private so a device test that drains in its own thread can hold it. */
    static final ReentrantLock SENDING = new ReentrantLock();

    /** Replaced by a fake in the device tests so they never reach a server. */
    static volatile Transport transport = new HttpsTransport();

    public DeliveryWork(@NonNull Context context, @NonNull WorkerParameters parameters) {
        super(context, parameters);
    }

    interface Transport {
        HttpResult post(String endpoint, String token, String id, String payload) throws IOException;
    }

    static final class HttpResult {
        final int status;
        final String body;
        final String contentType;

        HttpResult(int status, String body, String contentType) {
            this.status = status;
            this.body = body;
            this.contentType = contentType;
        }

        boolean isJson() {
            return contentType != null && "application/json".equalsIgnoreCase(contentType.split(";")[0].trim());
        }
    }

    enum Outcome { DONE, RETRY, REVOKED, SUSPENDED }

    /** REPLACE, not APPEND: a new record must not sit behind a retry that is backing off for hours. */
    public static void schedule(Context context) {
        WorkManager.getInstance(context.getApplicationContext()).enqueueUniqueWork(UNIQUE_NAME,
                ExistingWorkPolicy.REPLACE,
                new OneTimeWorkRequest.Builder(DeliveryWork.class)
                        .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                        .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                        .build());
    }

    @NonNull @Override public Result doWork() {
        if (!SENDING.tryLock()) return Result.retry();
        try {
            return drain(getApplicationContext(), this::isStopped) == Outcome.RETRY ? Result.retry() : Result.success();
        } catch (Exception error) {
            // WorkManager persists retries; no exception text or payload goes into its data or logs.
            Log.w(TAG, "delivery failed: " + error.getClass().getSimpleName());
            return Result.retry();
        } finally {
            SENDING.unlock();
        }
    }

    /**
     * Check-in comes first: the outbox hands out health reports and slots before calls, a slot
     * queued while calls are on their way is taken before the next call, and a busy answer to a
     * call (408, 429, 5xx) only holds the remaining calls back until the retry. Any other trouble
     * (no network, a 401/403 that is not the function's own) stops the whole run, as before.
     */
    static Outcome drain(Context context, BooleanSupplier stopped) {
        CheckinSettings configuration = new CheckinSettings(context);
        QueueStore store = new QueueStore(context);
        boolean callsHeld = false;
        while (true) {
            List<QueueStore.Pending> batch = store.pending(BATCH, !callsHeld);
            if (batch.isEmpty()) return callsHeld ? Outcome.RETRY : Outcome.DONE;
            for (QueueStore.Pending item : batch) {
                if (stopped.getAsBoolean()) return Outcome.RETRY;
                boolean call = CheckinPolicy.EVENT_CALL.equals(item.event);
                if (call && store.hasPendingCheckin()) break;
                CheckinSettings.State state = configuration.load();
                if (!state.isActive()) return Outcome.DONE;
                if (!CheckinPolicy.destinationBinding(BuildConfig.INGEST_ENDPOINT, state.token).equals(item.destinationHash)) {
                    store.markFailed(item.id, "Bản ghi của lần ghép nối trước; không gửi sang tài khoản mới.");
                    continue;
                }
                String payload;
                try {
                    payload = item.payload();
                } catch (Exception error) {
                    store.markFailed(item.id, "Không giải mã được bản ghi.");
                    continue;
                }
                if (!store.isPending(item.id)) continue;
                long startedMs = System.currentTimeMillis();
                HttpResult response;
                try {
                    response = transport.post(BuildConfig.INGEST_ENDPOINT, state.token, item.id, payload);
                } catch (IOException error) {
                    store.noteRetry(item.id, "Mạng chưa sẵn sàng; sẽ tự thử lại.");
                    return Outcome.RETRY;
                }
                long finishedMs = System.currentTimeMillis();
                int status = response.status;
                if (CheckinPolicy.deviceRevoked(status, response.body)) {
                    if (revoke(context, configuration, state.token)) return Outcome.REVOKED;
                    continue;
                }
                if (CheckinPolicy.accountRefused(status, response.body)) {
                    if (suspend(context, configuration, state.token)) return Outcome.SUSPENDED;
                    continue;
                }
                if (status >= 200 && status <= 299) {
                    try {
                        CheckinPolicy.Receipt receipt = requireReceipt(response, item);
                        store.markSent(item.id, receipt.status);
                        applySettings(context, configuration, receipt, startedMs, finishedMs);
                    } catch (CheckinPolicy.InvalidReceiptException error) {
                        store.markFailed(item.id, "CRM chưa trả biên nhận hợp lệ cho bản ghi này.");
                    }
                } else if (call && CheckinPolicy.shouldRetry(status)) {
                    store.noteRetry(item.id, "Máy chủ báo lỗi " + status + "; sẽ tự thử lại.");
                    callsHeld = true;
                    break;
                } else if (status == 401 || status == 403 || CheckinPolicy.shouldRetry(status)) {
                    // A 401/403 that is not the function's own answer says nothing about this device.
                    store.noteRetry(item.id, "Máy chủ báo lỗi " + status + "; sẽ tự thử lại.");
                    return Outcome.RETRY;
                } else {
                    store.markFailed(item.id, "Máy chủ từ chối (" + status + ").");
                }
            }
        }
    }

    private static CheckinPolicy.Receipt requireReceipt(HttpResult response, QueueStore.Pending item)
            throws CheckinPolicy.InvalidReceiptException {
        if (!response.isJson()) throw new CheckinPolicy.InvalidReceiptException("content type");
        return CheckinPolicy.parseReceipt(response.body, item.id, item.event);
    }

    private static void applySettings(Context context, CheckinSettings configuration, CheckinPolicy.Receipt receipt,
                                      long startedMs, long finishedMs) {
        try {
            if (configuration.applyServerSettings(receipt.settings, startedMs, finishedMs)) {
                SlotScheduler.ensureArmed(context);
            }
        } catch (RuntimeException error) {
            // A settings block we cannot read never undoes a delivered record; the old schedule stays.
            Log.w(TAG, "settings ignored: " + error.getClass().getSimpleName());
        }
    }

    /** The credential is dead: stop all background activity until the person pairs again. */
    private static boolean revoke(Context context, CheckinSettings configuration, String refusedToken) {
        if (!configuration.markRevoked(refusedToken).revoked) return false;
        SlotScheduler.cancel(context);
        SafetyNetWork.cancel(context);
        CallFeature.stop(context);
        return true;
    }

    /**
     * No more captures and no more reading of the call log, but SafetyNetWork keeps asking so a
     * valid receipt can bring them back.
     */
    private static boolean suspend(Context context, CheckinSettings configuration, String refusedToken) {
        if (!configuration.markSuspended(refusedToken).suspended) return false;
        SlotScheduler.cancel(context);
        CallFeature.stop(context);
        return true;
    }

    private static final class HttpsTransport implements Transport {
        @Override public HttpResult post(String endpoint, String token, String id, String payload) throws IOException {
            HttpsURLConnection connection = (HttpsURLConnection) new URL(endpoint).openConnection();
            try {
                connection.setInstanceFollowRedirects(false);
                connection.setConnectTimeout(10_000);
                connection.setReadTimeout(15_000);
                connection.setRequestMethod("POST");
                connection.setDoOutput(true);
                connection.setUseCaches(false);
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                connection.setRequestProperty("Accept", "application/json");
                connection.setRequestProperty("Authorization", "Bearer " + token);
                connection.setRequestProperty("X-Idempotency-Key", id);
                byte[] bytes = payload.getBytes(StandardCharsets.UTF_8);
                connection.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream output = connection.getOutputStream()) {
                    output.write(bytes);
                }
                int status = connection.getResponseCode();
                String contentType = connection.getContentType();
                InputStream body = status >= 200 && status <= 299 ? connection.getInputStream() : connection.getErrorStream();
                return new HttpResult(status, body == null ? "" : readBounded(body), contentType);
            } finally {
                connection.disconnect();
            }
        }

        /** An oversized body comes back empty, which the receipt check then rejects. */
        private static String readBounded(InputStream stream) throws IOException {
            try (InputStream input = stream;
                 ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[1024];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    if (output.size() + count > MAX_RECEIPT_BYTES) return "";
                    output.write(buffer, 0, count);
                }
                return new String(output.toByteArray(), StandardCharsets.UTF_8);
            }
        }
    }
}
