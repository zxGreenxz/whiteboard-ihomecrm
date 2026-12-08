package vn.ihome.diemdanh;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

import vn.ihome.cuocgoi.CallHealWork;

/** Alarms do not survive a reboot or app update, so the schedule is rebuilt here. */
public final class BootReceiver extends BroadcastReceiver {
    private static final String TAG = "DiemDanhBoot";

    @Override public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) return;
        Context app = context.getApplicationContext();
        CheckinSettings.State state;
        try {
            state = new CheckinSettings(app).load();
            if (state.isActive()) {
                SlotScheduler.ensureArmed(app);
                SafetyNetWork.schedule(app);
                DeliveryWork.schedule(app);
            }
        } catch (RuntimeException error) {
            Log.w(TAG, "re-arm failed: " + error.getClass().getSimpleName());
            return;
        }
        // A restart is not a new start of the call log: calls made while the phone was off are
        // still sent, and the trigger on the log is set again, by a job off this main thread. It
        // comes after check-in and on its own, so nothing it throws can leave the alarm unset.
        try {
            if (state.paired) CallHealWork.schedule(app);
        } catch (RuntimeException error) {
            Log.w(TAG, "call log repair not scheduled: " + error.getClass().getSimpleName());
        }
    }
}
