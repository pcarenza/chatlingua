# Codex handoff: ChatLingua design work

You're taking over **visual and UX design** for ChatLingua. Another agent handles features and the backend. Keep your changes to look, layout and interaction polish unless I ask for more.

## What the app is

ChatLingua is a video call for exactly two people who speak different languages. Each person speaks their own language. The other person reads live captions, translated on their own device, and there's a chat that translates itself. It runs as:

- **A website:** https://chatlingua.pcarenza.workers.dev, a Cloudflare Worker. Desktop Chrome is the main browser.
- **An Android app:** a WebView shell in `android/`. It loads that same live site, so frontend changes reach Android without a new APK.

## Files you'll work in

| File | What it is |
| --- | --- |
| `index.html` | All markup. One page. The home and in-call states are the same DOM. |
| `style.css` | All styles (about 195 lines). The dark theme uses `--muted`, `--line` and `--accent` (#80e6cb) on `:root`. |
| `app.js` | All frontend behaviour (about 1,700 lines). Read only the parts you need. |
| `i18n.js` | Every visible string, one per line, in this order: `English\|Spanish\|French\|Portuguese`. |
| `build-site.js` | Bundles the static files into `dist/server/index.js` for the Worker. |

Leave these alone: `worker.js`, `cloudflare-worker.js`, `contacts.js`, `webpush.js`, `fcm.js`, `sw.js`, `ringer.js` and everything in `android/`.

## How the UI is put together

- **The `in-call` class on `<body>`:** it switches the page between the home layout and the full-window call layout. The rules for the call layout start at the `/* In-call full-window layout */` comment in `style.css`.
- **The stage:** it holds `#remote`, the partner's video, and `#self`, your own small picture-in-picture (PIP).
  - **Swapping:** tapping the PIP swaps the two videos, so `#remote` can carry the `.pip` class too.
  - **Moving:** you drag the PIP, and it snaps to the nearest corner.
  - **Resizing:** `#pip-handle` resizes it.
  - **Fill and Fit:** double-tapping the big video switches between Fill and Fit.
- **Overlays on the video:** live captions appear in `#overlay`, and chat bubbles appear in `#chat-previews` while chat is closed.
- **The button bar (`.controls`):** Mic, Camera, Flip, Speaker, Captions, Chat, Add contact, Settings, Full screen and Leave.
  - **Flip** shows on phones only.
  - **Chat** has a red unread badge, `#chat-badge`.
  - **Phone labels:** under 760px wide, the labels are visually hidden and only the icons show.
  - **Icons:** they're inline SVG, injected by `icon()` in `app.js`.
- **Pop-in panels:**
  - **Chat** is `#chat-panel`.
  - **Settings** is the `#sidebar` slide-over. It holds Contacts, Caption languages, Devices and the Live captions history.
- **The contact panel:** `#contact-exchange` floats above the button bar during a call.
- **Invites:** the invite QR code, the short code, and the scanner dialog `#scan-dialog`.

## Hard constraints

1. **Content Security Policy is `default-src 'self'`.** No web fonts, CDNs, external images or inline scripts. Fonts stay system fonts. Any new asset has to be a local file, and you must add it to the `files` list in `build-site.js` **and** to the matching list in `server.js`.
2. **Every visible string goes through `t()`.** Add each new string to `i18n.js` with Spanish, French and Portuguese translations. The interface supports all four languages, and labels can be about 40% longer in Spanish and Portuguese, so test with long labels.
3. **It must work in the Android WebView and on touch screens.** Check tap targets of at least 44px and that `touch-action` still works. A rule like `#remote { touch-action: manipulation }` once broke dragging the swapped PIP, and `.stage #remote.pip { touch-action: none; }` fixed it. Keep that kind of specificity in mind.
4. **Don't change element IDs or the DOM structure that `app.js` depends on** without updating `app.js` in the same change. Ask first if a restyle needs structural changes.
5. **Stay accessible.** Keep the `aria-*` attributes and `role`s, the visible focus outlines and good contrast on the dark theme. Respect `prefers-reduced-motion` for any new animation.
6. **No new dependencies or build tools.** The project is plain HTML, CSS and JS with no framework.

## Run it locally

```powershell
npm run build:worker
```
```powershell
npm run dev:cloudflare
```

Then open the URL that Wrangler prints. Camera and microphone need localhost or HTTPS. To see a call, open the site in two browser windows. Create a room in one window and join it from the other with **Join with invite**. Turn your volume down or tap **Speaker** to avoid feedback. Check:

- the narrow phone layout, at 375px wide;
- the desktop layout;
- the app with the interface set to Spanish or Portuguese, from the top-bar menu.

## Shipping

- **Ask me first.** Don't commit, push or deploy without asking. I'll say "ship it".
- **Deploy:** run `npm run deploy:cloudflare`. Workers stay on the free plan. Never print or log secrets.
- **Commits:** keep them small, one design change each, and describe the visible change in the message.

## What I'd like from you first

Look over the current home screen, call screen, chat panel and settings slide-over at both phone and desktop widths. Then propose a short list of design improvements, ranked by impact, before you change anything. The illustrated user guides in Claude Docs describe the current UI, so tell me if anything you change would make them out of date.
