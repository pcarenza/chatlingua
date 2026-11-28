# ChatLingua design review

⚠️ DEGRADED: single-context (autonomous critique)

Impeccable critique used the project design context and a single-context assessment under the autonomous brief. The context launcher could not create its default Windows cache. The source detector ran from a task-specific cache.
 
| Priority | Evidence | Resolution |
| --- | --- | --- |
| High | An open chat sheet shares the caption overlay’s position. | Captions use the free video area on desktop and rise above the measured sheet on narrow screens. |
| Medium | The detector flagged the caption example’s side stripe. Caption history had another stripe. | Use full outlines with tinted surfaces. |
| Medium | Secondary labels and counts competed with forms and controls. | Standardize readable secondary type, tabular numerals, wrapping actions and touch-sized targets. |

The polish pass aligned button states and text rhythm and themed focus, selection and form carets. Sample contact records and messages are injected only by the isolated browser test.

Questions skipped: the user requested autonomous critique, fixes and polish.

## Web Interface Guidelines fixes

- index.html:11 — Added a keyboard skip link and protected the brand from browser translation.
- index.html:38 — Added keyboard resizing and a 44px hit area for the preview handle.
- app.js:344 — Added confirmation before removing a contact.
- app.js:700 — Made incoming chat previews native buttons.
- app.js:1292 — Made the settings drawer modal and restored focus on dismissal.
- style.css — Added safe-area spacing, contained sheet scrolling and deferred rendering of offscreen list rows.

## Responsive verification

Playwright used two isolated Chrome sessions with simulated video and multilingual sample contact and conversation data. Real room creation, joining, WebRTC connection, chat transport and hangup ran against the local application. Caption input and translation were simulated. The phone run used Portuguese. The desktop run used English.

The first captures showed an unnecessary third header row and an unevenly wrapped call dock on phones. The final layout puts the header actions together and uses a five-column dock. The screenshot archive contains home, QR scanner, waiting, active call, chat, settings and guest invite at 390px and 1440px.

The illustrated guides need new screenshots for those screens. The existing steps for joining a call, using chat and opening settings still apply.
