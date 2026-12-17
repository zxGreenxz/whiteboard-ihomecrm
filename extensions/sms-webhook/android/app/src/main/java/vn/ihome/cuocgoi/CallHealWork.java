package vn.ihome.cuocgoi;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.work.ExistingWorkPolicy;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

/**
 * The call log's share of the repair after a reboot or an app update: it reads the log and the
 * encrypted state, so it runs as a job instead of on the main thread of the boot receiver.
 */
public final class CallHealWork extends Worker {
    static final String UNIQUE_NAME = "cuocgoi-heal";

    public CallHealWork(@NonNull Context context, @NonNull WorkerParameters parameters) {
        super(context, parameters);
    }

    /** One repair waiting is enough; a second request while it waits changes nothing. */
    public static void schedule(Context context) {
        WorkManager.getInstance(context.getApplicationContext()).enqueueUniqueWork(UNIQUE_NAME,
                ExistingWorkPolicy.KEEP, new OneTimeWorkRequest.Builder(CallHealWork.class).build());
    }

    @NonNull @Override public Result doWork() {
        // Never throws; whatever it misses, the safety net and the next app start catch up on.
        CallFeature.heal(getApplicationContext());
        return Result.success();
    }
}
