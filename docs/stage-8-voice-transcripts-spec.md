# Stage 8: translated voice messages in saved chat

Peter asked for this on 2026-12-20 ("translate voice recordings in chat. they still appear in the native language") and chose the on-device approach: the sender's device writes down what was said while recording, and the receiver translates that text like a typed message. Status: **Done.** Approved by Peter 2026-12-20, including the new `transcript` message type; built and deployed 2026-12-21, and Peter confirmed it works (words under the player, translated on the other side). Early transcripts can't happen: the sync holds a transcript until its voice message has gone, and one whose voice message is missing is dropped.

## What the user sees
- Recording works as now. While recording, the bar also shows the words as they are recognised, in small text under the timer, so the sender can see it is working. Nothing changes if recognition is not available: the voice message is sent without text.
- The sender's own voice bubble shows the transcript under the player, in their own language.
- The receiver's voice bubble shows the transcript under the player, translated into their language, in the same way, with the same settings and the same "Translate" retry as typed messages (on-device, or online only if "Allow online translation for saved chats" is on). While translating it shows the original text.
- A voice message whose transcript has not arrived yet, or has none, looks exactly as voice messages do today.
- Quotes, reply previews and notification previews stay "🎤 Voice message · 0:12" (the transcript is not added there in this stage).
- Voice messages only exist in saved chat; call chat is not changed.

## Recognising speech while recording (conversations.js)
- The language is the sender's Spoken language, the same value typed messages use (`screen.contact.languages?.spoken || sourceLocale()`, conversations.js around line 500).
- **Android app:** pass the recording's own microphone stream to `androidRecognition(stream, locale, callbacks)` from android-bridge.js, so the recorder and the recognizer share one microphone. Only one recognition session can run at a time: if live captions are running in a call, skip the transcript for this recording.
- **Browsers:** use `SpeechRecognition`/`webkitSpeechRecognition` with `continuous` and `interimResults`, as live captions do. Chrome on a computer runs it alongside `getUserMedia`. On phone browsers that refuse to share the microphone, if starting recognition makes the recording fail or go silent, do not start it on that browser; the voice message is then sent without text. Note: in Chrome, recognition sends the audio to Google, as live captions already do.
- Final phrases are joined with spaces. Interim text is only shown in the recorder bar.
- Recognition stops with the recording. Wait up to 1.5 s for the last final phrase, then send. The voice message itself is never held back by recognition: it is saved and queued first, as now.
- Cancelling a recording discards its text.
- Diagnostics log only lengths and states, never the words (as for captions).

## Message format (needs Peter's approval)
Older versions reject a voice message that has any extra field, so the transcript cannot be added to it. It is sent as its own message instead, right after the voice message:

`{ type: 'transcript', target: <voice message id>, text, locale, at }`

- `chat-store.js`: `validPayload` accepts `transcript` when `target` is a UUID, `text` passes `validText` (at most 4000 characters, `maxText`) and `locale` passes `localePattern`. A new `addTranscript(chat, target, { text, locale })` checks that `target` is the sender's own voice message, saves the text on it, and queues the payload in the outbox, like `editText`.
- On arrival, it is applied like an edit, but only to a voice message from the same person that has no transcript yet (`message.file.kind === 'voice'`, not deleted). It sets `text` and `locale` on that message and clears any saved `translation`. A transcript whose voice message has not arrived yet is kept and applied when it arrives, the same way edits that arrive early are handled. If edits have no such handling, add it for transcripts only.
- Deleting a voice message also deletes its transcript (`applyDelete` already removes `text` and `locale`).
- **Older versions:** they show the transcript message as a separate "Update ChatLingua to see this." row under the voice message. The voice message itself still plays. This goes away once both people update.
- Encryption, sending, retries and the server are unchanged. The server only sees an encrypted message, as for text.

## Showing and translating (conversations.js)
- `renderFile` for `voice`: if the message has `text`, add a transcript line under the player. Use the same translated-or-original logic as text rows (around line 832: translate when `message.locale`'s language differs from the target), and reuse `queueTranslation` unchanged. It already works from `message.text` and `message.locale`.
- Follow the existing rule that a later update of a row never replaces a player that is shown (stage-6-2-spec.md): only the transcript line is updated.
- Translations are saved with `store.saveTranslation` as for text, so they are not translated again.

## Text and look
- All new strings go in `i18n.js` in English, Spanish, French and Portuguese.
- `style.css`: the transcript line under the player uses the existing chat text style, slightly smaller and muted for the original while translating. The live text in the recorder bar is one line, cut off with an ellipsis.

## Tests
- Store tests: a `transcript` payload is accepted with a valid target, text and locale, and refused with empty or over-long text, a bad locale, a bad target, or an extra field. Applying it to a voice message sets `text`/`locale`. It is ignored for a text message, a deleted message, another person's message, or a voice message that already has a transcript. An early transcript is applied once its voice message arrives.
- Manual, on the Cloudflare URL with a new chat: record on desktop Chrome and on the Android app, in English to a partner set to Spanish and the other way round. Check the transcript on both sides, the translation on the receiver, a cancelled recording, recording while call captions are on (Android: no transcript, voice still sent), and an older app version receiving one (voice plays, plus one "Update" row).

## Checks
- Done 2026-12-21 (recording step deployed): Peter confirmed live words show while recording and the recording sounds normal, on the Pixel 9a Android app and on desktop Chrome.

## Open checks before building (resolved above for the Android app and desktop Chrome)
1. On the Android app: confirm `MediaRecorder` and `androidRecognition` can share one microphone stream without the recording going silent. This is the main risk. If it fails, the fallback is to send voice messages without text on Android until a new app version adds native support.
2. Chrome on Android phones (not the app): check whether recognition and recording can run together. If not, skip the transcript there.
