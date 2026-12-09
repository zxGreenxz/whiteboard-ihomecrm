package vn.ihome.cuocgoi;

import android.content.Context;
import android.provider.CallLog;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.ExistingWorkPolicy;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import java.util.concurrent.TimeUnit;

/**
 * Runs when the call log changes, reads the new rows and waits for the next change. Only enqueued
 * while the feature is active; SafetyNetWork catches up on any change it misses.
 */
public final class CallTriggerWork extends Worker {
    private static final String TAG = "CuocGoiTrigger";
    static final String UNIQUE_NAME = "cuocgoi-trigger";
    /** A row is written when a call ends; a few seconds let the log settle before it is read. */
    private static final long SETTLE_SECONDS = 3L;
    private static final long MAX_WAIT_SECONDS = 30L;

    public CallTriggerWork(@NonNull Context context, @NonNull WorkerParameters parameters) {
        super(context, parameters);
    }

    /** From outside the worker: leaves a waiting or running trigger alone. */
    static void ensure(Context context) {
        WorkManager.getInstance(context.getApplicationContext())
                .enqueueUniqueWork(UNIQUE_NAME, ExistingWorkPolicy.KEEP, request());
    }

    static void cancel(Context context) {
        WorkManager.getInstance(context.getApplicationContext()).cancelUniqueWork(UNIQUE_NAME);
    }

    /**
     * From inside the running worker: KEEP would see this very work and do nothing, REPLACE would
     * cancel it, so the next trigger is appended to run once this one has finished.
     */
    static void waitForNextChange(Context context) {
        WorkManager.getInstance(context.getApplicationContext())
                .enqueueUniqueWork(UNIQUE_NAME, ExistingWorkPolicy.APPEND_OR_REPLACE, request());
    }

    private static OneTimeWorkRequest request() {
        Constraints constraints = new Constraints.Builder()
                .addContentUriTrigger(CallLog.Calls.CONTENT_URI, true)
                .setTriggerContentUpdateDelay(SETTLE_SECONDS, TimeUnit.SECONDS)
                .setTriggerContentMaxDelay(MAX_WAIT_SECONDS, TimeUnit.SECONDS)
                .build();
        return new OneTimeWorkRequest.Builder(CallTriggerWork.class).setConstraints(constraints).build();
    }

    /** Always succeeds: a failed link would cancel the trigger that follows it. */
    @NonNull @Override public Result doWork() {
        try {
            // A trigger cancelled while this ran (turned off, phone removed) must not come back.
            CallFeature.onLogChanged(getApplicationContext(), this::isStopped);
        } catch (RuntimeException error) {
            Log.w(TAG, "trigger failed: " + error.getClass().getSimpleName());
        }
        return Result.success();
    }
}
