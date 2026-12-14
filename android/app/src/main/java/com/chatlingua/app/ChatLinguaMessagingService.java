package com.chatlingua.app;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

public final class ChatLinguaMessagingService extends FirebaseMessagingService {
    @Override public void onMessageReceived(RemoteMessage message) {
        Map<String, String> data = message.getData();
        if ("message".equals(data.get("type"))) {
            showMessage(data);
            return;
        }
        String room = data.get("room");
        if (room == null || !room.matches("[a-f0-9]{36}")) return;
        try {
            if ("cancel".equals(data.get("type"))) {
                CallNotifications.cancelRoom(this, room);
            } else if ("ring".equals(data.get("type"))) {
                long remaining = Long.parseLong(data.get("expires")) - System.currentTimeMillis();
                if (remaining <= 0) return;
                CallNotifications.ring(this, name(data), room, remaining);
            }
        } catch (RuntimeException ignored) {}
    }

    private static String name(Map<String, String> data) {
        String name = data.get("name") == null ? "Someone" : data.get("name");
        return name.length() > 60 ? name.substring(0, 60) : name;
    }

    private void showMessage(Map<String, String> data) {
        String sender = data.get("sender"), id = data.get("id");
        if (sender == null || !sender.matches("[a-f0-9]{12}") || id == null || !id.matches("[a-f0-9-]{36}")) return;
        try {
            // This can arrive long after the message did, for example once the phone is back online.
            if (MainActivity.onScreen() || ChatDatabase.get(this).alreadyRead(sender, id)) return;
            MessageNotifications.show(this, sender, name(data));
        } catch (RuntimeException ignored) {}
    }

    @Override public void onDeletedMessages() {
        if (!MainActivity.onScreen()) MessageNotifications.showUnknown(this);
    }

    @Override public void onNewToken(String token) {
        FcmToken.store(this, token);
        MainActivity.tokenChanged(token);
    }
}
