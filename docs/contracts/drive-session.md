# Drive session

The lifetime of a Google grant and the connection attempt that produces it.
Code: [`composables/driveSession.ts`](../../src/composables/driveSession.ts), with sign-in in
[`googleAuth.ts`](../../src/lib/drive/googleAuth.ts). Folder discovery inside a
session is the [Drive Workspace](drive-workspace.md) contract.

#10's last two bugs came from a review suggestion that split one lifetime into
two without a written contract.

## Two lifetimes

- **The active grant** is the access token in use. It owns the visible
  workspace and an expiry timer. Only one grant is active.
- **The pending attempt** is a click on **Google Drive**, **Reconnect**, a Drive tile or
  **Switch account**, or an ordinary click that [renews](#renewing) an expired connection, that has not finished: first the account chooser, then discovery.

While the user chooses another account, the active grant stays alive and its
workspace stays on screen. When the attempt's grant arrives, the old grant
ends, and the attempt's grant becomes the active grant while discovery runs.
Each lifetime has its own `AbortController`. Every asynchronous result is
checked against its controller before it is applied, so a late result from a
superseded attempt changes nothing.

## Desired behaviour

- **Starting an attempt** abandons any earlier attempt. An earlier attempt that
  already holds the active grant (it is discovering) ends that grant too.
- **The account chooser** opens inside the click. If Google's script is not
  loaded yet, the app loads it and asks for another click. It never opens a
  popup after waiting.
- **A grant arrives**: the previous grant ends, and a timer is set from `expires_in`.
- **Discovery succeeds**: the workspace is shown, unless the attempt was
  superseded.
- **The attempt fails** (access denied, Drive error): an error [message](messages.md)
  says so. A Google window that was closed or blocked is not an error, so that message
  is neutral. A grant from this attempt ends. The previous grant
  survives if the attempt failed before its grant arrived.
- **Cancel** abandons the pending attempt and clears its messages. The active
  grant survives, unless it belongs to the cancelled attempt.
- **Disconnect** ends both lifetimes and all messages about the account.
- **The account has a lifetime of its own**, `accountSignal`. It goes on after an expiry and a reconnect, and ends with Disconnect
  or another account. [Messages about its files](messages.md#accounts) end with it.
- **The active grant expires**. Its timer ends it, and so does Google rejecting the token,
  or the page returning to the screen after its time, because timers stand still while a
  computer sleeps. Then:
  - while its own discovery runs, the attempt is cancelled;
  - while another attempt is choosing, that attempt continues;
  - with no attempt, messages from earlier attempts are cleared.

  An expiry happens several times a day, so there is no message about it. The
  [lapsed workspace](#without-a-connection) shows it.

## Without a connection

`lapsed` holds the account this tab belongs to while it has no workspace
([#37](https://github.com/alexfeigin/dance-breakdown/issues/37)). That is the account this tab
showed last or, before it shows one, the one the browser remembered when the page loaded.
A [switch in another tab](#other-tabs) replaces it with the new account.

- **What stays.** The Google Drive section, its folder, tab and tiles, with the account's email and
  **Reconnect**. After an expiry it is the ended workspace itself, so nothing on
  screen moves. After a reload it is built from the
  [remembered view](drive-workspace.md#remembered-across-reloads), again after every
  further reload. If there is no remembered view, the email and **Reconnect** show alone.
- **It can't act.** The signal of a lapsed workspace has ended, so its requests reject, and
  its writer stores nothing. It is never put in `workspace`, which means "connected".
  What needs Drive is disabled. Folders visited before can still be browsed.
- **Reconnect** suggests the account to Google, without the chooser. **Switch account** always shows
  the chooser. The same account returns to the folder and tab on screen.
- **Clicking a tile** opens Google's window from that click, and then the Breakdown, which
  [checks access again](drive-documents.md#opening). The tile stays if the window is closed or
  blocked, or on **Cancel**. Nothing moves meanwhile: **Cancel** takes the place of
  **Reconnect**. Only the tile clicked last opens, only if the user is still on
  the page, and only for the account the tile belongs to.
- **A different account** replaces everything. Nothing of the first account stays or opens.
- **A new workspace or Disconnect** removes it. Without a remembered account, the page offers
  **Google Drive**, which shows the chooser.
- **An open Drive Breakdown** [stays, and can be edited](drive-documents.md#autosave-and-recovery). It says that changes are only on this device
  and has the same **Reconnect**. After a reload it says so too, but shows its content only once Drive confirms access.

## Renewing

An expired connection comes back while the user works ([#100](https://github.com/alexfeigin/dance-breakdown/issues/100)). `renew` in
[`driveSession.ts`](../../src/composables/driveSession.ts) does it, called by [`App.vue`](../../src/App.vue) for clicks.

- **Any click on the page can do it**, if something needs Drive: an open Drive Breakdown, edits that wait or unfinished work. Google's window opens for a moment
  and closes by itself. Typing doesn't, because the window could take the keys. **Reconnect** stays for the rest.
- **In the last 5 minutes before the expiry** a click replaces the token of the living connection. Nothing on screen notices. If that fails, also because Google answered for another account, nothing is said and the connection goes on until it expires.
- **One attempt per expiry.** After Google's window was opened, by a click or a button, only a button opens it again until there is a connection, however it ended. One that failed while the
  connection still worked doesn't count after the expiry.
- **Never another account.** The account of a new token is checked before anything is replaced. If it is a different one, its token is dropped. After an expiry a message says so.
- **Never after Disconnect**, in any tab. A renewal that began before a Disconnect or a switch in another tab stores nothing.
- **What another tab got** for the same account is used without a window.

## Remembered connection

[ADR 0002](../adr/0002-remember-the-drive-connection.md) keeps the active grant
across reloads, new tabs and browser restarts. The owner of what is stored is
[`rememberedGrant.ts`](../../src/lib/drive/rememberedGrant.ts); only the session
calls it.

- **Discovery succeeds**: the token, its expiry, the account and its email are
  remembered. Nothing is written before that, so a superseded or cancelled
  attempt never reaches storage.
- **A page loads**: a token with more than a minute left starts a restore
  attempt with no popup. It follows the same rules as any attempt, so
  **Switch account** or **Cancel** during it behave as above. A token past
  that point is forgotten.
- **The grant ends** (expiry, a newer grant, a failed or cancelled discovery,
  a rejected restore): the token is forgotten, unless another tab has
  stored a newer one by then, or this tab was only [following another tab](#other-tabs). The account's ID is kept to find its
  remembered view, and its email as a hint for **Reconnect**.
- **Disconnect** forgets the token, the account and the hint. It also attempts to remove
  [unused cached Videos](drive-documents.md#reusing-a-drive-video).
- Storage that cannot be read or written only means the session is not
  remembered. Sign-in still works.

## Other tabs

Tabs share the remembered connection, and each has its own two lifetimes. A tab hears that another
one changed what is remembered through the browser's `storage` event, and looks again when it returns
to the screen, in case it was suspended ([#23](https://github.com/alexfeigin/dance-breakdown/issues/23)).

- **Disconnect** in one tab ends both lifetimes, all messages and the lapsed account in every other
  tab, as it does in its own. Each tab then also wipes the remembered views and unused cached Videos,
  because the first one can't reach what another was still writing or playing. A tab that hears of
  it late wipes nothing if a newer connection is remembered by then.
- **A different account** connected in one tab replaces the one in every tab that has an account,
  connected or not. The old grant and any pending attempt end, and the tab connects with the
  remembered token, without a popup. If that fails, it shows the new account
  [without a connection](#without-a-connection), never the old one. A failure or **Cancel** there keeps
  the token remembered, because it is the other tab's. Only a token that Google rejects is forgotten.
- **The same account** changes nothing in other tabs, whether its token expired, was rejected or was
  renewed. Each tab keeps its own grant, or its own **Reconnect**, until a click there [takes the newer token](#renewing).
- **A tab without an account** doesn't take one that another tab connects. A reload does.
- **An attempt that began before a switch** elsewhere doesn't undo it. The tab follows to the new account.
- **An attempt that began before a Disconnect** elsewhere can't bring a session back. Right before
  remembering its grant, it checks that what was remembered is still there. If both happen in the same
  moment, the tab forgets its grant when it hears of the Disconnect.
- **A remembered token is never stored again over another one**, so a tab that is still
  loading can't undo a switch, and tabs that follow a switch don't answer each other.
- **Unsaved edits** in the other tab are kept as they are for a Disconnect or switch in
  [that tab itself](drive-documents.md#autosave-and-recovery). Edits that browser storage refused are
  only in that tab, and it says so and asks to keep it open.

**What the user sees** is the whole state. A stale message beside the right one
is a bug, so the session's [message](messages.md) goes when its state does. Errors add "You can still work locally".
"Click again" is no error.

## Current limitations

- The token is kept in `localStorage` until it expires (see ADR 0002 for the
  risk). It lasts about an hour, and the browser token flow has no refresh
  token, so a [renewal](#renewing) still needs a click.
- [Other tabs](#other-tabs) can't hear of a change that browser storage refused. Without storage each
  tab is on its own.
- The rules live in nine variables (`attempt`, `active`, `grant`, `spent`, `extending`, `connecting`,
  `lapsed`, `failure`, `info`). An explicit state model was suggested in
  review and deferred.
- A connected workspace holds its Drive client and the active grant's signal.
  [Document operations](drive-documents.md) also observe their own cancellation
  signal for UI updates and Video playback. The shared
  [JSON cache](drive-workspace.md#drive-cards) belongs to the grant. Replacing
  the grant aborts both discovery and transfers. The cache of an ended grant can only be read.
- The grant also holds the library's shared Breakdowns, known documents, Recent list and last
  folder path, written only by `Workspace` methods. Google Picker receives the
  access token. It is dismissed when the grant ends.
- The popup timing is verified only in desktop Chrome. Live mobile Safari is a
  manual check.

## Tests

[Connect, expire, switch account and Disconnect](../testing.md#connect-expire-switch-account-and-disconnect), [Several tabs and conflicts](../testing.md#several-tabs-and-conflicts).
