package com.teacherapp.muallimi;

import android.content.Context;
import android.content.SharedPreferences;

import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.TimeUnit;

/** Nightly automatic backup: uploads the latest snapshot written by the app to the teacher's own Google Drive. */
public class BackupWorker extends Worker {
    static final String PREFS = "muallimi";
    static final String SNAPSHOT = "backup-snapshot.json";
    private static final String UNIQUE = "muallimi-auto-backup";

    public BackupWorker(@NonNull Context ctx, @NonNull WorkerParameters p) { super(ctx, p); }

    static void schedule(Context c, int hour) {
        Calendar cal = Calendar.getInstance();
        cal.set(Calendar.HOUR_OF_DAY, hour);
        cal.set(Calendar.MINUTE, 10);
        cal.set(Calendar.SECOND, 0);
        if (cal.getTimeInMillis() <= System.currentTimeMillis()) cal.add(Calendar.DAY_OF_YEAR, 1);
        long delay = cal.getTimeInMillis() - System.currentTimeMillis();
        PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(BackupWorker.class, 24, TimeUnit.HOURS)
                .setInitialDelay(delay, TimeUnit.MILLISECONDS)
                .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build();
        WorkManager.getInstance(c).enqueueUniquePeriodicWork(UNIQUE, ExistingPeriodicWorkPolicy.UPDATE, req);
    }

    static void cancel(Context c) { WorkManager.getInstance(c).cancelUniqueWork(UNIQUE); }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        SharedPreferences p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (!p.getBoolean("auto", false)) return Result.success();
        File f = new File(ctx.getFilesDir(), SNAPSHOT);
        if (!f.exists()) return Result.success();
        try {
            String json = readFile(f);
            // safety net: only encrypted snapshots may ever leave the phone
            if (!json.contains("\"enc\":\"AES-256-GCM\"")) return Result.success();
            String token = DriveClient.silentToken(ctx, p.getString("email", ""));
            DriveClient.upload(token, json);
            p.edit().putString("last", new SimpleDateFormat("yyyy-MM-dd'T'HH:mm", Locale.US).format(new Date())).remove("error").apply();
            return Result.success();
        } catch (DriveClient.NeedsConsentException e) {
            p.edit().putString("error", "انتهى تصريح Google. افتح التطبيق وسجّل الخروج ثم ادخل بحساب Google مرة أخرى.").apply();
            return Result.success();
        } catch (IOException e) { // no network etc.
            if (getRunAttemptCount() < 3) return Result.retry();
            p.edit().putString("error", "تعذر الاتصال بـ Google Drive").apply();
            return Result.success();
        } catch (Exception e) {
            String m = String.valueOf(e.getMessage());
            p.edit().putString("error", m.length() > 200 ? m.substring(0, 200) : m).apply();
            return Result.success();
        }
    }

    static String readFile(File f) throws IOException {
        try (FileInputStream in = new FileInputStream(f); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] b = new byte[8192];
            int n;
            while ((n = in.read(b)) > 0) out.write(b, 0, n);
            return out.toString("UTF-8");
        }
    }
}
