# Coding standards

Patterns to follow, each with an example. What a machine can check fails `npm run verify` instead, with a message that says what to do.
What the app does is in [`docs/contracts/`](docs/contracts/), its words in [`GLOSSARY.md`](GLOSSARY.md), and settled decisions in [`docs/adr/`](docs/adr/).

## Words

Code, visible text and accessibility text all use the glossary's terms, and each concept has one name. A new concept goes into the
glossary first. When a term drifted, fix every use in the same change. Stored names, backups and old links stay readable, so only the key keeps an old
word: `const { patterns: segments } = breakdown`. Changing them is a [migration](#stored-data).

## Where code goes

A file has one job, and its name says which. Length isn't the measure. A second job is something that could change without the first.

- **[`src/lib`](src/lib)** works without the app's state or screens. `breakdown` is what a Breakdown is, `local` and
  `drive` are the two places it is kept, and `video` is about playing and cutting.
  `migration` is what earlier versions of the app stored.
- **`src/composables`** has state that the app shares, and what a component does. A page with several jobs gets a composable for each, and passes
  what it needs as an object of named members, like [`driveMoving.ts`](src/composables/driveMoving.ts).
- **A component with a mode that switches half of it off** is two components, like the library and [`DriveVideoFolder`](src/components/DriveVideoFolder.vue).

## Vue

- **Data goes down, events go up.** A component never changes its props, also not inside an object. It says what should change, as
  [`SegmentCard`](src/components/SegmentCard.vue) does with `edit`. Others ask it to do something through `defineExpose`, such as `show` there.
- **Listeners:** `@event`, otherwise VueUse's `useEventListener`. A gesture ends all of its listeners with one `signal`, as in [`tileDrag.ts`](src/composables/tileDrag.ts).
- **VueUse** is there for what the browser makes tedious. Look there before writing such a composable.
- **Styles and controls** are shared: the classes in [`styles.css`](src/styles.css), [`DropMenu`](src/components/DropMenu.vue) for menus and [`AppDialog`](src/components/AppDialog.vue) for dialogs. A component adds layout only. An action has an icon, and a button that is only an icon an `aria-label`.
- **When the focused thing goes**, `catchFocus` in [`focus.ts`](src/composables/focus.ts) keeps the keyboard's place.
- **How things are called**, also without a title: [`wording.ts`](src/lib/wording.ts), and `itemName` and `accountName` for Drive.

## The open Breakdown

The editor, View mode, Cut mode and handout use only [`openBreakdown.ts`](src/composables/openBreakdown.ts). [`LocalView`](src/views/LocalView.vue) and
[`DriveView`](src/views/DriveView.vue) provide it, so something new that a screen needs is a member there. Never ask which place it is. Ask what is possible, as with
`canDelete`. A difference between the two needs a reason in the [contract](docs/contracts/drive-documents.md#opening).

**What a screen may change** is in the type that it gets: nothing with `useOpenBreakdown`, and only what is entered there with `useBreakdownInEditor` and
`useBreakdownInCutMode`. Code that only reads takes a `ReadonlyBreakdown` or `ReadonlySegment`, never a cast.

## Side-effect ownership

Each kind of write has one owner, and views and errors ask it to act.

| What is written | Owner |
| --- | --- |
| Local Breakdowns and Folders, the Move Library, this browser's Trash, Pending Saves | [`localStore`](src/lib/local/localStore.ts), through [`store`](src/composables/store.ts) |
| Edits of a Drive Breakdown and their drafts | [`driveSync`](src/composables/driveSync.ts), through [`driveDraft`](src/lib/drive/driveDraft.ts), while its tab has the lease. [`createInDrive`](src/composables/createInDrive.ts) stores a duplicate's first draft, and [`driveDrafts`](src/composables/driveDrafts.ts) discards one that never reached Drive |
| Which Drive Breakdown is on screen, over which connection, and whether its stored draft comes with it. Nothing in Drive but the view time | [`driveOpening`](src/composables/driveOpening.ts), for [`DriveView`](src/views/DriveView.vue) and, once that is left, for [`driveEdits`](src/composables/driveEdits.ts). [`driveEditing`](src/composables/driveEditing.ts) holds the lease |
| Access to Drive files | [`driveSharing`](src/lib/drive/driveSharing.ts) |
| The Video of a saved Drive Breakdown | [`driveVideoChange`](src/composables/driveVideoChange.ts) and [`uploadVideo`](src/composables/uploadVideo.ts), through [`driveVideoChoice`](src/lib/drive/driveVideoChoice.ts) |
| New files in Drive | [`driveCreate`](src/lib/drive/driveCreate.ts) (also for a duplicate, by [`createInDrive`](src/composables/createInDrive.ts)), [`driveSave`](src/lib/drive/driveSave.ts), [`driveCopy`](src/lib/drive/driveCopy.ts) |
| New folders in Drive | [`driveLibrary`](src/lib/drive/driveLibrary.ts) in a library, [`driveFolders`](src/lib/drive/driveFolders.ts) for a save, both through [`driveFolderOnce`](src/lib/drive/driveFolderOnce.ts) |
| Moving, and its Undo | [`moving`](src/composables/moving.ts), through [`localFolders`](src/composables/localFolders.ts) or [`driveMove`](src/lib/drive/driveMove.ts) |
| Deleting and restoring | [`deleting`](src/composables/deleting.ts), and [`TrashView`](src/views/TrashView.vue) for what is on this browser, through `store` or [`driveTrash`](src/lib/drive/driveTrash.ts) |
| Unfinished work with Drive | [`driveWork`](src/composables/driveWork.ts), through [`workStore`](src/lib/drive/workStore.ts), while its tab has the Web Lock for it. Uploads and new folders keep their own IDs there, through [`driveSave`](src/lib/drive/driveSave.ts) and [`driveFolderOnce`](src/lib/drive/driveFolderOnce.ts) |
| The library's state, view times in Drive, remembered listings and previews | [`driveWorkspace`](src/composables/driveWorkspace.ts) with [`driveRecent`](src/composables/driveRecent.ts), [`driveShared`](src/composables/driveShared.ts) and [`documentCache`](src/composables/documentCache.ts), through [`driveViewCache`](src/lib/drive/driveViewCache.ts) |
| The Google grant, also as remembered | [`driveSession`](src/composables/driveSession.ts), through [`rememberedGrant`](src/lib/drive/rememberedGrant.ts) |
| Workspace folders and their cached IDs | `discoverWorkspace` in [`drive.ts`](src/lib/drive/drive.ts) |
| Downloaded Videos on this browser | [`videoCache`](src/lib/video/videoCache.ts), through [`driveVideo`](src/lib/drive/driveVideo.ts) |
| Preferences, and the open Local Folder | [`settings`](src/composables/settings.ts), [`openFolder`](src/composables/openFolder.ts) |

## Stored data

- **Another format is another version**, also with only one more field: a step in [`schemas.ts`](src/lib/migration/schemas.ts), with old data in
  [`oldFormats.ts`](src/lib/migration/__tests__/oldFormats.ts) made by the old code. The rules are in [ADR 0004](docs/adr/0004-give-stored-data-explicit-versions.md).
- **Earlier formats are known only in [`src/lib/migration`](src/lib/migration/schemas.ts).** Data from before the [supported baseline](docs/adr/0004-give-stored-data-explicit-versions.md#the-supported-baseline) isn't read, except in exports. Retiring another version is the owner's decision. `examine` says what the data is, and the owner of it writes. What isn't understood stays as it is.

## States and lifetimes

- **What can be in several states** is a union of named states and one function without effects that leads from each to the next:
  [`editState.ts`](src/lib/breakdown/editState.ts), and [`workState.ts`](src/lib/drive/workState.ts) for what is stored. What the screen needs is computed from it. Several flags can contradict each other.
- **An asynchronous result belongs to what started it**, and is applied only if that is still current: `useLifetime` in [`lifetime.ts`](src/composables/lifetime.ts) for a
  component, `untilAny` for whichever ends first and `newestOnly` for the latest try, both in [`signals.ts`](src/lib/signals.ts). Changing who owns a lifetime, or how long it lasts, changes a contract.
- **What comes in kinds**, such as a Video, is one union in [`types.ts`](src/lib/breakdown/types.ts), with a `Record` for what differs. Unknown kinds in files stop at the
  reader, [`readDocument`](src/lib/drive/driveDocuments.ts) or [`parseImport`](src/lib/breakdown/transfer.ts).

## Working with Drive

- **A failed read never leads to a write.** Missing, denied, expired, over a limit and passing are different, as [`driveErrors.ts`](src/lib/drive/driveErrors.ts) says. A 404 can mean lost access.
- **Creating a file:** `createOnce` in [`driveOnce.ts`](src/lib/drive/driveOnce.ts), and `createFolderOnce` for a folder. If other rules apply, use its parts and say why.
- **Work that takes long or several steps:** `carryOut` in [`driveWork.ts`](src/composables/driveWork.ts), as in [`copyToDrive.ts`](src/composables/copyToDrive.ts), with an entry in
  [`unfinishedWork.ts`](src/composables/unfinishedWork.ts). Every step has to be safe to repeat. If it isn't, use `watchOver`, as in [`moving.ts`](src/composables/moving.ts).
- **Nothing that must last** is only in a module's variables. They end with the page. Trying again waits as [`retryDelay`](src/lib/retry.ts) says.

## Telling the user something

An error says what happened and what the user can do, or what the app does about it. Only a `UserFacingError` reaches the screen: `explain(cause) ?? 'what to say otherwise'`.
[Which kind of message](docs/contracts/messages.md) fits what:

- **It happened:** `tell`, with a tone that follows what happened: `error`, `warning` or `info`. **It can be undone:** `offerUndo`, as in [`moving.ts`](src/composables/moving.ts).
- **It lasts:** `tellWhile`, as in [`App.vue`](src/App.vue). **It takes long:** `during`, as in [`saveToDrive.ts`](src/composables/saveToDrive.ts).
- **It outlives its page**, so name what it is about, with `about`. If that is a Drive file, take its name and the Workspace's `accountSignal` before waiting for anything, because another account can be connected afterwards.
- **A change that was sent to Drive** is told even if the user left the page: `trackWrites` in [`editLease.ts`](src/lib/drive/editLease.ts). What the user stopped is never an `error`.
- **Beside the thing itself:** [`SaveStatus`](src/components/SaveStatus.vue), [`FieldProblem`](src/components/FieldProblem.vue), or plain text where content is missing, as in [`VideoPanel`](src/components/VideoPanel.vue).
- **A question:** `ask`.

## Docs

- **Each fact has one home**, and other places link to it. What the code shows isn't repeated.
- **A contract says what the app does now**, like [`trash.md`](docs/contracts/trash.md). How it came about is in Git and the issues. “Owner decision” marks a rule that only the owner changes.
- **A known gap is an issue**, linked where it matters. What can't be fixed, such as a limit of Drive, is behaviour.
