package com.chatlingua.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONException;
import org.json.JSONObject;

/** Looks for a newer published app about twice a day, even while the app is closed, and notifies once per version. */
public final class UpdateCheck extends JobService {
    private static final String SITE = "https://chatlingua-download.pcarenza.workers.dev/";
    private static final String CHANNEL = "app_updates";
    private static final int ID = 4108;

    static Intent downloadIntent() {
        return new Intent(Intent.ACTION_VIEW, Uri.parse(SITE + "ChatLingua-Cloudflare.apk")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    }

    static void schedule(Context context) {
        JobScheduler jobs = context.getSystemService(JobScheduler.class);
        if (jobs.getPendingJob(ID) != null) return;
        jobs.schedule(new JobInfo.Builder(ID, new ComponentName(context, UpdateCheck.class))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPeriodic(12 * 60 * 60 * 1000L)
            .setPersisted(true)
            .build());
    }

    @Override public boolean onStartJob(JobParameters params) {
        new Thread(() -> {
            try { check(); } catch (IOException | JSONException | RuntimeException ignored) {}
            jobFinished(params, false);
        }).start();
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) { return false; }

    private void check() throws IOException, JSONException {
        HttpURLConnection connection = (HttpURLConnection) new URL(SITE + "version.json").openConnection();
        connection.setConnectTimeout(15_000);
        connection.setReadTimeout(15_000);
        connection.setUseCaches(false);
        JSONObject latest;
        try (InputStream in = connection.getInputStream()) {
            latest = new JSONObject(new String(in.readNBytes(2_000), StandardCharsets.UTF_8));
        } finally {
            connection.disconnect();
        }
        int code = latest.getInt("code");
        SharedPreferences prefs = getSharedPreferences("chatlingua", MODE_PRIVATE);
        if (code <= BuildConfig.VERSION_CODE || code <= prefs.getInt("notifiedVersion", 0)) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled()) return;
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "App updates", NotificationManager.IMPORTANCE_DEFAULT));
        manager.notify(ID, new Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle("New ChatLingua version " + latest.optString("name"))
            .setContentText("Tap to download it")
            .setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(this, 20, downloadIntent(), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE))
            .build());
        prefs.edit().putInt("notifiedVersion", code).apply();
    }
}
