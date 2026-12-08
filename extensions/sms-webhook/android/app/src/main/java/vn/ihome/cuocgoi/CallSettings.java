package vn.ihome.cuocgoi;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONException;
import org.json.JSONObject;

import vn.ihome.diemdanh.SecureStorage;

/**
 * Encrypted state of the call log, kept apart from the check-in state: whether the person turned it
 * on, the last row of the log already handled, and which pairing that mark belongs to.
 */
final class CallSettings {
    private static final Object LOCK = new Object();
    private static final String PREFERENCES = "cuocgoi_private";
    private static final String ENTRY = "state";
    private static final String PURPOSE = "cuocgoi.state.v1";

    private final SharedPreferences preferences;

    CallSettings(Context context) {
        preferences = context.getApplicationContext().getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
    }

    static final class State {
        /** The person turned the call log on on this phone. */
        final boolean optIn;
        /** The highest _ID of the log already handled; rows above it are new. */
        final long lastId;
        /**
         * The pairing the mark was taken for, or empty when the feature was not active at the last
         * look. Anything else than the current pairing means the next active look takes a new mark.
         */
        final String markedFor;

        State(JSONObject json) {
            optIn = json.optBoolean("optIn", false);
            lastId = json.optLong("lastId", 0L);
            markedFor = json.optString("markedFor", "");
        }
    }

    private interface Change {
        void apply(JSONObject json) throws JSONException;
    }

    /** Only reads: a phone that never opened the call screen has nothing written. */
    State load() {
        synchronized (LOCK) {
            try {
                return new State(readLocked());
            } catch (Exception error) {
                throw new IllegalStateException("Không đọc được cài đặt nhật ký cuộc gọi.", error);
            }
        }
    }

    /** Either way the next active look takes a new mark, so turning it on never reads earlier calls. */
    State setOptIn(boolean optIn) {
        return change(json -> {
            json.put("optIn", optIn);
            json.put("markedFor", "");
        });
    }

    /** From here on only rows above {@code markId} are sent. */
    State mark(String pairing, long markId) {
        return change(json -> {
            json.put("markedFor", pairing);
            json.put("lastId", markId);
        });
    }

    State advance(long lastId) {
        return change(json -> json.put("lastId", lastId));
    }

    /** Inactive: whatever happens to the log until the next active look is never read. */
    State unmark() {
        return change(json -> json.put("markedFor", ""));
    }

    void clearForTest() {
        synchronized (LOCK) {
            preferences.edit().clear().commit();
        }
    }

    private State change(Change change) {
        synchronized (LOCK) {
            try {
                JSONObject json = readLocked();
                change.apply(json);
                String encrypted = SecureStorage.encrypt(json.toString(), PURPOSE);
                if (!preferences.edit().putString(ENTRY, encrypted).commit()) {
                    throw new IllegalStateException("Không ghi được cài đặt.");
                }
                return new State(json);
            } catch (Exception error) {
                throw new IllegalStateException("Không ghi được cài đặt nhật ký cuộc gọi.", error);
            }
        }
    }

    private JSONObject readLocked() throws Exception {
        String encrypted = preferences.getString(ENTRY, null);
        return encrypted == null ? new JSONObject() : new JSONObject(SecureStorage.decrypt(encrypted, PURPOSE));
    }
}
