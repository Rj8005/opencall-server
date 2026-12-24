# Launch placeholders still open

Operator name, address and support email are filled in (taken from the existing privacy, refund and AUP pages:
Rahul Jha, Bhagalpur, Bihar, India, support@opencall.space). `test/placeholders.test.js` fails if the old
`[LEGAL NAME]`, `[ADDRESS]`, `[SUPPORT EMAIL]` placeholders come back.

Remaining, all on the Android download page until the Android build exists:

| Where | Placeholder | Filled by |
|---|---|---|
| pwa/download.html:44 | `[VERSION]` | `/app/version.json` (`versionName`), replaced at runtime by pwa/download.js |
| pwa/download.html:45 | `[APK DOWNLOAD LINK]` | `/app/version.json` `url` (must be https) |
| pwa/download.html:47 | `[SHA-256 OF THE APK]` | `/app/version.json` `sha256` |
| pwa/download.html:51 | `[MIN ANDROID VERSION]` | edit by hand once the Android build exists (minSdk) |
| pwa/app/version.json:1 | `"url": ""`, `"sha256": ""` | release step for each APK |

Other open items (not bracket placeholders):
- "DRAFT for lawyer review" banners on privacy, terms, refund, aup, download, support and emergency pages.
- The address is city-level only (no street address) because that is all the existing pages state.
- Support form has no backend; it opens the visitor's email app (pwa/support.js).
