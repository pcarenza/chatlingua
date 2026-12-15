# Stage 6: stickers, sound and video in saved chat

Peter approved the choices below on 2026-12-13. Built in three parts: **6.1 stickers** (this spec in full), 6.2 sound and video, 6.3 native file storage on Android (0.2.0). Added 2026-12-14: **6.4 voice messages**, recorded in saved chat with a hold-to-record or tap-to-record button and sent like 6.2 files. Not designed yet; to decide with Peter: the recording format (Chrome and Android record WebM/Opus, which 6.2 does not accept yet), the longest recording, and whether it comes before or after 6.3.

## Choices

- Files are encrypted on the device and wait on our own Durable Object. No new Cloudflare service. The [free plan](https://developers.cloudflare.com/durable-objects/platform/pricing/) allows 5 GB in total and 100,000 written rows a day.
- A file is at most 10 MB. It is deleted from the server once the other person has saved it, or after 7 days. Text still waits 30 days.
- On each device, files are kept as long as their message: 30 days.
- A kind of message this version doesn't know shows "Update ChatLingua to see this."

## Message format

A new payload, encrypted like the others (`chat-crypto.js` message format stays version 1):

`{ type: 'file', kind: 'sticker', at, replyTo?, file: { key, size, mime } }`

- `key` is 32 random bytes as base64url, new for every file. `size` is the number of bytes before encryption. For a sticker, `mime` is `image/webp` and `size` is at most 1,000,000.
- The file has the same ID as its message.
- A file is split into parts of 1,000,000 bytes (the last one may be shorter). Each part is encrypted with AES-256-GCM under `key`. The IV is 12 bytes: eight zero bytes, then the part number as a 4-byte big-endian integer. This is safe because a key is used for one file only and its contents never change. The additional data is `JSON.stringify(['chatlingua-file', 1, id, part, parts])`. Put `encryptPart` and `decryptPart` in `chat-crypto.js`.

`validPayload` in `chat-store.js` accepts this shape strictly. A decrypted payload with an unknown `type`, or a `file` with an unknown `kind`, is saved as `kind: 'unsupported'`, not `'unreadable'`.

## Server: `files.js`, a new `FileService`

Created in `cloudflare-worker.js`, next to `MessageService`. Tables:

- `files (sender, id, recipient, size, parts, created, expires, PRIMARY KEY (sender, id))`, where `size` is the encrypted size
- `file_parts (sender, id, part, data BLOB, PRIMARY KEY (sender, id, part))`

Requests use the same cookie as `/api/contacts` (`contacts.profile(request)`). Errors are JSON with a `code`, and `Cache-Control: no-store`.

| Request | Who | Does |
|---|---|---|
| `POST /api/files/<id>` `{ to, size, parts }` | Sender | Starts or continues an upload. Returns `{ missing: [part numbers] }`. Repeating it is safe. If the same ID has different details, start over. |
| `PUT /api/files/<id>/<part>` raw bytes | Sender | Saves one part. Repeating it is safe. Refuse a wrong length. Stop reading as soon as the body is too long. |
| `GET /api/files/<sender>/<id>/<part>` | Recipient | Returns the part as `application/octet-stream` with `nosniff`. |
| `DELETE /api/files/<sender>/<id>` | Sender or recipient | Deletes it. Succeeds if it is already gone. |

- Each encrypted part is its plain length plus 16 bytes. `size`, `parts` and every part length must agree.
- Both people must have saved each other: reuse `MessageService.blocked` (`not-contact`, `not-mutual`, status 403).
- Limits: 10,000,000 bytes before encryption per file, 100 MB and 200 files waiting per recipient, 2 GB in total. Over a limit: status 507, code `full`. Count the declared sizes, so unfinished uploads count too.
- Never tell someone whether a file exists if it isn't theirs: answer 404.
- Files expire 7 days after they were started. `MessageService.cleanUp` and `scheduleCleanup` must cover them.
- The `send` frame gets an optional `file: true`. The server then requires a complete upload with this sender, ID and recipient, or answers with the error `file-missing`. Such a message expires when its file does, so the sender gets the normal "expired" receipt and can retry.

Update the frame list at the top of `messages.js`.

## On the device

- `chat-files.js` is a separate IndexedDB database, `chatlingua-files`, so the existing chat database needs no upgrade. Records are `{ chat, from, id, data (Uint8Array or ArrayBuffer), saved }` with the key `[chat, from, id]`. Write with strict durability.
- A message record for a file has `file: { kind, key, size, mime }` and no `text`. While the recipient doesn't have the file yet, it also has `file.waiting: true`.
- **Sending:** save the file first, then the message and its queue item in one transaction. In `chat-sync.js`, `sendItem` uploads the missing parts before it sends the message. `file-missing` means upload again (within the existing three attempts). `not-contact`, `not-mutual` and `full` are handled like the same answers to a message. If the local file is gone, the message fails. A lost connection leaves it queued. Nothing may hold up messages to other contacts.
- **Receiving:** save the message and confirm it as now, then download in the background, one file at a time, so a file never holds up messages. Check every part and the total size. After the file is on disk, clear `waiting`, then `DELETE` it on the server. Downloads that failed are tried again on the next connection and every 5 minutes. If the server answers 404, or decryption fails, set `file.gone: true` instead of `waiting`.
- **Deleting a message** also removes its `file` details and the local file, for both people, and the sender deletes the server's copy. A delete that arrives during a download must not leave the file behind.
- **Retry** after "expired" or "failed" sends the file again.
- **Cleaning up:** the daily cleanup also deletes local files whose message no longer exists, but not files younger than an hour.
- Only the tab that holds the connection uploads and downloads.
- Edits are for text only.

## Screen

- `conversations.js` gets a sticker button next to the message box. It opens a picker with the same sticker library as in calls. Move the library (database, adding, listing) and the grid out of `app.js` into `stickers.js`, so both use the same code and the in-call picker behaves exactly as before.
- Tapping a sticker sends it at once and closes the picker. It keeps the text being written. If a reply was started, the sticker is the reply.
- A sticker shows like the in-call one (`chat-sticker`), without a bubble. While it downloads, show "Loading…". If it is gone, show "This file is no longer available."
- A quoted sticker shows "Sticker". Actions on a sticker: Reply, Delete (own), Retry (own, when it failed), Save sticker (theirs, adds it to the library).
- An empty library shows the existing text and a way to Settings. The dialog must close first, because Settings is behind it.
- Back on Android and Escape close the picker before the conversation.
- Release every `blob:` address when its row goes away or the conversation closes.
- Buttons are at least 44 px, work with a keyboard and have labels. New text gets all four languages in `i18n.js`.
- Opening a conversation with many stickers must not load the files of rows that aren't shown yet from another chat.

## Also

- New browser files go into `build-site.js` and the `modulepreload` list in `index.html`.
- Diagnostics never contain file contents, keys or text.

## Done when

- A sticker sent while the other person is offline appears when they come back, and the server no longer holds it.
- The server's database never holds a readable file. Altered parts are rejected.
- A refused, oversized, incomplete or foreign upload or download fails as described.
- Deleting, expiry with retry, a new device key, two tabs, and a connection lost halfway work, and no file is left behind.
- The in-call sticker picker still works.
- All existing tests pass.

## Status

6.1 was built and tested on 2026-12-13: 96 tests passed, 0 failed, 10 emulator tests skipped. Stickers in calls were checked separately. Not tested yet in the Android app.

For 6.2:

- Uploads run in the sending queue. A failed upload no longer blocks other contacts, but a slow one makes them wait until it ends (at most a minute per part). That is fine for a 1 MB sticker, not for a 10 MB video: move uploads out of the queue first.
- If the connection drops just after a sticker was accepted, the sender may upload it again. That encrypted copy stays on the server until its 7 days are over.
