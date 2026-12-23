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
- **The pending attempt** is a click on **Open from Google Drive** or **Switch
  account** that has not finished: first the account chooser, then discovery.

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
- **A grant arrives**: the previous grant ends, the expired flag clears, and a
  timer is set from `expires_in`.
- **Discovery succeeds**: the workspace is shown, unless the attempt was
  superseded.
- **The attempt fails** (chooser closed, access denied, Drive error): the
  message is shown. A grant from this attempt ends. The previous grant
  survives if the attempt failed before its grant arrived.
- **Cancel** abandons the pending attempt and clears its messages. The active
  grant survives, unless it belongs to the cancelled attempt. An expiry that
  already happened stays visible.
- **Disconnect** ends both lifetimes and all messages.
- **Without a workspace**, the [Recent list](drive-workspace.md#recent)
  stays on screen (`lapsed`), if it has items. It belongs to the account this tab showed last or,
  before it shows one, the one remembered when the page loaded. With neither, nothing shows and
  sign-in opens the chooser, even if another tab has connected since. Otherwise connecting asks
  Google for that account.
  A new workspace or Disconnect removes it.
- **The active grant expires**:
  - while its own discovery runs: the attempt is cancelled;
  - while another attempt is choosing: the workspace disappears and the attempt
    continues. Cancelling or failing it then shows the expiry, followed by the
    failure if there is one;
  - with no attempt: the workspace disappears and only the expiry message
    shows. Messages from earlier attempts are cleared.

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
  that point is forgotten and the expiry message shows.
- **The grant ends** (expiry, a newer grant, a failed or cancelled discovery,
  a rejected restore): the token is forgotten. The account's ID is kept to find its
  remembered Recent list, and its email as a hint. **Open from Google Drive** then asks Google for that account
  without the chooser. **Switch account** always shows the chooser.
- **Disconnect** forgets the token, the account and the hint. It also attempts to remove
  [unused cached videos](drive-documents.md#reusing-a-drive-video).
- Storage that cannot be read or written only means the session is not
  remembered. Sign-in still works.

**What the user sees** is the whole state. A stale message beside the right one
is a bug. Errors appear as an alert, followed by "You can still work locally".
"Click again" appears as a status message, not an alert.

## Current limitations

- The token is kept in `localStorage` until it expires (see ADR 0002 for the
  risk). It lasts about an hour, and the browser token flow has no refresh
  token, so a reconnect after that still needs one click.
- Each tab has its own session after loading. A Disconnect or account switch
  in one tab reaches other open tabs only when they reload.
- The rules live in six variables (`attempt`, `active`, `connecting`,
  `expired`, `failure`, `info`). An explicit state model was suggested in
  review and deferred. Consider it before #4 adds document operations to the
  session.
- A connected workspace holds its Drive client and the active grant's signal.
  [Document operations](drive-documents.md) also observe their own cancellation
  signal for UI updates and video playback. The shared
  [JSON cache](drive-workspace.md#drive-cards) belongs to the grant. Replacing
  the grant aborts both discovery and transfers and clears the cache.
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
tests restoring and forgetting the remembered connection, and
[`e2e/drive.spec.ts`](../../e2e/drive.spec.ts) tests it in the browser. Test
names describe the scenario, so search them for words such as `expiry`,
`cancel` or `late`.
