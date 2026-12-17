package vn.ihome.cuocgoi;

import android.Manifest;
import android.app.AppOpsManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Process;
import android.provider.CallLog;

import java.util.ArrayList;
import java.util.List;

/**
 * The only place that reads the phone's call log. Every read checks the permission first and treats
 * a refusal by the provider as "cannot read now"; it never asks for the permission itself.
 */
final class CallLogReader {
    /** Fixed column order, read by index. No name or contact column is ever asked for. */
    private static final String[] COLUMNS = {CallLog.Calls._ID, CallLog.Calls.NUMBER,
            CallLog.Calls.NUMBER_PRESENTATION, CallLog.Calls.TYPE, CallLog.Calls.DATE, CallLog.Calls.DURATION};

    private CallLogReader() {}

    static final class Row {
        final long id;
        final String number;
        final int presentation;
        final int type;
        final long dateMs;
        final long durationSec;

        Row(long id, String number, int presentation, int type, long dateMs, long durationSec) {
            this.id = id;
            this.number = number;
            this.presentation = presentation;
            this.type = type;
            this.dateMs = dateMs;
            this.durationSec = durationSec;
        }
    }

    /**
     * The permission and its app-op: with the op set to ignore, Android answers every query with an
     * empty log while the permission still shows as granted. That is no permission, not a cleared log.
     */
    static boolean granted(Context context) {
        if (context.checkSelfPermission(Manifest.permission.READ_CALL_LOG) != PackageManager.PERMISSION_GRANTED) {
            return false;
        }
        AppOpsManager ops = context.getSystemService(AppOpsManager.class);
        String op = AppOpsManager.permissionToOp(Manifest.permission.READ_CALL_LOG);
        if (ops == null || op == null) return true;
        int mode = Build.VERSION.SDK_INT >= 29
                ? ops.unsafeCheckOpNoThrow(op, Process.myUid(), context.getPackageName())
                : ops.checkOpNoThrow(op, Process.myUid(), context.getPackageName());
        return mode != AppOpsManager.MODE_IGNORED && mode != AppOpsManager.MODE_ERRORED;
    }

    /**
     * The highest _ID in the log, 0 when the provider shows no row (an empty log, or one hidden by
     * the phone), or null when the log cannot be read.
     */
    static Long newestId(Context context) {
        if (!granted(context)) return null;
        Uri uri = CallLog.Calls.CONTENT_URI.buildUpon()
                .appendQueryParameter(CallLog.Calls.LIMIT_PARAM_KEY, "1").build();
        try (Cursor cursor = context.getContentResolver().query(uri, new String[]{CallLog.Calls._ID},
                null, null, CallLog.Calls._ID + " DESC")) {
            if (cursor == null) return null;
            return cursor.moveToFirst() ? cursor.getLong(0) : 0L;
        } catch (SecurityException revokedMeanwhile) {
            return null;
        }
    }

    /**
     * Rows above {@code afterId}, oldest first, at most {@code limit}; null when the log cannot be
     * read. Rows are taken in _ID order, not DATE: a row is written when the call ends, DATE is its
     * start. DATE only bounds what may be sent (CallPolicy.beforeMark).
     */
    static List<Row> after(Context context, long afterId, int limit) {
        if (!granted(context)) return null;
        Uri uri = CallLog.Calls.CONTENT_URI.buildUpon()
                .appendQueryParameter(CallLog.Calls.LIMIT_PARAM_KEY, Integer.toString(limit)).build();
        List<Row> rows = new ArrayList<>();
        try (Cursor cursor = context.getContentResolver().query(uri, COLUMNS, CallLog.Calls._ID + " > ?",
                new String[]{Long.toString(afterId)}, CallLog.Calls._ID + " ASC")) {
            if (cursor == null) return null;
            while (cursor.moveToNext() && rows.size() < limit) {
                rows.add(new Row(cursor.getLong(0), cursor.isNull(1) ? null : cursor.getString(1),
                        cursor.isNull(2) ? -1 : cursor.getInt(2), cursor.getInt(3), cursor.getLong(4),
                        cursor.getLong(5)));
            }
            return rows;
        } catch (SecurityException revokedMeanwhile) {
            return null;
        }
    }
}
