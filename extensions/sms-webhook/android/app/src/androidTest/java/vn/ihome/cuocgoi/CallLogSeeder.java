package vn.ihome.cuocgoi;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Binder;
import android.os.Process;
import android.provider.CallLog;

/**
 * Exists only in the test APK and runs in its own process, which holds WRITE_CALL_LOG once the test
 * grants it. The app under test never gets that permission; it only asks this provider to add or
 * remove the synthetic rows of CuocGoiDeviceTest when the shell user cannot.
 */
public final class CallLogSeeder extends ContentProvider {
    @Override public boolean onCreate() {
        return true;
    }

    @Override public Uri insert(Uri uri, ContentValues values) {
        requireThisBuild();
        return getContext().getContentResolver().insert(CallLog.Calls.CONTENT_URI, values);
    }

    @Override public int delete(Uri uri, String selection, String[] selectionArgs) {
        requireThisBuild();
        return getContext().getContentResolver().delete(CallLog.Calls.CONTENT_URI, selection, selectionArgs);
    }

    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        throw new UnsupportedOperationException("Only adds and removes test rows.");
    }

    @Override public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("Only adds and removes test rows.");
    }

    @Override public String getType(Uri uri) {
        return null;
    }

    /** Only the app built and signed together with this test APK may use it. */
    private void requireThisBuild() {
        if (getContext().getPackageManager().checkSignatures(Binder.getCallingUid(), Process.myUid())
                != PackageManager.SIGNATURE_MATCH) {
            throw new SecurityException("Only this test build may change the call log.");
        }
    }
}
