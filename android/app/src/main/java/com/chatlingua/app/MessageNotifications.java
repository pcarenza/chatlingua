package com.chatlingua.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;

/** New-message notifications, one per contact. The message itself is encrypted, so only the sender's name is shown. */
final class MessageNotifications {
    private static final String CHANNEL = "messages";
    private static final int ID = 4109;

    private MessageNotifications() {}

    static void clear(Context context, String code) {
        context.getSystemService(NotificationManager.class).cancel(code, ID);
    }

    static void show(Context context, String code, String name) {
        Intent open = new Intent(context, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP)
            // Android treats intents that differ only in their extras as the same one.
            .setIdentifier("chat-" + code)
            .putExtra("chat", code);
        post(context, code, "New message from " + name, open);
    }

    /** Android dropped messages because too many were waiting, so it isn't known who they are from. */
    static void showUnknown(Context context) {
        post(context, "unknown", "You have new messages", new Intent(context, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP));
    }

    private static void post(Context context, String tag, String title, Intent open) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled()) return;
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Messages", NotificationManager.IMPORTANCE_HIGH));
        manager.notify(tag, ID, new Notification.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle(title)
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(context, 30, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE))
            .build());
    }
}
