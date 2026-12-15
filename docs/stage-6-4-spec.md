# Stage 6.4: voice messages in saved chat

Peter asked for this on 2026-12-14 and chose to build it before 6.3. It reuses everything from 6.2: the encrypted upload in parts, waiting on the server for up to 7 days, progress, the player, Retry and Delete.

## What the user sees
- When the text box is empty, a microphone button stands where Send is (as in WhatsApp). Typing brings Send back. In edit mode there is no microphone.
- Tapping it starts recording. The form shows a red dot, the time ("0:07 / 5:00"), Cancel and Send. A started reply stays shown, and the voice message answers it.
- Recording stops at 5 minutes and is sent. Under 1 second is not sent ("The recording was too short.").
- Closing the conversation, or opening another, cancels the recording. The microphone is released as soon as recording stops.
- The message shows "🎤 Voice message · 0:12" with a sound player, like a song.
- If the microphone can't be used: "ChatLingua could not use the microphone." If the browser can't record: "This device can't record voice messages."

## Message format
A new kind in the approved file message: `{type:'file', kind:'voice', at, replyTo?, file:{key, size, mime, seconds}}`.
- `mime` is `audio/webm` (Chrome and Android), `audio/mp4` (Safari and iPhone) or `audio/ogg` (Firefox), without codec details.
- `seconds` is a whole number from 1 to 300. It is sent because a WebM recording does not tell the player its length.
- No name. At most 10 MB, like 6.2. Recordings use 32 kbit/s where the browser allows it, so 5 minutes is about 1.2 MB.
- The 6.2 version shows "Update ChatLingua to see this." Older versions show "This message could not be decrypted."

## Android
The app already lets the page use the microphone (it is used for calls), so no new app version is needed.

## Done when
- Automated tests: a voice message recorded in one browser plays in the other, also when the other is offline at first, and as a reply; Cancel sends nothing and releases the microphone; the 5-minute stop; too short; the store refuses a voice message without valid `seconds` or with another mime.
- Peter records a voice message on each phone and plays it on the other.

## Status (2026-12-14)
Built and tested locally; not committed or deployed. Full suite: 119 passed, 1 failed, 10 skipped (emulator). All voice, sound, video and sticker tests pass. The one failure is the ringing timing test in `test/call.test.js` (a ring or decline took 4.9 s, then 10.4 s, against a 2 s limit). It failed twice more when run alone, while the PC had about 40 MB of memory free, then passed on a later rerun (all steps under 0.5 s). Not yet seen on a screen or tested on Android.
