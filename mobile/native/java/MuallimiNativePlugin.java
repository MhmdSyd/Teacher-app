package com.teacherapp.muallimi;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.IntentSender;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;

/**
 * JS name: MuallimiNative.
 * Google sign-in + Drive backup without any server: uses the on-device Google Authorization API, so no
 * client secret and no public URL are needed (only the Android OAuth client: package name + signing SHA-1).
 */
@CapacitorPlugin(name = "MuallimiNative")
public class MuallimiNativePlugin extends Plugin {
    static final int REQ_AUTH = 7411;
    private static MuallimiNativePlugin instance;
    private TokenCb pending;

    private interface TokenCb {
        void ok(AuthorizationResult r);
        void err(String code, String msg);
    }

    private interface Work {
        void run(String token) throws Exception;
    }

    @Override
    public void load() { instance = this; }

    /** Called from MainActivity.onActivityResult. */
    static void handleResult(int resultCode, Intent data) {
        if (instance != null) instance.onAuthResult(resultCode, data);
    }

    private void onAuthResult(int resultCode, Intent data) {
        TokenCb cb = pending;
        pending = null;
        if (cb == null) return;
        if (resultCode != Activity.RESULT_OK) { cb.err("CANCELLED", "تم إلغاء تسجيل الدخول"); return; }
        try {
            cb.ok(Identity.getAuthorizationClient(getActivity()).getAuthorizationResultFromIntent(data));
        } catch (Exception e) {
            cb.err("ERROR", String.valueOf(e.getMessage()));
        }
    }

    private void authorize(String email, boolean interactive, boolean withMeet, TokenCb cb) {
        Activity act = getActivity();
        Identity.getAuthorizationClient(act).authorize(DriveClient.request(email, withMeet))
                .addOnSuccessListener(r -> {
                    if (!r.hasResolution()) { cb.ok(r); return; }
                    if (!interactive) { cb.err("NEEDS_CONSENT", "يلزم تجديد تصريح Google"); return; }
                    pending = cb;
                    try {
                        act.startIntentSenderForResult(r.getPendingIntent().getIntentSender(), REQ_AUTH, null, 0, 0, 0);
                    } catch (IntentSender.SendIntentException e) {
                        pending = null;
                        cb.err("ERROR", String.valueOf(e.getMessage()));
                    }
                })
                .addOnFailureListener(e -> cb.err("ERROR", String.valueOf(e.getMessage())));
    }

    /** Gets a token (silently, or with the consent screen when interactive) then runs [work] on a background thread. */
    private void withToken(PluginCall call, Work work) { withToken(call, false, work); }

    private void withToken(PluginCall call, boolean withMeet, Work work) {
        String email = call.getString("email", "");
        boolean interactive = Boolean.TRUE.equals(call.getBoolean("interactive", false));
        authorize(email, interactive, withMeet, new TokenCb() {
            @Override public void ok(AuthorizationResult r) {
                new Thread(() -> {
                    try { work.run(r.getAccessToken()); }
                    catch (DriveClient.DriveException e) { call.reject(e.getMessage(), "DRIVE"); }
                    catch (Exception e) { call.reject(e.getMessage() == null ? "تعذر الاتصال بـ Google Drive" : e.getMessage(), "ERROR"); }
                }).start();
            }
            @Override public void err(String code, String msg) { call.reject(msg, code); }
        });
    }

    @PluginMethod
    public void googleSignIn(PluginCall call) {
        authorize("", true, false, new TokenCb() {
            @Override public void ok(AuthorizationResult r) {
                new Thread(() -> {
                    try {
                        JSONObject u = new JSONObject(DriveClient.http("GET", DriveClient.USERINFO, r.getAccessToken(), null, null));
                        JSObject o = new JSObject();
                        o.put("sub", u.getString("sub"));
                        o.put("email", u.optString("email", ""));
                        o.put("name", u.optString("name", ""));
                        o.put("driveOk", r.getGrantedScopes().contains(DriveClient.DRIVE_FILE_SCOPE));
                        call.resolve(o);
                    } catch (Exception e) {
                        call.reject(e.getMessage() == null ? "تعذر تسجيل الدخول" : e.getMessage(), "ERROR");
                    }
                }).start();
            }
            @Override public void err(String code, String msg) { call.reject(msg, code); }
        });
    }

    @PluginMethod
    public void driveFind(PluginCall call) {
        withToken(call, token -> {
            JSONObject f = DriveClient.find(token);
            JSObject o = new JSObject();
            o.put("exists", f != null);
            o.put("modified", f == null ? "" : f.optString("modifiedTime", ""));
            call.resolve(o);
        });
    }

    @PluginMethod
    public void driveUpload(PluginCall call) {
        String json = call.getString("json");
        if (json == null) { call.reject("no data", "ERROR"); return; }
        withToken(call, token -> {
            DriveClient.upload(token, json);
            call.resolve();
        });
    }

    @PluginMethod
    public void driveDownload(PluginCall call) {
        withToken(call, token -> {
            String text = DriveClient.download(token);
            JSObject o = new JSObject();
            o.put("text", text == null ? "" : text);
            call.resolve(o);
        });
    }

    @PluginMethod
    public void meetCreate(PluginCall call) {
        withToken(call, true, token -> {
            JSObject o = new JSObject();
            o.put("url", DriveClient.createMeet(token));
            call.resolve(o);
        });
    }

    /** Latest ENCRYPTED data snapshot, written by the app after each change; the nightly worker uploads it. Empty = delete it. */
    @PluginMethod
    public void saveSnapshot(PluginCall call) {
        String json = call.getString("json");
        if (json == null) { call.reject("no data", "ERROR"); return; }
        if (json.isEmpty()) {
            new File(getContext().getFilesDir(), BackupWorker.SNAPSHOT).delete();
            call.resolve();
            return;
        }
        try {
            File tmp = new File(getContext().getFilesDir(), BackupWorker.SNAPSHOT + ".tmp");
            try (FileOutputStream o = new FileOutputStream(tmp)) { o.write(json.getBytes("UTF-8")); }
            if (!tmp.renameTo(new File(getContext().getFilesDir(), BackupWorker.SNAPSHOT))) throw new Exception("rename failed");
            call.resolve();
        } catch (Exception e) { call.reject(String.valueOf(e.getMessage()), "ERROR"); }
    }

    @PluginMethod
    public void setAutoBackup(PluginCall call) {
        Context c = getContext();
        boolean on = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        SharedPreferences.Editor e = c.getSharedPreferences(BackupWorker.PREFS, Context.MODE_PRIVATE).edit();
        e.putBoolean("auto", on).putString("email", call.getString("email", ""));
        if (!on) e.remove("error");
        e.apply();
        if (on) BackupWorker.schedule(c, call.getInt("hour", 2)); else BackupWorker.cancel(c);
        call.resolve();
    }

    @PluginMethod
    public void getAutoStatus(PluginCall call) {
        SharedPreferences p = getContext().getSharedPreferences(BackupWorker.PREFS, Context.MODE_PRIVATE);
        JSObject o = new JSObject();
        o.put("last", p.getString("last", ""));
        o.put("error", p.getString("error", ""));
        call.resolve(o);
    }

    /** items: [{key, start (ms), lead (minutes), who}] - replaces every scheduled meeting reminder (see MeetingReminders). */
    @PluginMethod
    public void setMeetingReminders(PluginCall call) {
        try {
            JSArray items = call.getArray("items");
            MeetingReminders.schedule(getContext(), items == null ? new JSArray() : items);
            call.resolve();
        } catch (Exception e) { call.reject(String.valueOf(e.getMessage()), "ERROR"); }
    }

    /** exact = the app may set exact alarms (needed for "Now – الآن" to arrive on the minute on Android 12+). */
    @PluginMethod
    public void reminderStatus(PluginCall call) {
        JSObject o = new JSObject();
        o.put("exact", MeetingReminders.canExact(getContext()));
        call.resolve(o);
    }

    @PluginMethod
    public void openExactAlarmSettings(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                Intent i = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:" + getContext().getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
            }
            call.resolve();
        } catch (Exception e) { call.reject(String.valueOf(e.getMessage()), "ERROR"); }
    }

    @PluginMethod
    public void openUrl(PluginCall call) {
        String url = call.getString("url");
        if (url == null) { call.reject("no url", "ERROR"); return; }
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception e) { call.reject(String.valueOf(e.getMessage()), "ERROR"); }
    }
}
