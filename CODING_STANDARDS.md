# Coding standards

These are the judgement calls a reviewer makes. Mechanical rules fail
`npm run verify` instead (lint, types, avoided glossary terms, links, the flow map). The
vocabulary is defined in [`GLOSSARY.md`](GLOSSARY.md) and settled decisions in
[`docs/adr/`](docs/adr/). Behaviour lives in [`docs/contracts/`](docs/contracts/).

## Domain consistency

Code, UI text and accessibility text all use the glossary's terms. For
example, a visible label, an `aria-label` and the function behind them all say
**Move Library**. Each concept has one name. A new concept goes into the
glossary before it spreads. When review finds a drifting term, the fix covers
every use in the same change: in #10, each rename revealed more uses, and
glossary drift took two passes.

## Side-effect ownership

Each kind of write has one owner:
- Local Breakdowns, Local Folders, the Move Library, this browser's Trash and the Pending Save: `localStore`, by the
  rules in `localRecords`, `localChoices` and `localTrash`. The app changes `localState`, and `store` has it saved
- drafts of Drive Breakdowns: `driveDraft`, called by `driveSync` while its tab holds
  the lease from `driveEditing`. `driveEdits` keeps both going when the page is left
- preferences: `settings`
- Drive Workspace folders and their cached IDs: `discoverWorkspace`
- new Drive Breakdowns from **Create** and **Duplicate**: `driveCreate`, called by `driveSync` for the first save and by `createInDrive` for a duplicate,
  which also stores the duplicate's draft
- folders created inside a library: `driveLibrary`, and those a private save needs: `driveFolders`
- what this browser remembers of unfinished work with Drive: `workStore`, written by `driveWork`
- moves within a library, and their Undo: `moving`, through `localFolders` or `driveMove`
- what goes to a trash: `deleting`, and what leaves it: `TrashView` and Undo, both through `store` or `driveTrash`
- the Google grant: the Drive session
- the grant's library state (shared Breakdowns, known documents, Recent
  and its view times in Drive, last path and root listing): the `Workspace` methods in `composables/driveWorkspace.ts`, `driveRecent.ts` and `driveShared.ts`
- the remembered Drive connection: `rememberedGrant`
- remembered Drive listings and previews: `driveViewCache`, written only
  through the document cache and the `Workspace` methods

Views and errors ask the owner to act. They don't write themselves. A
reviewer should be able to name the one place where a given write can happen.

## Error semantics

An error says what happened and what the user can do. Missing, denied,
expired, over quota and transient are different situations. A 404 from Drive
can mean lost access, so it is not proof that a file is gone. Only
`UserFacingError` messages reach the screen: `explain(cause) ?? 'what to say otherwise'`. A failed read never leads to a
write.

## Where code goes

A file has one job, and its name says which. Length isn't the measure: [`driveSync.ts`](src/composables/driveSync.ts) is long, but
all of it is the one state of an open Drive document. A second job is something that could change, or be read, without the first.

- **[`src/lib`](src/lib)** works without the app's state or screens, and lint keeps it so. `breakdown` is what a Breakdown is, `local` and
  `drive` are the two places it is kept, and `video` is about playing and cutting. What serves all of them is at the top.
- **`src/composables`** has state that the app shares, such as [`localState.ts`](src/composables/localState.ts), and what a component does. A page or
  component with several jobs gets a composable for each, as in [`DriveLibrary`](src/components/DriveLibrary.vue). Pass it what it needs from
  the page as an object of named members, like [`driveMoving.ts`](src/composables/driveMoving.ts).
- **A component with a mode that switches half of it off** is two components, like the library and
  [`DriveVideoFolder`](src/components/DriveVideoFolder.vue).

## Vue

Lint asks for `<script setup>`, typed props and events, `useTemplateRef` and more, and says what to do instead.

- **Data goes down, events go up.** A component never changes its props, also not inside an object. It says what should change, as
  [`SegmentCard`](src/components/SegmentCard.vue) does with `edit`, and the owner does it.
- **An element belongs to its component.** Others ask through `defineExpose` for something to happen, such as `show` in the same card.
- **Listeners:** `@event` in the template, otherwise VueUse's `useEventListener`, as in [`AppMessages`](src/components/AppMessages.vue).
  One gesture with several listeners ends them all with one `signal`, as in [`tileDrag.ts`](src/composables/tileDrag.ts).
- **VueUse** is there for what the browser makes tedious. Look there before writing such a composable, and import single functions.

## One home for a decision

What is easy to write again has one place. Lint finds some of the copies.

- **A copy of data:** `clone` in [`clone.ts`](src/lib/clone.ts).
- **A file for the user:** [`downloads.ts`](src/lib/breakdown/downloads.ts).
- **How something is called:** `accountName` in [`drive.ts`](src/lib/drive/drive.ts), `itemName` in [`driveLibrary.ts`](src/lib/drive/driveLibrary.ts).
- **Keeping the keyboard's place** when the focused thing goes: `catchFocus` in [`focus.ts`](src/composables/focus.ts).

## One style for controls

Shared styles live in [`styles.css`](src/styles.css). A component adds layout, not
another kind of button, tile or dialog.

- **Buttons:** plain, `primary` for the main action of a place, `quiet` beside those,
  with `danger-text` or `destructive` when something is removed. `icon-only` needs an
  `aria-label`, and `link` looks like one.
- **Nothing to show:** `empty-state`, with the next step if there is one.
- **No title, or a number of things:** [`wording.ts`](src/lib/wording.ts).
- **Menus:** [`DropMenu`](src/components/DropMenu.vue), which also handles the keyboard ([contract](docs/contracts/menus.md)). Every action has an icon. Lists of the user's own names have none.

## Telling the user something

What the user sees is in the [contract](docs/contracts/messages.md). Lint stops other ways.

- **Something happened:** `tell`, as in [`localVideos.ts`](src/composables/localVideos.ts). Its tone follows what
  happened, never the wording: `error` when it didn't work, `warning` when the user should know, `info` for an outcome.
  Say what the app does about a problem, or what was kept. An expired connection is none of these, because it happens every day.
- **It can be undone:** `offerUndo`, as in [`moving.ts`](src/composables/moving.ts).
- **It names a Drive file:** pass the Workspace's `accountSignal`, or its `signal` if a button needs the connection.
  Take both the name and the signal before waiting for anything. Afterwards, another account can be connected.
- **A problem that lasts**, such as a failed save: `tellWhile`, as in [`App.vue`](src/App.vue). It goes when the problem does.
- **Long work:** `during`, as in [`saveToDrive.ts`](src/composables/saveToDrive.ts).
- **It outlives its page**, so name what it is about: `about` in [`wording.ts`](src/lib/wording.ts).
- **A change that was sent to Drive** is told even if the user left the page: `trackWrites` in [`editLease.ts`](src/lib/drive/editLease.ts).
  A read that nobody waits for any more isn't.
- **Stopped by the user:** never an `error`. Say what may be left behind.
- **Saved or not:** [`SaveStatus`](src/components/SaveStatus.vue), beside what it is about.
- **One wrong field:** [`FieldProblem`](src/components/FieldProblem.vue), as in [`FolderForm`](src/components/FolderForm.vue).
- **A place without its content:** plain text there, with the next step, as in [`VideoPanel`](src/components/VideoPanel.vue).
- **A question:** `ask`. Any other dialog: [`AppDialog`](src/components/AppDialog.vue), as in [`SlugDialog`](src/components/SlugDialog.vue).

## The open Breakdown

A Breakdown works the same on this browser and in Drive. Where it is kept is the business of two components, and a third place would be a third one.

- **The screens** (editor, View mode, Cut mode and handout) use only `useOpenBreakdown`, declared in
  [`openBreakdown.ts`](src/composables/openBreakdown.ts). Lint stops them from importing what belongs to one place.
- **[`LocalView`](src/views/LocalView.vue) and [`DriveView`](src/views/DriveView.vue)** provide it. Something new that a screen needs
  is a member there, so the type check asks for it in both.
- **Never ask which place it is.** Ask what is possible, as with `canDelete` or `unavailable`. Buttons for one place go in the screen's slots.
- **A difference needs a reason**, and the [contract](docs/contracts/drive-documents.md#opening) says it.

## Asynchronous lifetimes

Each asynchronous result belongs to the lifetime that started it: an attempt,
a grant or a load. It is applied only if that lifetime is still current.

- **As long as the component:** `useLifetime` in [`lifetime.ts`](src/composables/lifetime.ts).
- **Whichever ends first:** `untilAny` in [`signals.ts`](src/lib/signals.ts), as in [`DriveLibrary`](src/components/DriveLibrary.vue).
- **Only the newest try counts:** `newestOnly` there, as in [`driveListRefresh.ts`](src/composables/driveListRefresh.ts).

Changing who owns a lifetime, or how long it lasts, is a contract change
(see [the bar](docs/agents/bar.md)), including when a reviewer suggests it.

## Something with states

What can be in one of several states, such as an edit, is a union of named states and one function that says what leads from each to the next:
[`editState.ts`](src/lib/breakdown/editState.ts). Its comment has the diagram.

- **What the screen needs is computed from the state**, as `dirty` and `failure` in [`driveSync.ts`](src/composables/driveSync.ts). Several flags can contradict each other.
- **The function has no effects.** Timers, storage and requests stay with the owner, which reports what happened.
- **Trying again** waits as long as [`retryDelay`](src/lib/retry.ts) says.

## Working with Drive

What the user can count on is in the [contract](docs/contracts/drive-documents.md#when-something-interrupts-drive-work).

- **One client:** [`driveClient.ts`](src/lib/drive/driveClient.ts). Lint stops requests from anywhere else. Its errors, in
  [`driveErrors.ts`](src/lib/drive/driveErrors.ts), say what an answer means. `isPassing` tells whether waiting helps.
- **Creating a private file:** `createOnce` in [`driveOnce.ts`](src/lib/drive/driveOnce.ts), as in [`driveSave.ts`](src/lib/drive/driveSave.ts). Its
  `keep` stores the claim where the next try finds it, also after a reload. If other rules apply to an earlier
  result, use its parts, `outcomeOf` and `createClaimed`, and say why, as in [`driveCreate.ts`](src/lib/drive/driveCreate.ts).
- **Creating a folder:** `createFolderOnce` in [`driveFolderOnce.ts`](src/lib/drive/driveFolderOnce.ts).
- **Work that takes long or several steps:** `carryOut` in [`driveWork.ts`](src/composables/driveWork.ts), as in
  [`copyToDrive.ts`](src/composables/copyToDrive.ts). A new kind is a type in [`workStore.ts`](src/lib/drive/workStore.ts) and an entry in
  [`unfinishedWork.ts`](src/composables/unfinishedWork.ts), which says how it goes on. Every step has to be safe to repeat.
- **Better not repeated:** `watchOver`, as in [`moving.ts`](src/composables/moving.ts), so that the user at least hears of it.
- **No lasting state in a module's variables.** They end with the page, and nobody looks for them there.

## Kinds of a thing

What comes in several kinds, such as a Video, is one union in [`types.ts`](src/lib/breakdown/types.ts).

- **Something for each kind** is a `Record` over the union, like the labels in
  [`BreakdownCard`](src/components/BreakdownCard.vue). Adding or removing a kind then fails the type check there.
- **Unknown kinds in files from outside stop at the reader:** [`readDocument`](src/lib/drive/driveDocuments.ts) refuses such a
  Drive document, and [`parseImport`](src/lib/breakdown/transfer.ts) drops such a Video. The code behind them trusts the type.

## Compatibility

Saved data, backups and links outlive the code. The storage names, the backup
envelope and old routes (`#/plan/…`, ID links) stay readable. Where a stored name is older than the
glossary's, only the key keeps it. The code around it says the current word:
`const { patterns: segments } = breakdown`, or a separate type for the stored shape, as in
[`driveViewCache`](src/lib/drive/driveViewCache.ts). `npm run verify` finds old words anywhere else. Changing them is
a migration, tested with data in the old shape. A decision that is hard to
reverse gets an ADR.

## Scope

A PR delivers its ticket. A related fix or copy change found along the way
becomes its own ticket, as [the bar](docs/agents/bar.md) describes. If one that changes behaviour is
in the PR anyway, the PR mentions it, and its tests need a [design](docs/testing.md#test-design) too.
