# Stage 6.2: sound and video in saved chat

Peter asked for this on 2026-12-13. It builds on [stage 6.1](stage-6-spec.md): same encryption, server, expiry (7 days waiting, 30 days on a device) and 10 MB limit. Recording inside the app, saving or sharing a file, and native storage on Android are not part of it.

## Message format

`{ type: 'file', kind: 'audio' | 'video', at, replyTo?, file: { key, size, mime, name } }`

- `audio` allows `audio/mpeg` and `audio/mp4`; `video` allows `video/mp4`. `size` is at most 10,000,000.
- `name` is the file name: 1 to 120 characters, no control characters. It is only ever shown as text. The sender cleans and shortens it, and uses the format if nothing is left.
- Validation stays strict. Stickers are unchanged and have no `name`. The server needs no change: it never learns the kind or name.

## Choosing a file

- The same formats as in calls: MP3, M4A, MP4, recognised from the contents like `mediaFormat` in `app.js`. Move the shared parts (types, detection, label) to `media.js`. Calls must behave exactly as before, including their own 50 MB limit.
- A button next to the sticker button (same icon and label as in calls), disabled while editing. Choosing a file sends it at once, keeps the text being written, and answers a started reply, like a sticker.
- Check the size before reading the file. Too big: "Files in saved chat can be up to 10 MB." Wrong type: the text calls use. No room on the device: "There is not enough space on this device."

## Sending

- Uploads leave the sending queue. A separate loop uploads one file at a time, in queue order; a file's message is sent once its upload is complete. Meanwhile texts go out, to everyone, **including the same contact**.
- A failed upload holds up neither messages nor other contacts' files, and is tried again after 5 minutes or on the next connection. `not-contact`, `not-mutual`, `full`, `invalid` and `file-missing` keep their 6.1 meaning. After three `file-missing` answers, wait like after a failed upload.
- Deleting a file while it uploads stops the upload at once and leaves nothing on the server. Its message is never sent.
- Each part that is already on the server is not sent again after a lost connection.
- Still only the tab that holds the connection transfers files.

## Receiving

- As in 6.1. A large download must not delay messages or smaller files for long: fetch the smallest waiting file first.
- If the device has no room, keep the file waiting and don't fetch it again until the next connection.

## Screen

- A row shows the name with the symbol calls use, and a player (`chat-media`, `controls`, `preload="metadata"`, `playsinline`). Only one plays at a time. Nothing plays by itself.
- Progress: "Sending… {percent}%" and "Receiving… {percent}%", counted in finished parts, in every open tab. Update the text in place.
- **A changed tick, progress or any other refresh must never replace a player, stop it or move its position.** The same goes for a sticker's image, so it doesn't flicker. Update the receipt in place.
- The file is read only when the row is near the screen, like stickers. Closing the conversation, deleting the message or removing the row stops playback and releases the `blob:` address. Don't release a player that is playing because it scrolled away.
- "This device can't play this file." when the player fails. "Loading…" and "This file is no longer available." as in 6.1.
- A quote of a file shows its label (symbol and name). Actions: Reply; Delete and Retry on one's own.
- Tapping the player's controls must work normally and not trigger row actions. Everything works with a keyboard and has labels. All new text in four languages.
- It fits a 375 px wide screen without sideways scrolling, with a 120-character name too.

## Done when

- MP3, M4A and MP4 can be sent, also to someone who is offline, and play on the other side with the same bytes; the server's copy is gone afterwards.
- While a file uploads slowly, texts to the same person and to others arrive.
- A player that is playing keeps its position while ticks, progress and new messages change the screen.
- A lost connection halfway continues with the missing parts. Deleting during an upload or download leaves nothing behind.
- Too big, wrong type and no room say so and queue nothing.
- Stickers, and sound and video in calls, still work. All existing tests pass.

## Status

Built and tested on 2026-12-13: 112 tests passed, 0 failed, 10 emulator tests skipped. Not tested yet in the Android app.
