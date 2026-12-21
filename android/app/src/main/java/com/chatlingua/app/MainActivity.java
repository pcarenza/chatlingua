package com.chatlingua.app;

import android.Manifest;
import android.app.Activity;
import android.content.SharedPreferences;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.util.Base64;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import com.google.mlkit.nl.translate.Translation;
import com.google.mlkit.nl.translate.Translator;
import com.google.mlkit.nl.translate.TranslatorOptions;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicBoolean;

public final class MainActivity extends Activity {
    private static final String ORIGIN = BuildConfig.CHATLINGUA_ORIGIN;
    private static final String CAMERA = Manifest.permission.CAMERA;
    private static final String MIC = Manifest.permission.RECORD_AUDIO;
    private final ThreadPoolExecutor audioQueue = new ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS,
        new ArrayBlockingQueue<>(24), new ThreadPoolExecutor.DiscardPolicy());
    private WebView web;
    private PermissionRequest pendingPermission;
    private SpeechRecognizer recognizer;
    private volatile OutputStream audio;
    private ParcelFileDescriptor recognitionSource;
    private long speechId;
    private Translator translator;
    private long translatorId;
    private AudioManager audioManager;
    private boolean changedAudioMode;
    private boolean routedAudio;
    private static volatile MainActivity live;
    private static final int NOTIFICATION_PERMISSION = 2;
    private static final int STICKER_PICK = 3;
    private static final int STICKER_FILES = 4;
    private static final int WEB_FILE_CHOOSER = 5;
    private static final String STICKER_FOLDER = "primary:Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Stickers";
    private final AtomicBoolean stickerImporting = new AtomicBoolean(false);
    private ValueCallback<Uri[]> fileChooser;
    private String[] pendingCall;
    private String pendingChat;
    // Android can open a second copy of the screen, so these are counted.
    private static volatile int screens;
    private boolean pageLoaded;
    private final AudioDeviceCallback deviceCallback = new AudioDeviceCallback() {
        @Override public void onAudioDevicesAdded(AudioDeviceInfo[] added) { notifyAudioDevices(); }
        @Override public void onAudioDevicesRemoved(AudioDeviceInfo[] removed) { notifyAudioDevices(); }
    };

    private void notifyAudioDevices() {
        if (!isDestroyed()) web.evaluateJavascript("window.androidAudioDevicesChanged?.()", null);
    }

    private static String outputName(AudioDeviceInfo device) {
        return switch (device.getType()) {
            case AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> "Earpiece";
            case AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "Speaker";
            case AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET -> "Bluetooth headset";
            case AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES -> "Wired headset";
            case AudioDeviceInfo.TYPE_USB_HEADSET -> "USB headset";
            default -> null;
        };
    }

    private void clearAudioOutput() {
        routedAudio = false;
        audioManager.clearCommunicationDevice();
        if (changedAudioMode) {
            audioManager.setMode(AudioManager.MODE_NORMAL);
            changedAudioMode = false;
        }
    }

    private boolean trusted(Uri url) {
        if (url == null) return false;
        Uri origin = Uri.parse(ORIGIN);
        return origin.getScheme().equals(url.getScheme()) && origin.getHost().equals(url.getHost())
            && url.getUserInfo() == null && (url.getPort() == origin.getPort() || (origin.getPort() == -1 && url.getPort() == 443));
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        if (BuildConfig.APPLICATION_ID.endsWith(".cloudflare")) UpdateCheck.schedule(this);
        web = new WebView(this);
        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setMediaPlaybackRequiresUserGesture(false);
        web.addJavascriptInterface(new Bridge(), "ChatLinguaAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !request.isForMainFrame() || !trusted(request.getUrl());
            }
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) { handleBack(false); }
            @Override public void onPageFinished(WebView view, String url) {
                pageLoaded = true;
                dispatchCall();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) {
                if (!trusted(request.getOrigin()) || pendingPermission != null) {
                    request.deny();
                    return;
                }
                List<String> missing = new ArrayList<>();
                for (String resource : request.getResources()) {
                    String permission = switch (resource) {
                        case PermissionRequest.RESOURCE_VIDEO_CAPTURE -> CAMERA;
                        case PermissionRequest.RESOURCE_AUDIO_CAPTURE -> MIC;
                        default -> null;
                    };
                    if (permission == null) {
                        request.deny();
                        return;
                    }
                    if (checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) missing.add(permission);
                }
                if (missing.isEmpty()) request.grant(request.getResources());
                else {
                    pendingPermission = request;
                    requestPermissions(missing.toArray(new String[0]), 1);
                }
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingPermission == request) pendingPermission = null;
            }
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                finishFileChooser(null);
                fileChooser = callback;
                List<String> types = new ArrayList<>();
                String[] accept = params.getAcceptTypes();
                if (accept != null) for (String entry : accept) {
                    if (entry == null) continue;
                    for (String type : entry.split(",")) {
                        type = type.trim();
                        if (type.contains("/")) types.add(type);
                    }
                }
                try {
                    Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                    if (!types.isEmpty()) pick.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
                    startActivityForResult(pick, WEB_FILE_CHOOSER);
                } catch (RuntimeException e) {
                    finishFileChooser(null);
                }
                return true;
            }
        });
        audioManager = getSystemService(AudioManager.class);
        audioManager.registerAudioDeviceCallback(deviceCallback, null);
        setContentView(web);
        live = this;
        FcmToken.fetch(this, token -> runOnUiThread(() -> sendToken(token)));
        Uri link = getIntent().getData();
        handleCallIntent(getIntent());
        String page = trusted(link) ? link.toString() : ORIGIN + "/";
        // Answered while the app was closed: the page can start on it right away instead of after it has fully loaded.
        if (pendingCall != null && pendingCall[0].equals("answer") && pendingCall[1].matches("[a-f0-9]{36}")) {
            page = ORIGIN + "/?answer=" + pendingCall[1];
            pendingCall = null;
        } else if (pendingChat != null) {
            // After #, so the contact code isn't sent to the server.
            page = ORIGIN + "/#chat=" + pendingChat;
            pendingChat = null;
        }
        web.loadUrl(page);
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleCallIntent(intent);
        dispatchCall();
    }

    // Called from the messaging service when Firebase rotates the token.
    static void tokenChanged(String token) {
        MainActivity activity = live;
        if (activity != null) activity.runOnUiThread(() -> activity.sendToken(token));
    }

    private void sendToken(String token) {
        if (isDestroyed() || !pageLoaded) return;
        web.evaluateJavascript("window.chatlinguaFcmToken?.(" + JSONObject.quote(token) + ")", null);
    }

    // Reads the extras set by the call and message notifications.
    private void handleCallIntent(Intent intent) {
        String chat = intent.getStringExtra("chat");
        if (chat != null) {
            intent.removeExtra("chat");
            if (chat.matches("[a-f0-9]{12}")) pendingChat = chat;
            return;
        }
        String action = intent.getStringExtra("action");
        String room = intent.getStringExtra("room");
        if (action == null || room == null) return;
        intent.removeExtra("action");
        intent.removeExtra("room");
        CallNotifications.cancel(this);
        // Full-screen launches from the lock screen should be visible without unlocking first.
        setShowWhenLocked(true);
        setTurnScreenOn(true);
        if (action.equals("answer") || action.equals("decline")) pendingCall = new String[] { action, room };
    }

    private void dispatchCall() {
        if (!pageLoaded || isDestroyed()) return;
        if (pendingChat != null) {
            web.evaluateJavascript("window.chatlinguaOpenChat?.(" + JSONObject.quote(pendingChat) + ")", null);
            pendingChat = null;
        }
        if (pendingCall == null) return;
        String[] call = pendingCall;
        pendingCall = null;
        web.evaluateJavascript("window.chatlinguaCallAction?.(" + JSONObject.quote(call[0]) + "," + JSONObject.quote(call[1]) + ")", null);
    }

    private void stickerDone(int count, String error) {
        runOnUiThread(() -> {
            if (!isDestroyed()) web.evaluateJavascript("window.androidStickerImportDone?.(" + count + "," + JSONObject.quote(error) + ")", null);
        });
        stickerImporting.set(false);
    }

    // Completes the pending web file chooser exactly once; the callback must always be answered.
    private void finishFileChooser(Uri[] uris) {
        ValueCallback<Uri[]> callback = fileChooser;
        fileChooser = null;
        if (callback != null) callback.onReceiveValue(uris);
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code == WEB_FILE_CHOOSER) {
            List<Uri> chosen = new ArrayList<>();
            if (result == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    for (int i = 0; i < data.getClipData().getItemCount(); i++) chosen.add(data.getClipData().getItemAt(i).getUri());
                } else if (data.getData() != null) chosen.add(data.getData());
            }
            finishFileChooser(chosen.isEmpty() ? null : chosen.toArray(new Uri[0]));
            return;
        }
        if (code == STICKER_FILES) {
            List<Uri> uris = new ArrayList<>();
            if (result == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    for (int i = 0; i < data.getClipData().getItemCount(); i++) uris.add(data.getClipData().getItemAt(i).getUri());
                } else if (data.getData() != null) uris.add(data.getData());
            }
            if (uris.isEmpty()) { stickerDone(0, "cancelled"); return; }
            new Thread(() -> importStickerFiles(uris), "sticker-files").start();
            return;
        }
        if (code != STICKER_PICK) return;
        Uri tree = result == RESULT_OK && data != null ? data.getData() : null;
        if (tree == null) { stickerDone(0, "cancelled"); return; }
        new Thread(() -> importStickers(tree), "sticker-import").start();
    }

    private void importStickers(Uri tree) {
        int[] count = {0};
        try {
            String rootId = DocumentsContract.getTreeDocumentId(tree);
            walkStickers(tree, rootId, 0, count);
            stickerDone(count[0], count[0] == 0 ? "empty" : "");
        } catch (IOException | RuntimeException e) {
            stickerDone(count[0], "failed");
        }
    }

    private void walkStickers(Uri tree, String parentId, int depth, int[] count) throws IOException {
        if (isDestroyed() || count[0] >= 1000) return;
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentId);
        List<String[]> entries = new ArrayList<>();
        try (Cursor c = getContentResolver().query(children, new String[] {
            DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_SIZE}, null, null, null)) {
            if (c == null) throw new IOException("no cursor");
            while (c.moveToNext()) entries.add(new String[] {c.getString(0), c.getString(1), c.getString(2), String.valueOf(c.getLong(3))});
        }
        for (String[] e : entries) {
            if (isDestroyed() || count[0] >= 1000) return;
            String name = e[1] == null ? "" : e[1], mime = e[2] == null ? "" : e[2];
            long size = Long.parseLong(e[3]);
            if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                if (depth < 3) walkStickers(tree, e[0], depth + 1, count);
                continue;
            }
            if (!(name.toLowerCase(java.util.Locale.ROOT).endsWith(".webp") || "image/webp".equals(mime)) || size <= 0 || size > 1_000_000) continue;
            if (postSticker(DocumentsContract.buildDocumentUriUsingTree(tree, e[0]))) count[0]++;
            if (Thread.currentThread().isInterrupted()) return;
        }
    }

    // Reads one .webp document and hands it to the page. Returns false for anything that isn't a WebP of 1 MB or less.
    private boolean postSticker(Uri uri) {
        byte[] bytes;
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            if (in == null) return false;
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0 && out.size() <= 1_000_000) out.write(buf, 0, n);
            bytes = out.toByteArray();
        } catch (IOException | IllegalArgumentException | SecurityException ex) { return false; }
        if (bytes.length < 12 || bytes.length > 1_000_000 || bytes[0] != 'R' || bytes[1] != 'I' || bytes[2] != 'F' || bytes[3] != 'F'
            || bytes[8] != 'W' || bytes[9] != 'E' || bytes[10] != 'B' || bytes[11] != 'P') return false;
        String js = "window.androidStickerFile?.(" + JSONObject.quote(Base64.encodeToString(bytes, Base64.NO_WRAP)) + ")";
        CountDownLatch posted = new CountDownLatch(1);
        runOnUiThread(() -> {
            if (!isDestroyed()) web.evaluateJavascript(js, null);
            posted.countDown();
        });
        try { posted.await(5, TimeUnit.SECONDS); } catch (InterruptedException ie) { Thread.currentThread().interrupt(); return false; }
        return true;
    }

    private void importStickerFiles(List<Uri> uris) {
        int count = 0;
        try {
            for (Uri uri : uris) {
                if (isDestroyed() || count >= 1000 || Thread.currentThread().isInterrupted()) break;
                if (postSticker(uri)) count++;
            }
            stickerDone(count, count == 0 ? "empty" : "");
        } catch (RuntimeException e) {
            stickerDone(count, "failed");
        }
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code != 1 || pendingPermission == null) return;
        PermissionRequest request = pendingPermission;
        pendingPermission = null;
        if (results.length == permissions.length && results.length > 0
            && checkSelfPermission(CAMERA) == PackageManager.PERMISSION_GRANTED
            && checkSelfPermission(MIC) == PackageManager.PERMISSION_GRANTED) request.grant(request.getResources());
        else request.deny();
    }

    private void reply(String callback, long id, String value) {
        if (!isDestroyed()) web.evaluateJavascript(
            "window." + callback + "?.(" + id + "," + JSONObject.quote(value) + ")", null);
    }

    private void stopSpeech() {
        if (recognizer != null) {
            recognizer.destroy();
            recognizer = null;
        }
        OutputStream previous = audio;
        audio = null;
        audioQueue.getQueue().clear();
        if (recognitionSource != null) {
            try { recognitionSource.close(); } catch (IOException ignored) {}
            recognitionSource = null;
        }
        if (previous != null) try { previous.close(); } catch (IOException ignored) {}
    }

    private void startSpeech(long id, String locale, int rate) {
        stopSpeech();
        speechId = id;
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            reply("androidSpeechError", id, "service unavailable");
            return;
        }
        try {
            ParcelFileDescriptor[] pipe = ParcelFileDescriptor.createPipe();
            recognitionSource = pipe[0];
            audio = new ParcelFileDescriptor.AutoCloseOutputStream(pipe[1]);
            recognizer = SpeechRecognizer.createSpeechRecognizer(this);
            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle parameters) {
                    if (speechId == id) reply("androidSpeechReady", id, "");
                }
                @Override public void onBeginningOfSpeech() {}
                @Override public void onRmsChanged(float rms) {}
                @Override public void onBufferReceived(byte[] buffer) {}
                @Override public void onEndOfSpeech() {}
                @Override public void onPartialResults(Bundle results) {}
                @Override public void onEvent(int type, Bundle parameters) {}
                private void sendResult(Bundle results) {
                    if (speechId != id) return;
                    ArrayList<String> words = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (words != null && !words.isEmpty()) reply("androidSpeechResult", id, words.get(0));
                }
                @Override public void onSegmentResults(Bundle results) {
                    sendResult(results);
                }
                @Override public void onEndOfSegmentedSession() {
                    end();
                }
                @Override public void onResults(Bundle results) {
                    sendResult(results);
                    end();
                }
                @Override public void onError(int code) {
                    if (speechId != id) return;
                    if (code != SpeechRecognizer.ERROR_NO_MATCH && code != SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                        reply("androidSpeechError", id, Integer.toString(code));
                    }
                    end();
                }
                private void end() {
                    if (speechId != id) return;
                    speechId = 0;
                    stopSpeech();
                    reply("androidSpeechEnd", id, "");
                }
            });
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, locale)
                .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, pipe[0])
                .putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_AUDIO_SOURCE)
                .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
                .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, android.media.AudioFormat.ENCODING_PCM_16BIT)
                .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, rate);
            recognizer.startListening(intent);
        } catch (IOException | RuntimeException error) {
            stopSpeech();
            reply("androidSpeechError", id, "audio setup failed");
        }
    }

    // ---- Spoken translations: Android text-to-speech, started lazily on first use ----
    private android.speech.tts.TextToSpeech tts;
    private int ttsState; // 0 = not started, 1 = starting, 2 = ready, -1 = unavailable
    private final List<Runnable> ttsWaiting = new ArrayList<>();

    private void withTts(Runnable action) {
        if (ttsState == 2) { action.run(); return; }
        if (ttsState == -1) return;
        ttsWaiting.add(action);
        if (ttsState == 1) return;
        ttsState = 1;
        tts = new android.speech.tts.TextToSpeech(this, status -> runOnUiThread(() -> {
            if (isDestroyed()) return;
            ttsState = status == android.speech.tts.TextToSpeech.SUCCESS ? 2 : -1;
            if (ttsState == 2) {
                // Play with the call audio so it follows the chosen speaker or earpiece.
                tts.setAudioAttributes(new android.media.AudioAttributes.Builder()
                    .setUsage(android.media.AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SPEECH).build());
                tts.setOnUtteranceProgressListener(new android.speech.tts.UtteranceProgressListener() {
                    @Override public void onStart(String id) { runOnUiThread(() -> reply("androidSpeakStart", Long.parseLong(id), "")); }
                    @Override public void onDone(String id) { runOnUiThread(() -> reply("androidSpeakEnd", Long.parseLong(id), "")); }
                    @Override public void onError(String id) { runOnUiThread(() -> reply("androidSpeakEnd", Long.parseLong(id), "")); }
                    @Override public void onStop(String id, boolean interrupted) { runOnUiThread(() -> reply("androidSpeakEnd", Long.parseLong(id), "")); }
                });
            }
            List<Runnable> waiting = new ArrayList<>(ttsWaiting);
            ttsWaiting.clear();
            if (ttsState == 2) for (Runnable r : waiting) r.run();
            // No speech engine: let the page know nothing will be spoken (it also times out on its own).
            else web.evaluateJavascript("window.androidSpeakUnavailable?.()", null);
        }));
    }

    private final class Bridge {
        @JavascriptInterface public boolean canPickFiles() { return true; }
        @JavascriptInterface public void speak(long id, String text, String locale, float rate) {
            if (text == null || text.length() > 2000) { runOnUiThread(() -> reply("androidSpeakEnd", id, "")); return; }
            runOnUiThread(() -> {
                // The page waits for an end report, so always send one when speech can't happen.
                if (ttsState == -1) { reply("androidSpeakEnd", id, ""); return; }
                withTts(() -> {
                    java.util.Locale target = java.util.Locale.forLanguageTag(locale == null ? "" : locale);
                    if (tts.isLanguageAvailable(target) >= android.speech.tts.TextToSpeech.LANG_AVAILABLE) tts.setLanguage(target);
                    tts.setSpeechRate(Math.max(.5f, Math.min(2f, rate)));
                    if (tts.speak(text, android.speech.tts.TextToSpeech.QUEUE_ADD, null, Long.toString(id)) != android.speech.tts.TextToSpeech.SUCCESS)
                        reply("androidSpeakEnd", id, "");
                });
            });
        }
        @JavascriptInterface public void stopSpeaking() {
            runOnUiThread(() -> { if (ttsState == 2) tts.stop(); });
        }
        @JavascriptInterface public void start(long id, String locale, int rate) {
            if (locale.matches("[a-z]{2}-[A-Z]{2}") && rate >= 8000 && rate <= 48000) {
                runOnUiThread(() -> startSpeech(id, locale, rate));
            }
        }
        @JavascriptInterface public void stop(long id) {
            runOnUiThread(() -> {
                if (speechId == id) {
                    speechId = 0;
                    stopSpeech();
                }
            });
        }
        @JavascriptInterface public void feed(String base64) {
            OutputStream stream = audio;
            if (stream == null || base64.length() > 6000 || audioQueue.isShutdown()) return;
            audioQueue.execute(() -> {
                try { stream.write(Base64.decode(base64, Base64.DEFAULT)); }
                catch (IOException | IllegalArgumentException ignored) {}
            });
        }
        @JavascriptInterface public void prepare(long id, String source, String target) {
            if (!source.matches("[a-z]{2}") || !target.matches("[a-z]{2}")) return;
            runOnUiThread(() -> {
                if (translator != null) translator.close();
                translatorId = id;
                translator = Translation.getClient(new TranslatorOptions.Builder()
                    .setSourceLanguage(source).setTargetLanguage(target).build());
                translator.downloadModelIfNeeded()
                    .addOnSuccessListener(unused -> reply("androidTranslationResult", id, ""))
                    .addOnFailureListener(error -> reply("androidTranslationError", id, "Translation model could not be downloaded."));
            });
        }
        @JavascriptInterface public void translate(long id, long owner, String text) {
            if (text.length() > 600) return;
            runOnUiThread(() -> {
                if (translator == null || translatorId != owner) {
                    reply("androidTranslationError", id, "Translation session ended.");
                    return;
                }
                translator.translate(text)
                    .addOnSuccessListener(value -> reply("androidTranslationResult", id, value))
                    .addOnFailureListener(error -> reply("androidTranslationError", id, "Caption translation failed."));
            });
        }
        @JavascriptInterface public void release(long id) {
            runOnUiThread(() -> {
                if (translatorId == id && translator != null) {
                    translator.close();
                    translator = null;
                }
            });
        }
        @JavascriptInterface public String audioOutputs() {
            JSONArray list = new JSONArray();
            try {
                for (AudioDeviceInfo device : audioManager.getAvailableCommunicationDevices()) {
                    String name = outputName(device);
                    if (name == null) continue;
                    CharSequence product = device.getProductName();
                    boolean named = name.equals("Bluetooth headset") || name.equals("USB headset");
                    list.put(new JSONObject().put("id", Integer.toString(device.getId())).put("name", name)
                        .put("product", named && product != null ? product.toString() : ""));
                }
            } catch (JSONException | RuntimeException ignored) {}
            return list.toString();
        }
        @JavascriptInterface public void setAudioOutput(String id) {
            runOnUiThread(() -> {
                if (isDestroyed()) return;
                if (id.isEmpty()) {
                    clearAudioOutput();
                    return;
                }
                for (AudioDeviceInfo device : audioManager.getAvailableCommunicationDevices()) {
                    if (Integer.toString(device.getId()).equals(id)) {
                        if (audioManager.getMode() == AudioManager.MODE_NORMAL) {
                            audioManager.setMode(AudioManager.MODE_IN_COMMUNICATION);
                            changedAudioMode = true;
                        }
                        routedAudio = audioManager.setCommunicationDevice(device);
                        return;
                    }
                }
            });
        }
        @JavascriptInterface public boolean ringIncoming(String name, String room) {
            if (name == null || room == null || room.length() > 64) return false;
            String label = name.length() > 60 ? name.substring(0, 60) : name;
            try { return CallNotifications.ring(MainActivity.this, label, room, 46_000); } catch (RuntimeException e) { return false; }
        }
        @JavascriptInterface public void stopRinging() {
            CallNotifications.cancel(MainActivity.this);
        }
        @JavascriptInterface public String fcmToken() {
            return FcmToken.cached(MainActivity.this);
        }
        @JavascriptInterface public void clearMessages(String code) {
            MessageNotifications.clear(MainActivity.this, code);
        }
        @JavascriptInterface public void requestNotificationPermission() { askForNotifications("askedNotifications"); }
        @JavascriptInterface public void requestMessageNotifications() { askForNotifications("askedMessageNotifications"); }
        // Asks once per reason.
        private void askForNotifications(String reason) {
            runOnUiThread(() -> {
                if (isDestroyed() || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
                SharedPreferences prefs = getSharedPreferences("chatlingua", MODE_PRIVATE);
                if (prefs.getBoolean(reason, false)) return;
                prefs.edit().putBoolean("askedNotifications", true).putBoolean(reason, true).apply();
                requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, NOTIFICATION_PERMISSION);
            });
        }
        @JavascriptInterface public void openDownload() {
            runOnUiThread(() -> {
                try { startActivity(UpdateCheck.downloadIntent()); } catch (RuntimeException ignored) {}
            });
        }
        @JavascriptInterface public void callStarted() {
            runOnUiThread(() -> {
                if (isDestroyed()) return;
                callActive = true;
                try { startForegroundService(new Intent(MainActivity.this, CallService.class)); } catch (RuntimeException ignored) {}
                try { setPictureInPictureParams(pipParams(true)); } catch (RuntimeException ignored) {}
            });
        }
        // Saved chats. These run off the main thread and return once the change is on disk.
        @JavascriptInterface public String chatRead(String query) { return ChatDatabase.get(MainActivity.this).read(query); }
        @JavascriptInterface public String chatCommit(String changes) { return ChatDatabase.get(MainActivity.this).commit(changes); }
        // Their files: see ChatFiles.java.
        @JavascriptInterface public boolean fileWrite(String name, double offset, String base64) { return ChatFiles.get(MainActivity.this).write(name, (long) offset, base64); }
        @JavascriptInterface public boolean fileFinish(String name, double size) { return ChatFiles.get(MainActivity.this).finish(name, (long) size); }
        @JavascriptInterface public double fileSize(String name) { return ChatFiles.get(MainActivity.this).size(name); }
        @JavascriptInterface public String fileRead(String name, double offset, int length) { return ChatFiles.get(MainActivity.this).read(name, (long) offset, length); }
        @JavascriptInterface public void fileDelete(String name) { ChatFiles.get(MainActivity.this).delete(name); }
        @JavascriptInterface public String fileList() { return ChatFiles.get(MainActivity.this).list(); }
        @JavascriptInterface public String appVersion() {
            try {
                android.content.pm.PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
                return info.versionName + " (" + info.getLongVersionCode() + ")";
            } catch (PackageManager.NameNotFoundException | RuntimeException e) { return ""; }
        }
        @JavascriptInterface public void handleBack(boolean handled) {
            runOnUiThread(() -> MainActivity.this.handleBack(handled));
        }
        // Hides the status and navigation bars during a call; a swipe from the edge shows them for a moment.
        @JavascriptInterface public void setFullscreen(boolean on) {
            runOnUiThread(() -> { if (!isDestroyed()) applyFullscreen(on && callActive); });
        }
        @JavascriptInterface public void callEnded() {
            runOnUiThread(() -> {
                callActive = false;
                if (isDestroyed()) return;
                applyFullscreen(false);
                try { stopService(new Intent(MainActivity.this, CallService.class)); } catch (RuntimeException ignored) {}
                try { setPictureInPictureParams(pipParams(false)); } catch (RuntimeException ignored) {}
                if (routedAudio || changedAudioMode) clearAudioOutput();
            });
        }
        @JavascriptInterface public void importStickers() {
            if (!stickerImporting.compareAndSet(false, true)) return;
            runOnUiThread(() -> {
                try {
                    if (isDestroyed()) { stickerImporting.set(false); return; }
                    Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).putExtra(DocumentsContract.EXTRA_INITIAL_URI,
                        DocumentsContract.buildDocumentUri("com.android.externalstorage.documents",
                            "primary:Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Stickers"));
                    startActivityForResult(pick, STICKER_PICK);
                } catch (RuntimeException e) { stickerDone(0, "failed"); }
            });
        }
        @JavascriptInterface public void pickStickerFiles() {
            if (!stickerImporting.compareAndSet(false, true)) return;
            runOnUiThread(() -> {
                try {
                    if (isDestroyed()) { stickerImporting.set(false); return; }
                    Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                        .putExtra(DocumentsContract.EXTRA_INITIAL_URI,
                            DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", STICKER_FOLDER));
                    startActivityForResult(pick, STICKER_FILES);
                } catch (RuntimeException e) { stickerDone(0, "failed"); }
            });
        }
        @JavascriptInterface public void share(String url) {
            if (!trusted(Uri.parse(url))) return;
            runOnUiThread(() -> startActivity(Intent.createChooser(
                new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, url), "Invite to ChatLingua")));
        }
        @JavascriptInterface public void shareImage(String base64Png, String url) {
            if (!trusted(Uri.parse(url)) || base64Png == null || base64Png.length() > 2_000_000) return;
            try {
                File dir = new File(getCacheDir(), "shared");
                if (!dir.isDirectory() && !dir.mkdirs()) return;
                File file = new File(dir, "chatlingua-invite.png");
                try (FileOutputStream out = new FileOutputStream(file)) { out.write(Base64.decode(base64Png, Base64.DEFAULT)); }
                Uri uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".files", file);
                runOnUiThread(() -> startActivity(Intent.createChooser(
                    new Intent(Intent.ACTION_SEND).setType("image/png").putExtra(Intent.EXTRA_STREAM, uri).putExtra(Intent.EXTRA_TEXT, url)
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), "Invite to ChatLingua")));
            } catch (IOException | IllegalArgumentException ignored) {}
        }
    }

    private boolean callActive;

    private android.app.PictureInPictureParams pipParams(boolean autoEnter) {
        return new android.app.PictureInPictureParams.Builder()
            .setAspectRatio(new android.util.Rational(9, 16))
            .setAutoEnterEnabled(autoEnter)
            .setSeamlessResizeEnabled(false)
            .build();
    }

    // Registered only while the page has something to close or a call. Otherwise Back does what Android normally does.
    private void applyFullscreen(boolean on) {
        WindowInsetsController controller = getWindow().getInsetsController();
        if (controller == null) return;
        if (on) {
            controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            controller.hide(WindowInsets.Type.systemBars());
        } else controller.show(WindowInsets.Type.systemBars());
    }

    private final OnBackInvokedCallback back = this::goBack;
    private boolean backHandled;

    private void handleBack(boolean handled) {
        if (handled == backHandled || isDestroyed()) return;
        backHandled = handled;
        if (handled) getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, back);
        else getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(back);
    }

    private void goBack() {
        web.evaluateJavascript("Boolean(globalThis.androidBack?.())", closed -> {
            if (isDestroyed() || "true".equals(closed)) return;
            // Like Home. Finishing the screen instead would end the call.
            try { if (callActive && enterPictureInPictureMode(pipParams(true))) return; } catch (RuntimeException ignored) {}
            moveTaskToBack(true);
        });
    }

    @Override protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (callActive && !isInPictureInPictureMode()) {
            try { enterPictureInPictureMode(pipParams(true)); } catch (RuntimeException ignored) {}
        }
    }

    @Override public void onPictureInPictureModeChanged(boolean mode, android.content.res.Configuration config) {
        super.onPictureInPictureModeChanged(mode, config);
        if (!isDestroyed()) web.evaluateJavascript("globalThis.androidPictureInPicture?.(" + mode + ")", null);
    }

    static boolean onScreen() { return screens > 0; }

    @Override protected void onStart() {
        super.onStart();
        screens++;
    }

    @Override protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    @Override protected void onStop() {
        super.onStop();
        screens--;
        setShowWhenLocked(false);
        setTurnScreenOn(false);
        CookieManager.getInstance().flush();
    }

    @Override protected void onDestroy() {
        if (live == this) live = null;
        CallNotifications.cancel(this);
        stopService(new Intent(this, CallService.class));
        speechId = 0;
        stopSpeech();
        audioManager.unregisterAudioDeviceCallback(deviceCallback);
        if (routedAudio || changedAudioMode) clearAudioOutput();
        audioQueue.shutdownNow();
        if (translator != null) translator.close();
        if (tts != null) tts.shutdown();
        CookieManager.getInstance().flush();
        finishFileChooser(null);
        web.destroy();
        super.onDestroy();
    }
}

