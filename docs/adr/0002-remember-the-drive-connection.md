# Remember the Drive connection in the browser

A Drive login should survive a reload and a browser restart. Losing it on every refresh made the app hard to use and hard to debug ([#21](https://github.com/alexfeigin/dance-breakdown/issues/21)). The app is a static site with no backend, so Google's browser token flow is the only one available. It issues an access token that lasts about an hour and no refresh token. We keep that token, its expiry, the account ID and the account's email in `localStorage`, and reuse it on load without a popup until it expires. After that we keep only the account ID and the email. The email lets a single click ask Google for the same account without showing the chooser. The ID finds that account's remembered view, described next, which stays on screen until the user reconnects or disconnects ([#37](https://github.com/alexfeigin/dance-breakdown/issues/37)).

A refresh should also change nothing on screen. We keep each account's last Breakdowns listing and its confirmed document previews in a separate IndexedDB database, and show them as soon as a remembered token restores the grant. Drive then revalidates them in the background.

## Consequences

The token sits in the page's storage until it expires. A script that runs in this origin, for example through a cross-site scripting bug or a malicious extension, can read it and act on the user's Drive for up to an hour. The `drive.file` scope limits that to the files this app created or the user opened with it. Content Security Policy and dependency hygiene matter more than they did when the token lived only in memory. Disconnect removes the token, the account ID and the email, and a token that is rejected or past its expiry is forgotten.

Breakdown contents now also rest in the browser: the user's own documents and shared ones opened through Picker, for every account used on this device, until Disconnect. Anyone with access to the browser profile can read them without signing in, and the tiles stay visible on the page after the connection expires. A tile can be out of date, or show a document the user has since lost access to, until the next connection. The owner accepted that, because opening a document always checks access again. Disconnect wipes all of it.

A reconnect after expiry still needs a click, because browsers block popups that a click did not open. Silent renewal would need a backend holding refresh tokens, and that is out of scope for the MVP. Each tab keeps its own session once loaded, so a Disconnect in one tab reaches other tabs only when they reload.
