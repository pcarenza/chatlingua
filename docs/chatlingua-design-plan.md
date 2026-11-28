# ChatLingua redesign plan

Use the dark production profile in [the design system](../design-system/chatlingua/MASTER.md). The central design element is a small, explicitly labeled bilingual caption example. It shows what a first call delivers while leaving the primary actions clear.

| State | Desktop layout | Phone layout |
| --- | --- | --- |
| Home and invite | Call setup on the left, contacts and settings on the right | Call setup first, utilities below |
| Waiting and QR scanner | Center invite details or the scanner while keeping codes large | Fit the scanner and manual entry to the available height |
| In call | Full-window video, caption strip, compact control dock | Full-window video, touch-sized dock that can wrap |
| Chat and settings | Readable right-side surfaces with separate headers | Scrollable sheets with easy-to-reach close controls |
| Contacts and alerts | Readable dates and names, visible primary action | Wrap actions and long labels rather than shrink text |

```text
Desktop                           Phone
Header     Language   Download    Header
Call title          App status    Call title / status
Call setup     |  Contacts        Call setup
Caption example|  Languages       Caption example
               |  Devices         Contacts and settings

In call: video, captions, dock    In call: same hierarchy
Chat/settings: side panel         Chat/settings: stacked sheet
```

Brief review. The translated-caption example replaces generic promotional imagery or decorative metrics. All visible copy uses the existing four-language catalog. Existing video, contact, invite and settings hooks remain in place. Example contacts, device names, and conversation messages belong to isolated screenshot fixtures. The only sample copy shown to real users is the clearly labeled caption example. Use local assets and system fonts, preserve narrow touch interactions, and inspect French and Portuguese for wrapping. No production deployment is included.
