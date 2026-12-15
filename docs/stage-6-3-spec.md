# Stage 6.3: chat files in the Android app's own storage (Android 0.2.0)

Peter asked to start this on 2026-12-14. Since 0.1.7 the Android app keeps chat messages in its own SQLite database, but stickers, sound, video and voice messages are still in the WebView's IndexedDB. Android or the WebView can clear that storage on its own, and then the messages remain without their files. This stage moves the files next to the messages.

## How
- `ChatFiles.java` keeps each file as one plain file in the app's private folder `files/chat-files/`. The name is `<chat>.<me|them>.<message id>`, checked against `[a-f0-9]{12}\.(me|them)\.<uuid>`, so a name can't reach another folder.
- The page talks to it through five bridge calls. They pass the bytes as base64 in parts of at most 1,000,000 bytes, so a 10 MB file never becomes one huge string:
  - `fileWrite(name, offset, base64)` writes a part into `<name>.part`. With offset 0 it starts the part file again.
  - `fileFinish(name, size)` checks the size, writes the file to disk (`fsync`) and renames it into place, so a file is either whole or not there.
  - `fileSize(name)` gives the size, or -1.
  - `fileRead(name, offset, length)` gives one part as base64.
  - `fileDelete(name)` deletes it, and any part file.
  - `fileList()` gives `[{name, saved}]`, where `saved` is when the file was last changed.
- `chat-files.js` gets `openNativeFileStore(bridge)` with the same calls as the IndexedDB store (`put`, `get`, `delete`, `olderThan`, `close`). `chat-store.js` uses it when the app has `fileWrite`; older apps and browsers keep IndexedDB.
- Files already in IndexedDB move once, one at a time: copied, checked, then deleted from IndexedDB. The move is safe to stop and start again. Until a file has moved, `get` still finds it in IndexedDB.
- Left-over `.part` files older than an hour are deleted with the 30-day clean-up.
- The app folder is already left out of backups and phone-to-phone transfers (`data_extraction_rules.xml`).

## Version
Android 0.2.0 (version code 11). The website change works with 0.1.9 too, which keeps using IndexedDB.

## Done when
- Browser tests with a stand-in bridge: a file is written in parts, read back the same, deleted, cleaned up by age; files in IndexedDB move over and are gone from IndexedDB afterwards; a move stopped halfway finishes next time.
- Emulator test on the real app: a received voice message survives clearing the WebView's storage of IndexedDB and still plays.
- Peter installs 0.2.0 on both phones and his old stickers, songs and voice messages still play.

## Status (2026-12-14)
Built and tested locally; not committed, not deployed, no phone build yet. Browser file tests: 42 passed, including every sticker and file test against a stand-in for the app's storage. Emulator (test app 0.2.0): the new storage test passed twice; 9 of 10 emulator tests passed. "A message is saved before the tap on Send" failed once and passed on rerun. "Back ... shrinks a call (gesture)" failed twice at "a connected call is in a small window"; 6.3 doesn't touch Back or picture-in-picture, and the same test passes with the Back button. Not yet investigated.
