# Drive session

The lifetime of a Google grant and the connection attempt that produces it.
Code: [`composables/drive.ts`](../../src/composables/drive.ts), with sign-in in
[`googleAuth.ts`](../../src/lib/googleAuth.ts). Folder discovery inside a
session is the [Drive Workspace](drive-workspace.md) contract.

#10's last two bugs came from a review suggestion that split one lifetime into
two without a written contract.

## Two lifetimes

- **The active grant** is the access token in use. It owns the visible
  workspace and an expiry timer. Only one grant is active.
- **The pending attempt** is a click on **Google Drive**, **Reconnect**, a Drive tile or
  **Switch account** that has not finished: first the account chooser, then discovery.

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
- **The attempt fails** (access denied, Drive error): the message is shown as an
  alert. A Google window that was closed or blocked is not an error, so that message
  is a neutral status. A grant from this attempt ends. The previous grant
  survives if the attempt failed before its grant arrived.
- **Cancel** abandons the pending attempt and clears its messages. The active
  grant survives, unless it belongs to the cancelled attempt.
- **Disconnect** ends both lifetimes and all messages.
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
  **Reconnect**, and messages float over the page. Only the tile clicked last opens, only if the user is still on
  the page, and only for the account the tile belongs to.
- **A different account** replaces everything. Nothing of the first account stays or opens.
- **A new workspace or Disconnect** removes it. Without a remembered account, the page offers
  **Google Drive**, which shows the chooser.
- **An open Drive Breakdown** [hides its content](drive-documents.md#autosave-and-recovery), says
  where its unsaved edits are, also after a reload, and has the same **Reconnect**.

## Remembered connection

[ADR 0002](../adr/0002-remember-the-drive-connection.md) keeps the active grant
across reloads, new tabs and browser restarts. The owner of what is stored is
[`rememberedGrant.ts`](../../src/lib/rememberedGrant.ts); only the session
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
  [unused cached videos](drive-documents.md#reusing-a-drive-video).
- Storage that cannot be read or written only means the session is not
  remembered. Sign-in still works.

## Other tabs

Tabs share the remembered connection, and each has its own two lifetimes. A tab hears that another
one changed what is remembered through the browser's `storage` event, and looks again when it returns
to the screen, in case it was suspended ([#23](https://github.com/alexfeigin/dance-breakdown/issues/23)).

- **Disconnect** in one tab ends both lifetimes, all messages and the lapsed account in every other
  tab, as it does in its own. Each tab then also wipes the remembered views and unused cached videos,
  because the first one can't reach what another was still writing or playing. A tab that hears of
  it late wipes nothing if a newer connection is remembered by then.
- **A different account** connected in one tab replaces the one in every tab that has an account,
  connected or not. The old grant and any pending attempt end, and the tab connects with the
  remembered token, without a popup. If that fails, it shows the new account
  [without a connection](#without-a-connection), never the old one. A failure or **Cancel** there keeps
  the token remembered, because it is the other tab's. Only a token that Google rejects is forgotten.
- **The same account** changes nothing in other tabs, whether its token expired, was rejected or was
  renewed. Each tab keeps its own grant, or its own **Reconnect**.
- **A tab without an account** doesn't take one that another tab connects. A reload does.
- **An attempt that began before a Disconnect** elsewhere can't bring a session back. Right before
  remembering its grant, it checks that what was remembered is still there. If both happen in the same
  moment, the tab forgets its grant when it hears of the Disconnect.
- **A remembered token is never stored again over another one**, so a tab that is still
  loading can't undo a switch, and tabs that follow a switch don't answer each other.
- **Unsaved edits** in the other tab are kept as they are for a Disconnect or switch in
  [that tab itself](drive-documents.md#autosave-and-recovery). Edits that browser storage refused are
  only in that tab, and it says so and asks to keep it open.

**What the user sees** is the whole state. A stale message beside the right one
is a bug. Errors appear as an alert, followed by "You can still work locally".
"Click again" appears as a status message, not an alert.

## Current limitations

- The token is kept in `localStorage` until it expires (see ADR 0002 for the
  risk). It lasts about an hour, and the browser token flow has no refresh
  token, so a reconnect after that still needs one click.
- [Other tabs](#other-tabs) can't hear of a change that browser storage refused. Without storage each
  tab is on its own.
- The rules live in six variables (`attempt`, `active`, `connecting`,
  `lapsed`, `failure`, `info`). An explicit state model was suggested in
  review and deferred. Consider it before #4 adds document operations to the
  session.
- A connected workspace holds its Drive client and the active grant's signal.
  [Document operations](drive-documents.md) also observe their own cancellation
  signal for UI updates and video playback. The shared
  [JSON cache](drive-workspace.md#drive-cards) belongs to the grant. Replacing
  the grant aborts both discovery and transfers. The cache of an ended grant can only be read.
- The grant also holds the library's shared Breakdowns, known documents, Recent list and last
  folder path, written only by `Workspace` methods. Google Picker receives the
  access token. It is dismissed when the grant ends, which
  [`googlePicker.test.ts`](../../src/lib/__tests__/googlePicker.test.ts) covers.
- The popup timing is verified only in desktop Chrome. Live mobile Safari is a
  manual check.

## Tests

[`drive.test.ts`](../../src/lib/__tests__/drive.test.ts) tests the session
through `createDriveSession` and sign-in through `authorize`,
[`rememberedSession.test.ts`](../../src/lib/__tests__/rememberedSession.test.ts)
tests restoring and forgetting the remembered connection,
[`otherTabs.test.ts`](../../src/lib/__tests__/otherTabs.test.ts) and
[`e2e/sessions.spec.ts`](../../e2e/sessions.spec.ts) test what reaches other tabs,
[`e2e/expired.spec.ts`](../../e2e/expired.spec.ts) tests what stays without a connection, and
[`e2e/drive.spec.ts`](../../e2e/drive.spec.ts) tests it in the browser. Test
names describe the scenario, so search them for words such as `expiry`,
`cancel` or `late`.
