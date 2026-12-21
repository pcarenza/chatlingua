# Stage 7: photos and GIFs in saved chat and call chat

Peter asked for this on 2026-12-18 ("add photo attachments to both video chat and message chat") and approved the plan, including the new `photo` message kind and GIFs.

## What the user sees
- A photo button (picture icon) in both chats, next to the music button. It opens the file picker for images (`accept="image/*"`). Phone browsers also offer the camera there; the Android app opens its gallery and file picker only (no camera, as for other files).
- A photo is sent at once, like a sticker or a song. A started reply is answered with the photo; text being written stays.
- In the chat a photo shows as an image in the bubble, at most 240 px wide and 320 px high, keeping its shape. While it is loading or arriving, the bubble shows the usual "Receiving… n%" / "Sending… n%" note.
- Tapping a photo opens it full screen (a `dialog`, dark background, image fitted to the screen). The viewer has Close and Share. Share uses `navigator.share({ files })` where `navigator.canShare` allows it; otherwise a Save link (`<a download>`) is shown instead. Escape and Android Back (`cancel` on the topmost dialog, already handled by `globalThis.androidBack`) close it.
- In quotes, reply previews and notification previews a photo is "🖼️ Photo" and a GIF is "🖼️ GIF".
- Errors: a file that is not an image the browser can open: "Choose a photo (JPEG, PNG, WebP or GIF)." A GIF over 10 MB: "GIFs can be up to 10 MB." A partner in a call with an older version: "Your partner needs the latest version of ChatLingua to receive photos."

## Preparing a photo (shared by both chats)
New module `photos.js`:
- `preparePhoto(file)` returns `{ blob, mime }` or throws an Error whose message is one of the user texts above (English; callers translate with `t`).
- GIF (first bytes `GIF87a` or `GIF89a`): sent unchanged, so it keeps its animation; at most 10,000,000 bytes; `mime` `image/gif`.
- Anything else: decoded with `createImageBitmap(file, { imageOrientation: 'from-image' })` (fall back to an `<img>` with an object URL if that fails), drawn on a canvas scaled so the longest side is at most 2048 px (never enlarged), and saved as JPEG quality 0.85. Redrawing removes EXIF data, including where the photo was taken. `mime` `image/jpeg`. If decoding fails: "Choose a photo (JPEG, PNG, WebP or GIF)."
- `validPhoto(bytes, mime)` checks magic bytes: JPEG `FF D8 FF`, GIF `GIF87a`/`GIF89a`. Both senders and receivers use it; a received file that fails it is shown as "This device can't show this photo." and never put in an `img`.
- `openPhotoViewer(blob, label)` builds and shows the viewer dialog (create it once, lazily, in JS; no index.html change needed). It revokes its own object URL on close.
- Add `photos.js` to the `files` list in `build-site.js` and the matching list in `server.js`, and a `modulepreload` link in index.html like `/media.js`. CSP already allows `img-src 'self' blob:`; no CSP change.

## Saved chat (message format: approved by Peter 2026-12-18)
- New kind in `fileKinds` in `chat-store.js`: `photo: { mimes: ['image/jpeg', 'image/gif'], max: 10_000_000 }`, no extra field. Message: `{type:'file', kind:'photo', at, replyTo?, file:{key, size, mime}}`. Encryption, upload in parts, waiting on the server for up to 7 days, progress, Retry and Delete all stay as they are for stickers, songs and voice messages.
- Older versions already show "Update ChatLingua to see this." for an unknown kind. Do not change that.
- `conversations.js`: a photo button beside the existing music attach button (around line 125), a `sendPhoto(screen, file)` like `sendMedia`, `fileLabel` for `photo`, and `renderFile` showing an `img` for `photo` (it must follow the existing rule: a later update of the row never replaces an image that is shown, so it doesn't flicker; see stage-6-2-spec.md). Tapping the image opens the viewer. Lazy loading through the existing observer, like other files.
- Check that the Android native file storage from stage 6.3 (`chat-files.js`, `android-bridge.js`) and any mime or kind lists elsewhere accept photos; change them only if they refuse them.

## Call chat
- index.html: `<button id="photo-attach" type="button" aria-label="Send a photo" disabled>` with an `.icon` span next to `#media-attach`, and `<input id="photo-file" type="file" accept="image/*" hidden>`. Enabled and disabled exactly where `#media-attach` is (app.js around line 1141). Same Android guard as `media-attach` (`android.canPickFiles`).
- Capability: the `language` message (app.js around line 2176) also sends `photos: 1`; the receiver sets `session.remotePhotos = true`. Without it the sender shows the partner-needs-update message and sends nothing.
- Sending reuses the `media` data channel path (`sendMedia`/`receiveMedia` in app.js). Add photo formats `jpg` (`image/jpeg`) and `gif` (`image/gif`) for calls only; keep `mediaTypes` in media.js for sound and video, so saved chat's music picker doesn't change. The header name is `photo.jpg` or `photo.gif`. The receiver accepts a photo header only up to 10,000,000 bytes and checks `validPhoto` on the whole file before showing it.
- `showMedia` shows an `img` for a photo (with the same follow-scroll as players: scroll once the image has loaded) and opens the viewer on tap. Forward (`forwardMedia`) shares the photo file.
- The chat label is "🖼️ Photo" or "🖼️ GIF".

## Text and look
- All new strings go in `i18n.js` in English, Spanish, French and Portuguese.
- `style.css`: photo in a bubble (rounded corners like stickers, `max-width: 240px; max-height: 320px; width: auto; height: auto; display: block; cursor: zoom-in`), and the viewer (full screen, dark, image `max-width: 100%; max-height: calc(100% - controls)`; buttons at the top, at least 44 px tall).

## Tests
- `test/messages.test.js` or the store tests that already cover `fileKinds`: the store accepts a photo message with `image/jpeg` or `image/gif`, and refuses one with another mime, an extra field, or over 10 MB.
- `test/chat.test.js`: a JPEG photo sent in saved chat appears as an `img` on the other side, also when the other is offline at first, and as a reply. A large PNG made on a canvas (3000×2000) arrives as JPEG with its longest side 2048. A small GIF arrives with exactly the same bytes. A text file gives the error.
- `test/call.test.js`: a photo sent in the call chat appears as an `img` for the partner; a partner without `photos` gets nothing and the sender sees the update message.
- Unit tests for `preparePhoto`/`validPhoto` where they can run without a server.

## Android
No new app version is needed: the app's file chooser already passes `image/*` to the system picker. Camera capture in the app is not offered (it would need app 0.2.1).

## Done when
- The tests above pass locally, with the call, chat, messages and worker tests.
- Peter sends a photo and a GIF each way, in a call and in saved chat, between the phones and from desktop.

## Status (2026-12-19)
Done. Live on Cloudflare since commit `0f6ee21` (build `7912a6f03102d562`). Peter confirmed on 2026-12-19 that photos and GIFs work in message chat, in calls and from the Android app.

### Local tests before release (2026-12-18)
Worker, call, chat, stickers, messages, files and photo tests: 121 passed, 1 timing failure ("a long chat only reads the files…") that passed when rerun alone. After the message bar got a fifth column (`style.css`, `.conversation form`), the stickers file ran again: 39 passed, 4 timed out while the PC had 61 MB free; all 4 passed on rerun.
