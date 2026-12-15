package com.chatlingua.app;

import android.content.Context;
import android.util.Base64;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The files of saved chats (stickers, sound, video, voice), one plain file each in the app's private folder.
 * chat-files.js describes the calls; chat-store.js decides which files are kept. A file is written to a part file
 * first and renamed into place once it is whole and on disk, so it is never half there.
 */
final class ChatFiles {
    private static final Pattern NAME = Pattern.compile("[a-f0-9]{12}\\.(me|them)\\.[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}");
    private static final int MAX_PART = 1_000_000;
    private static final long MAX_FILE = 20_000_000;
    private static ChatFiles instance;
    private final File folder;

    static synchronized ChatFiles get(Context context) {
        if (instance == null) instance = new ChatFiles(new File(context.getApplicationContext().getFilesDir(), "chat-files"));
        return instance;
    }

    private ChatFiles(File folder) {
        this.folder = folder;
    }

    private File file(String name) {
        if (name == null || !NAME.matcher(name).matches()) throw new IllegalArgumentException("Bad name");
        return new File(folder, name);
    }

    private File part(String name) {
        return new File(folder, file(name).getName() + ".part");
    }

    /** Writes bytes into the part file at offset. Offset 0 starts it again. */
    synchronized boolean write(String name, long offset, String base64) {
        File target = part(name);
        try {
            byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            if (bytes.length > MAX_PART || offset < 0 || offset + bytes.length > MAX_FILE) return false;
            if (!folder.isDirectory() && !folder.mkdirs()) return false;
            if (offset == 0 && target.exists() && !target.delete()) return false;
            if (offset != target.length()) return false;
            try (FileOutputStream out = new FileOutputStream(target, true)) {
                out.write(bytes);
            }
            return true;
        } catch (IOException | IllegalArgumentException e) {
            return false;
        }
    }

    /** Puts the part file in place if it has this size. It is on disk before this returns. */
    synchronized boolean finish(String name, long size) {
        File source = part(name);
        if (source.length() != size || size <= 0) return false;
        try (FileOutputStream out = new FileOutputStream(source, true)) {
            out.getFD().sync();
        } catch (IOException e) {
            return false;
        }
        return source.renameTo(file(name));
    }

    synchronized long size(String name) {
        File found = file(name);
        return found.isFile() ? found.length() : -1;
    }

    /** One part as base64, or null when there is no such file. */
    synchronized String read(String name, long offset, int length) {
        File found = file(name);
        if (!found.isFile() || offset < 0 || length < 0 || length > MAX_PART) return null;
        try (RandomAccessFile in = new RandomAccessFile(found, "r")) {
            long left = Math.max(0, in.length() - offset);
            byte[] bytes = new byte[(int) Math.min(length, left)];
            in.seek(offset);
            in.readFully(bytes);
            return Base64.encodeToString(bytes, Base64.NO_WRAP);
        } catch (IOException e) {
            return null;
        }
    }

    synchronized void delete(String name) {
        file(name).delete();
        part(name).delete();
    }

    /** [{name, saved}] of whole files. Part files left over for an hour are deleted on the way. */
    synchronized String list() {
        JSONArray result = new JSONArray();
        File[] found = folder.listFiles();
        if (found == null) return result.toString();
        long stale = System.currentTimeMillis() - 3_600_000;
        try {
            for (File item : found) {
                String name = item.getName();
                if (name.endsWith(".part")) {
                    if (item.lastModified() < stale) item.delete();
                } else if (NAME.matcher(name).matches()) {
                    result.put(new JSONObject().put("name", name).put("saved", item.lastModified()));
                }
            }
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        return result.toString();
    }
}
