package com.teacherapp.muallimi;

import android.accounts.Account;
import android.app.PendingIntent;
import android.content.Context;

import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.Scope;
import com.google.android.gms.tasks.Tasks;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.TimeUnit;

/** Google Drive REST calls (plain HTTPS) + silent token acquisition. Shared by the plugin and the background worker. */
final class DriveClient {
    static final String FILE_NAME = "muallimi-backup.json";
    static final String DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
    private static final String DRIVE = "https://www.googleapis.com/drive/v3";
    private static final String UPLOAD = "https://www.googleapis.com/upload/drive/v3";
    static final String USERINFO = "https://www.googleapis.com/oauth2/v3/userinfo";

    static class DriveException extends Exception {
        final int code;
        DriveException(int code, String msg) { super(msg); this.code = code; }
    }

    /** Thrown when Google needs the user to (re)grant access - cannot be resolved from the background. */
    static class NeedsConsentException extends Exception {
        final PendingIntent intent;
        NeedsConsentException(PendingIntent i) { super("NEEDS_CONSENT"); intent = i; }
    }

    static final String MEET_SCOPE = "https://www.googleapis.com/auth/meetings.space.created";
    private static final String MEET = "https://meet.googleapis.com/v2/spaces";

    static List<Scope> scopes(boolean withMeet) {
        if (withMeet) return Arrays.asList(new Scope("openid"), new Scope("email"), new Scope("profile"), new Scope(DRIVE_FILE_SCOPE), new Scope(MEET_SCOPE));
        return Arrays.asList(new Scope("openid"), new Scope("email"), new Scope("profile"), new Scope(DRIVE_FILE_SCOPE));
    }

    static AuthorizationRequest request(String email, boolean withMeet) {
        AuthorizationRequest.Builder b = AuthorizationRequest.builder().setRequestedScopes(scopes(withMeet));
        if (email != null && !email.isEmpty()) b.setAccount(new Account(email, "com.google"));
        return b.build();
    }

    /** Blocking. Must NOT be called on the main thread. */
    static String silentToken(Context ctx, String email) throws Exception {
        AuthorizationResult r = Tasks.await(Identity.getAuthorizationClient(ctx).authorize(request(email, false)), 30, TimeUnit.SECONDS);
        if (r.hasResolution()) throw new NeedsConsentException(r.getPendingIntent());
        return r.getAccessToken();
    }

    static String http(String method, String url, String token, String contentType, byte[] body) throws IOException, DriveException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(20000);
        c.setReadTimeout(60000);
        boolean patch = "PATCH".equals(method); // HttpURLConnection has no PATCH; Google honours the override header
        c.setRequestMethod(patch ? "POST" : method);
        if (patch) c.setRequestProperty("X-HTTP-Method-Override", "PATCH");
        c.setRequestProperty("Authorization", "Bearer " + token);
        if (body != null) {
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", contentType);
            try (OutputStream o = c.getOutputStream()) { o.write(body); }
        }
        int code = c.getResponseCode();
        InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
        String text = in == null ? "" : readAll(in);
        c.disconnect();
        if (code >= 400) {
            String msg = text.length() > 150 ? text.substring(0, 150) : text;
            try { msg = new JSONObject(text).getJSONObject("error").getString("message"); } catch (Exception ignore) { }
            throw new DriveException(code, "Google: " + msg);
        }
        return text;
    }

    private static String readAll(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        in.close();
        return out.toString("UTF-8");
    }

    /** Returns {id, modifiedTime} of the newest backup file, or null. */
    static JSONObject find(String token) throws IOException, DriveException {
        String q = URLEncoder.encode("name='" + FILE_NAME + "' and trashed=false", "UTF-8");
        String url = DRIVE + "/files?q=" + q + "&fields=" + URLEncoder.encode("files(id,modifiedTime)", "UTF-8")
                + "&orderBy=" + URLEncoder.encode("modifiedTime desc", "UTF-8") + "&pageSize=1&spaces=drive";
        try {
            JSONArray files = new JSONObject(http("GET", url, token, null, null)).getJSONArray("files");
            return files.length() > 0 ? files.getJSONObject(0) : null;
        } catch (org.json.JSONException e) { throw new IOException(e); }
    }

    static void upload(String token, String json) throws IOException, DriveException {
        try {
            JSONObject f = find(token);
            String id;
            if (f == null) {
                JSONObject meta = new JSONObject().put("name", FILE_NAME).put("mimeType", "application/json");
                id = new JSONObject(http("POST", DRIVE + "/files", token, "application/json", meta.toString().getBytes("UTF-8"))).getString("id");
            } else id = f.getString("id");
            http("PATCH", UPLOAD + "/files/" + id + "?uploadType=media", token, "application/json", json.getBytes("UTF-8"));
        } catch (org.json.JSONException e) { throw new IOException(e); }
    }

    /** Creates a new Google Meet space that anyone with the link can join; returns its meetingUri. */
    static String createMeet(String token) throws IOException, DriveException {
        try {
            String res;
            try {
                res = http("POST", MEET, token, "application/json", "{\"config\":{\"accessType\":\"OPEN\"}}".getBytes("UTF-8"));
            } catch (DriveException e) {
                if (e.code != 400) throw e; // accessType not allowed for this account: fall back to the default settings
                res = http("POST", MEET, token, "application/json", "{}".getBytes("UTF-8"));
            }
            return new JSONObject(res).getString("meetingUri");
        } catch (org.json.JSONException e) { throw new IOException(e); }
    }

    /** Returns file text, or null when no backup exists. */
    static String download(String token) throws IOException, DriveException {
        try {
            JSONObject f = find(token);
            if (f == null) return null;
            return http("GET", DRIVE + "/files/" + f.getString("id") + "?alt=media", token, null, null);
        } catch (org.json.JSONException e) { throw new IOException(e); }
    }
}
