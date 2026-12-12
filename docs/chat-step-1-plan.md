# Step 1 plan: chat that works without a call

Status: stages 1 and 2 are built and tested locally, not deployed. Stage 3 is in progress. Stages 4 and 5 are not started. Written 2026-12-12.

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

- `sw.js`, `fcm.js` and `ChatLinguaMessagingService.java` only understand calls today. All three need a message type.
- FCM messages currently expire after 45 seconds, which is right for ringing but would lose chat notifications. Chat needs a longer lifetime.
- This needs a new Android app, 0.1.7. Older apps can still use chat while open but won't get message notifications.

## Problems to fix along the way

1. **Contact identity renewal.** Stage 1 implemented a rolling one-year cookie on authenticated contact-list reads. Verify that a returning browser retains the same contact code across its original expiry date.
2. **Idle call checks.** Each signed-in visible idle tab checks every 20 seconds (4,320 contact reads per day, previously 17,280). Hidden tabs use 30 seconds (2,880 per day, previously 5,760) and refresh on return. Six continuously visible idle tabs account for 25,920 daily polls before startup, resumes and other traffic. Incoming rings last 45 seconds.
3. **Local testing has no contacts.** `npm start` doesn't include them, so this must be tested with `npm run dev:cloudflare`.

## Build order

Each stage can be tested alone. Chat stays behind a hidden setting until stage 5.

| Stage | Work | Done when | Size |
|---|---|---|---|
| 1. Delivery | `messages.js`, WebSocket, limits, cookie renewal | Automated tests pass for offline delivery, retries, duplicates, expiry and non-contacts | 1 session |
| 2. Encryption and history | `chat-crypto.js`, `chat-store.js`, `chat-sync.js` | Messages survive a reload, altered messages are rejected, and the server database holds no readable text | 1 session |
| 3. Conversation screen | `conversations.js`, Message button, unread counts, ticks, translation, four languages | Two browser profiles can chat with one of them offline | 1–2 sessions |
| 4. Notifications | Push changes, Android 0.1.7, ringing over the WebSocket | A closed phone is notified, and tapping opens the right chat | 1 session |
| 5. Real use | Two-phone test, fixes, turn it on | A few days of use with no lost or repeated messages | 1 session |

Afterwards, calls with a saved contact can use the same conversation, so call chat is kept too.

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
2. Keep 30 days of saved conversation history on each device. The server already expires undelivered messages after 30 days. Local history pruning is still outstanding.
3. Translate in the browser when it supports the language pair. Fall back to the server only where browser translation is unsupported and the person has enabled online translation for saved chats. That setting defaults to off. The Android app uses on-device ML Kit.

## Cost

This should stay on Cloudflare's free plan for a few people. Free limits are 100,000 Durable Object requests a day and 5 GB of storage, and text messages are tiny. If a daily limit is reached, requests fail until it resets, which is why problem 2 above matters.

Sources: [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing), [Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits)

### Android WebView translation support

ChatLingua embeds Android WebView. Chrome's JavaScript Translator API excludes this embedding, even on phones where standalone Chrome or Chrome Custom Tabs support it. The Android app uses its native bridge to ML Kit, downloads the required language models, and translates on the device. Offline English–Spanish translation after the initial download still needs a physical-phone test. [Chrome Translator API support](https://developer.chrome.com/docs/ai/translator-api) · [ML Kit translation on Android](https://developers.google.com/ml-kit/language/translation/android)
