# Step 1 plan: chat that works without a call

Status: stages 1 to 3 are deployed (build `9c374c22b5dd1117`) and passed a two-phone test, except that a message sent right before swiping the app away is lost. Stage 4 has started: 4.1 to 4.3 are deployed (build `d1842ecce9252fab`, 2026-12-12) and in Android 0.1.7. Android 0.1.8 adds faster answering, so message notifications move to 0.1.9. Answering was checked on phones the same day. 4.4 and 4.5 followed on 2026-12-13, with Android 0.1.9. Stage 5 started the same day: chat is on for everyone, because Peter needs testers. Written 2026-12-12.

## Goal

Open a contact, send a text message, and have it arrive even if their app is closed. Both people keep the conversation on their own phone, translated as it is today.

**Included:** one-to-one text, replies, edits, deletes, translation, saved history, unread counts, sent/delivered/read ticks, notifications, encryption.

**Not included:** the chat-first home screen (step 2); photos, voice notes and files outside calls (step 3); backup and new-phone transfer (step 4); groups. Stickers, music and videos stay call-only for now.

Calls, invite links and room chat keep working as they do now throughout.

## What the user sees

- Each contact gets a **Message** button and an unread count.
- It opens a conversation: history, message box, and a **Call** button at the top.
- One tick means the server has it, two mean it reached their device, and coloured ticks mean it was read.
- Messages written offline wait on the phone and send when the connection returns.
- Notifications say "New message from Ana". They can't show the text, because the server can't read it.

## How a message travels

1. The sender's app saves the message locally, encrypts it and sends it.
2. The server stores the encrypted message and confirms it (one tick).
3. If the recipient is connected, they get it at once. If not, the server sends a notification and keeps the message.
4. The recipient's app decrypts it, saves it, then confirms. The server deletes its copy (two ticks).
5. The recipient's app translates it on the device.

Every message has an ID made by the sender, so a retry can never create a duplicate. The recipient confirms only after saving, so a crash can't lose a message. Undelivered messages are deleted after 30 days and the sender is told.

## Design

### Server

- New `messages.js` with a `MessageService`, in the same Durable Object as `ContactService` so it can check contacts directly.
- Tables:
  - `devices` (profile, device ID, public key, created)
  - `messages` (ID, sender, recipient device, encrypted body, created, expires)
  - `receipts` (message ID, sender, state), removed once the sender has them
- One WebSocket per open app at `/api/messages/socket`, using hibernation so idle connections don't use up the free allowance. It checks the profile cookie and the request origin.
- Limits: 4,000 characters per message, 60 messages a minute per sender, 1,000 waiting messages per recipient.
- Both people must have each other saved as contacts. Otherwise the sender sees "Ana needs to add you first".

### Encryption

- Each device makes its own key pair. The private key is stored so that it can't be copied out of the browser or app.
- Standard browser cryptography only: ECDH P-256 for the shared key, HKDF for a fresh key per message, and AES-GCM to encrypt. The sender, recipient and message ID are covered too, so a message can't be altered or moved to another chat.
- Edits, deletes and replies are encrypted the same way. The server sees who messages whom, when, and roughly how long the message is.
- A changed key shows a notice in the conversation, and contacts can compare a short safety code.
- If a device has lost its key, it asks the sender's app to send again.

What this doesn't cover:

- The website delivers the encryption code and the list of keys, so people are still trusting whoever runs the server.
- Someone who steals a device's key could read messages they had captured earlier. Signal prevents this with constantly changing keys; the message format has a version number so that can be added later.

### On the device

- `chat-crypto.js` for keys and encryption, `chat-store.js` for saved history (IndexedDB), `chat-sync.js` for the connection and sending queue, and `conversations.js` for the screen. Add all four to `build-site.js` and `server.js`. `app.js` is already about 3,400 lines, so it only gets the connections to these.
- Reuse the existing translation and message display. They need separating from the active call first.
- Only one open tab sends and receives at a time, so two tabs can't handle the same message twice.

### Notifications

The full design is in [4.5](#45-message-notifications).

- `sw.js`, `fcm.js` and `ChatLinguaMessagingService.java` only understand calls today. All three need a message type.
- FCM messages currently expire after 45 seconds, which is right for ringing but would lose chat notifications. Chat needs a longer lifetime.
- This needs a new Android app, 0.1.9. Older apps can still use chat while open but won't get message notifications.

## Problems to fix along the way

1. **Contact identity renewal.** Stage 1 implemented a rolling one-year cookie on authenticated contact-list reads. Verify that a returning browser retains the same contact code across its original expiry date.
2. **Idle call checks.** Each signed-in visible idle tab checks every 20 seconds (4,320 contact reads per day, previously 17,280). Hidden tabs use 30 seconds (2,880 per day, previously 5,760) and refresh on return. Six continuously visible idle tabs account for 25,920 daily polls before startup, resumes and other traffic. Incoming rings last 45 seconds.
3. **Local testing has no contacts.** `npm start` doesn't include them, so this must be tested with `npm run dev:cloudflare`.

## Build order

Each stage can be tested alone. Chat was behind a hidden setting until stage 5. Since 2026-12-13 it is on unless someone turns it off by tapping the logo seven times.

| Stage | Work | Done when | Size |
|---|---|---|---|
| 1. Delivery | `messages.js`, WebSocket, limits, cookie renewal | Automated tests pass for offline delivery, retries, duplicates, expiry and non-contacts | 1 session |
| 2. Encryption and history | `chat-crypto.js`, `chat-store.js`, `chat-sync.js` | Messages survive a reload, altered messages are rejected, and the server database holds no readable text | 1 session |
| 3. Conversation screen | `conversations.js`, Message button, unread counts, ticks, translation, four languages | Two browser profiles can chat with one of them offline | 1–2 sessions |
| 4. Safe storage and notifications | Native SQLite, Back button, 30-day history, ringing over the WebSocket, push changes, Android 0.1.7 and 0.1.9. See the stage 4 plan | No message is lost when the app is swiped away, a closed phone is notified, and tapping opens the right chat | 3–4 sessions |
| 5. Real use | Two-phone test, fixes, turn it on | A few days of use with no lost or repeated messages | 1 session |
| 6. Rich chat (asked for by Peter, 2026-12-13; not planned in detail) | Saved chat works like the in-call chat: stickers, and sound and video that play inside the conversation; then voice messages recorded in the chat (6.4, asked for by Peter, 2026-12-14). Later, not yet: photos and GIFs (Peter, 2026-12-14; start only when he asks) | To be agreed | To be estimated |

Afterwards, calls with a saved contact can use the same conversation, so call chat is kept too.

### Later list (asked for by Peter, 2026-12-14; nothing designed, start each only when he asks)
- Done 2026-12-19: photos and GIFs, in saved chat and in call chat. See stage-7-photos-spec.md.
- Done 2026-12-17: profile pictures. Each person chooses their own; only contacts who have added each other see it. Stored on the server unencrypted, like contact names.
- Done 2026-12-16: contacts list further up the main page and more prominent.
- Done 2026-12-16: one line per contact on the main page; tapping the line opens that contact's profile page.
- People can choose their own contact code. Peter's decision: the chosen code is a second name that points to the real 12-character code, which stays as it is and keeps working. Still to settle when it is built: which characters and length are allowed, first come first served, and whether a chosen code can be changed or freed again.

To decide before stage 6: in a call, files go straight from one device to the other, because both are there. In saved chat the other person may be offline, so encrypted files have to wait on a server. That needs file storage, a size limit and a time limit that stay within the free plan.

## Stage 4 plan

Written 2026-12-12, after stage 3 passed the two-phone test on build `9c374c22b5dd1117`. Peter approved it and all four decisions the same day.

| Part | What | Needs a new Android app | Ships in |
|---|---|---|---|
| 4.0 | Find out where the lost message went | No | Nothing to ship |
| 4.1 | Save messages in native SQLite | Yes | Android 0.1.7 |
| 4.2 | Back button | Yes | Android 0.1.7 |
| 4.3 | Delete local history after 30 days | No | Website, with 0.1.7 |
| 4.4 | Ringing over the WebSocket | No | Website, after 0.1.7 has settled |
| 4.5 | Message notifications | Yes | Android 0.1.9 |

Two Android releases are recommended instead of one. 0.1.7 moves everyone's saved messages to a new place, so it should run for a few days before notifications are added on top.

### 4.0 Find out where the lost message went

**Still not explained.** Tests on an Android 14 emulator with WebView 113, 2026-12-12:

| Test | Old storage | SQLite |
|---|---|---|
| Messages reported as saved that were gone after 20 kills | 0 of 1,343 | 0 of 1,540 |
| Killed moments after tapping Send, and lost | 1 of 12 | 1 of 26 |
| Of those, had already appeared in the chat | 0 | 0 |
| Time to save: middle, longest | 4 ms, 22 ms | 11 ms, 27 ms |

A message is lost only if the app stops during the save itself. That moment is very short in both, much shorter than it takes to swipe an app away. So it doesn't explain the lost message, and SQLite didn't measurably lower that risk. An earlier version of this section, and the message of commit `5ace186`, said it did.

What SQLite does change is that saving no longer depends on the phone's WebView version. Phones have a much newer one than the emulator. Whether that matters is not known. The next clue is whether the message had appeared before the swipe, and then a repeat on the phone.

What was known before the test: earlier notes say Android stopped the app before the browser database had written the message to disk. The evidence so far points the other way:

- The app already asks for strict saving and shows a message only after the database reports it saved. [Strict saving waits for the disk](https://developer.chrome.com/blog/indexeddb-durability-mode-now-defaults-to-relaxed).
- In desktop Chrome, 10 of 10 finished writes survived killing the browser straight away. WebView was not tested and could behave differently.

Repeat it on the phone, with the current app, and write down three things: did the message appear in the conversation before the swipe, how many ticks did it have, and did the other phone get it?

| Result | Meaning |
|---|---|
| It never appeared | The app was stopped before saving, or the tap on Send didn't register |
| It appeared, then vanished | WebView lost a finished write. **Received messages are at risk too:** the server deletes its copy once the app says it is saved, so a lost one can't be fetched again |
| It is on the other phone but not this one | Same as above. The message was saved and sent, then lost here |

The answer decides what to look at next.

### 4.1 Save messages in native SQLite

Status: written. All tests in `test/android.test.js` pass on the emulator. Still to do: a real phone, updated from 0.1.6. `chat-database.js` holds both stores, `ChatDatabase.java` the native one.

**Approach:** keep all the rules in `chat-store.js` and replace only what is underneath. The Java side is a small, simple record store. It doesn't know what a message is, so there is one set of rules to test and browsers keep using IndexedDB.

- **Android:** a new `ChatDatabase.java` with one table holding store name, key, the few fields that need an index (chat, time, unread, read pending) and the record as JSON. The bridge gets `chatRead` and `chatCommit`. `chatCommit` applies a list of changes in one transaction and returns only once it is saved.
- **Settings:** a truncated rollback journal with full sync, set through `SQLiteDatabase.OpenParams`. Not WAL, which would keep deleted text in a second file for a while. SQLite keeps finished transactions [through an app crash in any mode](https://www.sqlite.org/pragma.html#pragma_synchronous). Full sync also covers power loss. Turn on secure delete so deleted text is overwritten.
- **Website:** `openChatStore` uses the native store when the bridge offers it, and IndexedDB otherwise. Operations run one at a time. Each commit carries the revision it was based on and is retried if another window changed something, because Android can open a second copy of the screen from a link.
- **Encryption key:** stays in IndexedDB. It can't be copied out, by design, and is written once. If it is ever lost, waiting messages are already resent for the new key.
- **Moving existing messages:** on first start, copy everything into SQLite in one transaction, together with the mark that it is finished. It can't stop halfway. Keep the old copy until the next successful start, then delete its messages and queue but not the key.
- **No phone transfer:** `allowBackup="false"` [doesn't block device-to-device transfer on some phones](https://developer.android.com/about/versions/12/behavior-changes-12#backup-restore). Add `dataExtractionRules` that exclude everything, since messages without the key and sign-in are no use.

**Risks**

- Once messages have moved, putting an older website version back would show an empty history. Fix problems with a new version instead.
- Installing over the old app keeps messages. Uninstalling deletes them. 0.1.7 must be signed with the same key and have a higher `versionCode`.
- The app tests use a separate app, `com.chatlingua.app.test`, and refuse to run on anything but an emulator. Don't use Android's `connectedAndroidTest`: it removes the app afterwards, which would delete real chats.

**Done when**

- The existing saved chat tests pass on both stores, using a stand-in bridge in Chrome.
- `test/android.test.js` passes on an emulator: a transaction is all or nothing, saved messages survive a killed process, an interrupted move recovers, and two windows don't undo each other.
- On a phone, 20 messages in a row are each sent and swiped away immediately, with none lost. Do the same with 10 received messages.
- A phone updated from 0.1.6 keeps its history, unread counts, queue and contacts' keys, with no "key changed" notice on the other phone.

### 4.2 Back button

Status: written and tested on the emulator with the Back key and the Back gesture. The order is in `backAction` in `app.js`.

Before this, Back left the app even with a conversation open.

- Back closes one thing at a time: the keyboard (Android does this), then an open dialog, then the conversation, then an open panel in a call. With nothing open it leaves the app as it does now. Drafts are kept.
- In a call with nothing open, Back shrinks the call to the small floating window, like Home does.
- Back never declines or hangs up a call. Android closes the screen on Back if the app was opened from a link or a notification, which would have ended a call, so during a call the app hides itself instead.
- **How:** the page tells Android whether there is something to close, and Android calls the page when Back is pressed. Use `OnBackInvokedCallback` with `enableOnBackInvokedCallback`, because [`onBackPressed` is deprecated](https://developer.android.com/reference/android/app/Activity#onBackPressed()). Register it only while something is open.
- **Done when:** each step works with both the Back gesture and the three-button bar, and a ringing call is still ringing after Back closes the conversation.

### 4.3 Delete local history after 30 days

Status: written and tested on both stores. The rules are in `prune` in `chat-store.js`, and `cleanUp` in `chat-sync.js` runs it.

Runs when the app connects, at most twice a day, and once a day while it stays connected. Simply deleting by sent date would go wrong in four ways, so:

- **Count from when a message arrived on this device.** The server holds messages for up to 30 days. Counting from when it was sent, a message collected on day 29 would vanish the next day.
- **Never delete unread messages**, messages still waiting to send, or ones whose read tick hasn't been passed on.
- **An expired message gets its own 30 days** from when it expired. Otherwise "never arrived" and the deletion land on the same day and nobody sees the notice.
- **Go by the server's clock,** from the time in its replies. If the phone's clock differs by more than a day, or the server can't be reached, delete nothing. A phone set to the wrong year must not lose everything.

Translations and key-change notices go with the rest. Remembered keys stay, so an old key doesn't look new again. Replies to a deleted message already show "Original message unavailable". The conversation shows one line above the oldest message: "Messages are kept on this device for 30 days."

- **Tested:** each rule with a fake clock on both stores. Deleting about 20,000 messages at once took 4 seconds on the emulator, but a normal day deletes far fewer. The first real deletion can't happen before 11 January 2027, so this has time to settle.

### 4.4 Ringing over the WebSocket

Status: deployed (build `c4138a2cd6dda2e8`), tested in Chrome and in the Android app on an emulator. Peter checked it on phones on 2026-12-13: each call rang once. A ring, decline, hang-up or answer reached the other browser or tab in 0.1 to 0.9 seconds. An idle hour took 12 contact checks instead of 174. A decline also goes to the caller.

An open app now asks for incoming calls every 20 seconds (4,320 requests a day).

- Wherever the server sends a ring or cancel push today, it also sends a new `calls` frame with no details to that person's open sockets. The app then fetches the contact list once, as it does now. That keeps one source for who is calling.
- The app sets its own timer for when the ring runs out, and refreshes when it connects, returns to the screen or comes back online.
- While connected, the regular check drops to every 5 minutes (288 a day). While disconnected, it stays at 20 seconds.
- Only the tab holding the connection gets the frame. It tells the others.
- People with chat turned off have no socket and keep the 20-second check. That goes away in stage 5.
- A connection can be dead for up to a minute before the app notices, and a ring lasts 45 seconds. The existing push notification stays as the safety net, so don't remove it.
- **Done when:** ring, accept, decline and hang-up reach an open app within 2 seconds, each call rings once, two tabs agree, and requests over a fixed idle hour are counted before and after.

### 4.5 Message notifications

Status: the website part is deployed (build `9cb63f4c0502d8fb`, 2026-12-13). Android 0.1.9 is published. Peter tested it on a phone the same day: notified while swiped away and in the background, nothing while on screen or for edits and deletes, and calls still ring. A phone that was off all night is not tested yet.

Added while building:

- If the app seems to be on screen but doesn't confirm a message within 10 seconds, the server notifies after all. Otherwise a connection that had just died would have hidden the message.
- A notification that arrives after the message was read is dropped.
- Firebase refuses some field names, such as `from`, so the contact code is sent as `sender`. The server no longer forgets a phone just because Firebase refused a message.
- During a call in the small window, the app counts as on screen, so there are no message notifications.

**When to notify.** An open connection doesn't mean someone is looking: Android can freeze a hidden app while its connection stays up. So the app sends a new `visible` frame when it is shown or hidden. The server notifies unless a visible app has answered in the last 70 seconds. Cloudflare records [the last automatic reply](https://developers.cloudflare.com/durable-objects/api/state/#getwebsocketautoresponsetimestamp), so checking costs nothing.

**What it says.** "New message from Ana", using the name that person saved. The text can't be shown. One notification per contact, updated rather than stacked, in its own Android channel so it can be silenced separately from calls. Opening the conversation clears it.

**Edits and deletes.** They are encrypted, so the server can't tell them from new messages and would announce "New message" for a fixed typo. The app should mark them `quiet` when sending. This tells the server that a message is an edit or a delete, but not what it says. It needs Peter's agreement because it changes what the server can see.

**What changes**

- **Server:** `messages.js` asks `ContactService` to push after storing a message. `fcm.js` takes a lifetime per message: 45 seconds for calls, 28 days for chat ([the most Firebase allows](https://firebase.google.com/docs/reference/fcm/rest/v1/projects.messages)). Don't use collapse keys. Firebase [keeps only four per phone](https://firebase.google.com/docs/cloud-messaging/customize-messages/collapsible-message-types), which could drop a fifth contact.
- **Who gets them:** a device registers for message notifications separately from calls. Older apps and people with chat turned off are never sent any.
- **Android:** `ChatLinguaMessagingService` handles a `message` type, and tapping opens that contact's conversation. Ask for notification permission when chat is turned on.
- **Browsers:** `sw.js` shows the same notification. Tapping uses the open tab, or opens one with the contact code after `#`, which isn't sent to the server.

**Limits:** the second tick still appears only when the app is opened, because the key lives in the web page. An app stopped with "Force stop" in Android settings is expected to get nothing until it is opened again.

- **Done when:** a phone with the app swiped away is notified within a few seconds, tapping opens the right chat, nothing appears while the app is on screen, an edit makes no notification, and a phone that was off all night is notified when it comes back.

### Decisions (approved by Peter, 2026-12-12)

1. **Two Android releases,** 0.1.7 for storage, Back and 30-day history, then 0.1.9 for notifications. Recommended.
2. **Mark edits and deletes as quiet,** so they don't notify. The server learns that a message is an edit or a delete. Recommended.
3. **Count the 30 days from when a message arrived on the device,** and never delete unread ones. Recommended.
4. **Install the Android emulator on this PC** for the storage tests. It is a large download from Google. Recommended, because testing on a real phone could delete its chats.

## Keeping later protection possible

These choices cost little now and avoid a rebuild:

- **Profile and device are separate** from the start. This allows sign-in, several devices and replacing a lost phone.
- **Messages carry a version number**, so stronger encryption can be added without breaking old chats.
- **Contacts-only messaging and limits** are the base for blocking and reporting.
- **History is stored on the device** in one place, so an encrypted backup can be added.

| Protection | Add later? |
|---|---|
| Sign-in and account recovery | Yes |
| Encrypted backup, new-phone transfer | Yes, but history lost before then can't be recovered |
| Blocking, reporting, stricter limits | Yes |
| Stronger, Signal-style encryption | Yes |
| Basic encryption | Possible, but messages sent before it would have been readable on the server. Build it now |
| Outside security review | Yes. Do this before any public launch |

## Peter's decisions

1. Only mutual contacts can exchange messages. Each person must save the other.
2. Keep 30 days of saved conversation history on each device. The server already expires undelivered messages after 30 days. Local history pruning is planned in 4.3.
3. Translate in the browser when it supports the language pair. Fall back to the server only where browser translation is unsupported and the person has enabled online translation for saved chats. That setting defaults to off. The Android app uses on-device ML Kit.

## Cost

This should stay on Cloudflare's free plan for a few people. Free limits are 100,000 Durable Object requests a day and 5 GB of storage, and text messages are tiny. If a daily limit is reached, requests fail until it resets, which is why problem 2 above matters.

Sources: [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing), [Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits)

### Android WebView translation support

ChatLingua embeds Android WebView. Chrome's JavaScript Translator API excludes this embedding, even on phones where standalone Chrome or Chrome Custom Tabs support it. The Android app uses its native bridge to ML Kit, downloads the required language models, and translates on the device. Offline English–Spanish translation after the initial download still needs a physical-phone test. [Chrome Translator API support](https://developer.chrome.com/docs/ai/translator-api) · [ML Kit translation on Android](https://developers.google.com/ml-kit/language/translation/android)
