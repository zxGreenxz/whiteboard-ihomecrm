package vn.ihome.cuocgoi;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import vn.ihome.diemdanh.CheckinPolicy;
import vn.ihome.diemdanh.CheckinSettings;
import vn.ihome.diemdanh.DeliveryWork;
import vn.ihome.diemdanh.QueueStore;
import vn.ihome.diemdanh.Ui;

/**
 * Says plainly what is sent, lets the person turn it on (asking Android for the call log only then)
 * and off, and counts what was sent. Never shows a phone number.
 */
public final class MainActivity extends Activity {
    static final String DISCLOSURE = "App gửi số điện thoại, giờ gọi, gọi đến / gọi đi / nhỡ / từ chối và thời lượng "
            + "của mọi cuộc gọi qua SIM trên máy này, tính từ lúc bật. Không ghi âm, không gửi tên danh bạ, không đọc "
            + "các cuộc gọi trước lúc bật. Chủ công ty xem được danh sách này.";
    private static final int REQUEST_CALL_LOG = 301;
    private static final long REFRESH_MS = 8_000L;
    private static final String UI_PREFERENCES = "cuocgoi_ui";
    /** Android refused for good: it will not show the dialog again. */
    private static final String PREF_BLOCKED = "blocked";
    /** The person refused once on this phone, so a later refusal without explanation is final. */
    private static final String PREF_REFUSED = "refused";
    /** Whether Android offered an explanation just before the last request. */
    private static final String PREF_EXPLAINED = "explained";

    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Runnable refresh = new Runnable() {
        @Override public void run() {
            load();
            ui.postDelayed(this, REFRESH_MS);
        }
    };

    private LinearLayout statsCard, failedCard;
    private TextView headline, subline, blockedText, sentLine, lastLine, failedText;
    private Button enableButton, settingsButton, checkinButton, disableButton;

    private static final class Snapshot {
        CallPolicy.Status status;
        boolean optIn;
        QueueStore.Stats stats;
        long lastSentMs;
        long nowMs;
    }

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        buildScreen();
    }

    @Override protected void onResume() {
        super.onResume();
        // The same catch-up as the home screen; it runs before the first read below.
        io.execute(() -> CallFeature.heal(this));
        ui.post(refresh);
    }

    @Override protected void onPause() {
        ui.removeCallbacks(refresh);
        super.onPause();
    }

    @Override protected void onDestroy() {
        ui.removeCallbacksAndMessages(null);
        io.shutdown();
        super.onDestroy();
    }

    private void buildScreen() {
        LinearLayout root = Ui.screen(this);
        Ui.text(root, "iHOME · CUỘC GỌI", 12, Ui.GREEN, true);
        Ui.text(root, "Nhật ký cuộc gọi", 28, Ui.INK, true);

        LinearLayout aboutCard = Ui.card(root);
        Ui.text(aboutCard, "Khi bật, app gửi gì", 19, Ui.INK, true);
        Ui.text(aboutCard, DISCLOSURE, 15, Ui.MUTED, false);

        LinearLayout statusCard = Ui.card(root);
        headline = Ui.text(statusCard, "Đang đọc trạng thái…", 20, Ui.INK, true);
        subline = Ui.text(statusCard, "", 15, Ui.MUTED, false);
        blockedText = Ui.text(statusCard, "Android không hỏi quyền nữa vì trước đó bạn đã từ chối. Mở cài đặt "
                + "ứng dụng, vào Quyền → Nhật ký cuộc gọi → Cho phép, rồi quay lại app.", 15, Ui.WARN, false);
        enableButton = Ui.button(statusCard, "Bật gửi nhật ký cuộc gọi", true, this::requestEnable);
        settingsButton = Ui.button(statusCard, "Mở cài đặt ứng dụng", false, this::openAppSettings);
        checkinButton = Ui.button(statusCard, "Mở phần Điểm danh", true, this::openCheckin);
        for (View view : new View[]{blockedText, enableButton, settingsButton, checkinButton}) view.setVisibility(View.GONE);

        statsCard = Ui.card(root);
        Ui.text(statsCard, "Đã gửi về CRM", 19, Ui.INK, true);
        sentLine = Ui.text(statsCard, "", 16, Ui.INK, false);
        lastLine = Ui.text(statsCard, "", 16, Ui.INK, false);
        statsCard.setVisibility(View.GONE);

        failedCard = Ui.card(root);
        failedText = Ui.text(failedCard, "", 15, Ui.WARN, false);
        Ui.button(failedCard, "Gửi lại", false, this::retryFailed);
        failedCard.setVisibility(View.GONE);

        disableButton = Ui.button(root, "Tắt gửi nhật ký cuộc gọi", false, this::disable);
        disableButton.setVisibility(View.GONE);
        String version = installedVersion();
        if (version != null) Ui.text(root, "Phiên bản " + version, 12, Ui.MUTED, false);
    }

    private String installedVersion() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException | RuntimeException error) {
            return null;
        }
    }

    private void load() {
        if (io.isShutdown()) return;
        io.execute(() -> {
            try {
                Snapshot snapshot = new Snapshot();
                snapshot.status = CallFeature.status(this);
                snapshot.optIn = CallFeature.optedIn(this);
                QueueStore queue = new QueueStore(this);
                snapshot.stats = queue.callStats();
                snapshot.lastSentMs = queue.lastSentCallMs();
                snapshot.nowMs = new CheckinSettings(this).load().correctedNow();
                runOnUiThread(() -> render(snapshot));
            } catch (RuntimeException error) {
                runOnUiThread(() -> {
                    headline.setText("Không đọc được cài đặt của app");
                    subline.setText("Hãy mở lại app. Cuộc gọi chưa gửi vẫn được giữ.");
                });
            }
        });
    }

    private void render(Snapshot snapshot) {
        if (isFinishing() || isDestroyed()) return;
        boolean blocked = getSharedPreferences(UI_PREFERENCES, MODE_PRIVATE).getBoolean(PREF_BLOCKED, false);
        boolean offerEnable = false;
        boolean offerSettings = false;
        boolean offerCheckin = false;
        switch (snapshot.status) {
            case NOT_PAIRED:
                show("Máy chưa ghép với tài khoản CRM", "Ghép máy ở phần Điểm danh trước, rồi quay lại đây.");
                offerCheckin = true;
                break;
            case REVOKED:
                show("Máy này đã bị gỡ khỏi CRM", "App đã ngừng đọc nhật ký cuộc gọi. Ghép máy lại ở phần Điểm danh.");
                offerCheckin = true;
                break;
            case SUSPENDED:
                show("Tài khoản chưa được phép", "App đã ngừng đọc nhật ký cuộc gọi và sẽ tự chạy lại khi máy chủ "
                        + "cho phép. Cuộc gọi trong thời gian này không được gửi.");
                break;
            case COMPANY_OFF:
                show("Công ty chưa bật nhật ký cuộc gọi", snapshot.optIn
                        ? "Bạn đã bật trên máy này. App gửi tiếp khi chủ công ty bật lại trên CRM; cuộc gọi trong lúc "
                                + "công ty tắt không được gửi."
                        : "Khi chủ công ty bật trên CRM, bạn mới bật được ở đây.");
                break;
            case OFF:
                show("Chưa bật trên máy này", "Bấm nút dưới rồi chọn Cho phép khi Android hỏi quyền đọc nhật ký cuộc gọi.");
                enableButton.setText("Bật gửi nhật ký cuộc gọi");
                offerEnable = true;
                offerSettings = blocked;
                break;
            case NO_PERMISSION:
                show("Thiếu quyền đọc nhật ký cuộc gọi", "Bạn đã bật nhưng quyền đã bị tắt nên app ngừng gửi. Cấp lại "
                        + "quyền để gửi tiếp; cuộc gọi trong lúc thiếu quyền không được gửi.");
                enableButton.setText("Cấp lại quyền");
                offerEnable = true;
                offerSettings = true;
                break;
            default:
                show("Đang gửi nhật ký cuộc gọi", "Bạn không phải bấm gì. Mỗi cuộc gọi được gửi về CRM sau khi kết thúc.");
                break;
        }
        enableButton.setVisibility(offerEnable ? View.VISIBLE : View.GONE);
        settingsButton.setVisibility(offerSettings ? View.VISIBLE : View.GONE);
        blockedText.setVisibility(offerEnable && blocked ? View.VISIBLE : View.GONE);
        checkinButton.setVisibility(offerCheckin ? View.VISIBLE : View.GONE);
        disableButton.setVisibility(snapshot.optIn ? View.VISIBLE : View.GONE);

        QueueStore.Stats stats = snapshot.stats;
        statsCard.setVisibility(snapshot.optIn || stats.sent + stats.pending + stats.failed + stats.ignored > 0
                ? View.VISIBLE : View.GONE);
        // Counts only what the CRM kept; a call it answered but did not keep is named apart.
        sentLine.setText("Đã gửi " + stats.sent + " cuộc · đang chờ " + stats.pending + " · lỗi " + stats.failed
                + (stats.ignored > 0 ? " · CRM bỏ qua " + stats.ignored : ""));
        lastLine.setText("Cuộc gọi gần nhất đã gửi: " + (snapshot.lastSentMs > 0L
                ? CheckinPolicy.slotLabel(snapshot.lastSentMs, snapshot.nowMs, CheckinPolicy.VIETNAM) : "chưa có"));
        failedCard.setVisibility(stats.failed > 0 ? View.VISIBLE : View.GONE);
        failedText.setText(stats.failed + " cuộc gọi gửi lỗi. Máy chủ từ chối hoặc chưa xác nhận các bản ghi này.");
    }

    private void show(String title, String detail) {
        headline.setText(title);
        subline.setText(detail);
    }

    private void requestEnable() {
        if (CallLogReader.granted(this)) {
            enable();
            return;
        }
        // Kept in preferences: the screen may be recreated while Android's dialog is shown.
        getSharedPreferences(UI_PREFERENCES, MODE_PRIVATE).edit().putBoolean(PREF_EXPLAINED,
                shouldShowRequestPermissionRationale(Manifest.permission.READ_CALL_LOG)).apply();
        requestPermissions(new String[]{Manifest.permission.READ_CALL_LOG}, REQUEST_CALL_LOG);
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQUEST_CALL_LOG) return;
        boolean answered = grantResults.length > 0;
        boolean granted = answered && grantResults[0] == PackageManager.PERMISSION_GRANTED;
        if (granted) {
            enable();
            return;
        }
        // A refusal for good cannot be undone from here; only then does the screen point to the settings.
        SharedPreferences preferences = getSharedPreferences(UI_PREFERENCES, MODE_PRIVATE);
        boolean explainedAfter = shouldShowRequestPermissionRationale(Manifest.permission.READ_CALL_LOG);
        boolean refusedEarlier = preferences.getBoolean(PREF_REFUSED, false);
        boolean blocked = CallPolicy.refusedForGood(answered, false, preferences.getBoolean(PREF_EXPLAINED, false),
                explainedAfter, refusedEarlier);
        preferences.edit()
                .putBoolean(PREF_REFUSED, refusedEarlier || (answered && explainedAfter))
                .putBoolean(PREF_BLOCKED, blocked)
                .apply();
        load();
    }

    private void enable() {
        getSharedPreferences(UI_PREFERENCES, MODE_PRIVATE).edit().putBoolean(PREF_BLOCKED, false).apply();
        io.execute(() -> {
            try {
                CallPolicy.Status status = CallFeature.enable(this);
                if (status == CallPolicy.Status.SENDING) {
                    runOnUiThread(() -> toast("Đã bật. Chỉ các cuộc gọi từ bây giờ được gửi."));
                }
            } catch (RuntimeException error) {
                runOnUiThread(() -> toast("Chưa bật được. Hãy thử lại."));
            }
            runOnUiThread(this::load);
        });
    }

    private void disable() {
        io.execute(() -> {
            try {
                CallFeature.disable(this);
                runOnUiThread(() -> toast("Đã tắt. Cuộc gọi chưa gửi đã được xoá khỏi máy."));
            } catch (RuntimeException error) {
                runOnUiThread(() -> toast("Chưa tắt được. Hãy thử lại."));
            }
            runOnUiThread(this::load);
        });
    }

    private void retryFailed() {
        io.execute(() -> {
            try {
                new QueueStore(this).retryFailedCalls();
                DeliveryWork.schedule(this);
            } catch (RuntimeException error) {
                runOnUiThread(() -> toast("Chưa gửi lại được. Hãy thử lại."));
            }
            runOnUiThread(this::load);
        });
    }

    /** The check-in screen forwards an unpaired phone to pairing by itself. */
    private void openCheckin() {
        startActivity(new Intent(this, vn.ihome.diemdanh.MainActivity.class));
    }

    private void openAppSettings() {
        try {
            startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
        } catch (ActivityNotFoundException error) {
            toast("Không mở được cài đặt. Hãy mở Cài đặt → Ứng dụng → iHome Gateway.");
        }
    }

    private void toast(String message) {
        if (!isFinishing()) Toast.makeText(this, message, Toast.LENGTH_LONG).show();
    }
}
