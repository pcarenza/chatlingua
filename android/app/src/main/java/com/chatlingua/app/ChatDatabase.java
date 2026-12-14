package com.chatlingua.app;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Saved chats in SQLite. It only stores records: what they mean is decided in chat-store.js, and chat-database.js
 * describes the calls. A commit is on disk before it returns, so it survives the app being stopped right after.
 */
final class ChatDatabase extends SQLiteOpenHelper {
    private static ChatDatabase instance;

    /** One for the whole app, because Android can open a second copy of the screen. */
    static synchronized ChatDatabase get(Context context) {
        if (instance == null) instance = new ChatDatabase(context.getApplicationContext());
        return instance;
    }

    private ChatDatabase(Context context) {
        // Not WAL: that would keep deleted text in a second file for a while.
        super(context, "chat.db", 1, new SQLiteDatabase.OpenParams.Builder()
            .setJournalMode("TRUNCATE").setSynchronousMode("FULL").build());
    }

    @Override public void onConfigure(SQLiteDatabase db) {
        // Overwrites deleted text instead of only marking the space as free.
        db.execPerConnectionSQL("PRAGMA secure_delete = ON", null);
    }

    @Override public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE records (store TEXT NOT NULL, key TEXT NOT NULL, chat TEXT, position REAL, tag TEXT,"
            + " value TEXT NOT NULL, PRIMARY KEY (store, key))");
        db.execSQL("CREATE INDEX by_tag ON records (store, tag)");
        db.execSQL("CREATE INDEX by_position ON records (store, chat, position, key)");
        db.execSQL("CREATE TABLE revision (value INTEGER NOT NULL)");
        db.execSQL("INSERT INTO revision VALUES (0)");
    }

    @Override public void onUpgrade(SQLiteDatabase db, int from, int to) {}

    private static long revision(SQLiteDatabase db) {
        try (Cursor cursor = db.rawQuery("SELECT value FROM revision", null)) {
            cursor.moveToFirst();
            return cursor.getLong(0);
        }
    }

    /** Returns {revision, rows}. */
    synchronized String read(String json) {
        try {
            JSONObject query = new JSONObject(json);
            StringBuilder sql = new StringBuilder("SELECT value FROM records WHERE store = ?");
            List<String> values = new ArrayList<>();
            values.add(query.getString("store"));
            for (String column : new String[] { "key", "tag", "chat" }) {
                if (!query.has(column)) continue;
                sql.append(" AND ").append(column).append(" = ?");
                values.add(query.getString(column));
            }
            JSONObject before = query.optJSONObject("before");
            if (before != null) {
                sql.append(" AND (position, key) < (CAST(? AS REAL), ?)");
                values.add(Double.toString(before.getDouble("position")));
                values.add(before.getString("key"));
            }
            // A limit asks for the newest ones.
            sql.append(query.has("limit") ? " ORDER BY position DESC, key DESC LIMIT " + query.getInt("limit") : " ORDER BY position, key");

            SQLiteDatabase db = getReadableDatabase();
            StringBuilder result = new StringBuilder("{\"revision\":").append(revision(db)).append(",\"rows\":[");
            try (Cursor cursor = db.rawQuery(sql.toString(), values.toArray(new String[0]))) {
                while (cursor.moveToNext()) {
                    if (cursor.getPosition() > 0) result.append(',');
                    result.append(cursor.getString(0));
                }
            }
            return result.append("]}").toString();
        } catch (JSONException e) {
            throw new IllegalArgumentException(e);
        }
    }

    /** Whether this message from a contact was saved and opened here. The key and tag are set in chat-database.js. */
    synchronized boolean alreadyRead(String chat, String id) {
        String key = "[\"" + chat + "\",\"them\",\"" + id + "\"]";
        try (Cursor cursor = getReadableDatabase().rawQuery("SELECT tag FROM records WHERE store = 'messages' AND key = ?", new String[] { key })) {
            return cursor.moveToFirst() && !"unread".equals(cursor.getString(0));
        }
    }

    /** Saves all changes or none. Returns "false" if something else was saved since the revision they are based on. */
    synchronized String commit(String json) {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            JSONObject commit = new JSONObject(json);
            if (!commit.isNull("revision") && commit.getLong("revision") != revision(db)) return "false";
            JSONArray changes = commit.getJSONArray("changes");
            for (int i = 0; i < changes.length(); i++) {
                JSONObject change = changes.getJSONObject(i);
                String store = change.getString("store");
                String key = change.getString("key");
                if (change.isNull("value")) {
                    db.execSQL("DELETE FROM records WHERE store = ? AND key = ?", new Object[] { store, key });
                } else {
                    db.execSQL("REPLACE INTO records (store, key, chat, position, tag, value) VALUES (?, ?, ?, ?, ?, ?)", new Object[] {
                        store, key,
                        change.isNull("chat") ? null : change.getString("chat"),
                        change.isNull("position") ? null : change.getDouble("position"),
                        change.isNull("tag") ? null : change.getString("tag"),
                        change.getString("value"),
                    });
                }
            }
            db.execSQL("UPDATE revision SET value = value + 1");
            db.setTransactionSuccessful();
            return "true";
        } catch (JSONException e) {
            throw new IllegalArgumentException(e);
        } finally {
            db.endTransaction();
        }
    }
}
