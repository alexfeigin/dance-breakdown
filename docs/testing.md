# Testing

What the app must do for its users, how much each part matters, and the one test that checks it.

The committed suite has one purpose: **to protect behaviour from breaking unintentionally**. It grows with the app, one
outcome at a time, and its tests are designed together with the feature (owner decision). This page takes precedence over general testing advice.

## Scaffolding and the suite

**Scaffolding** is any test you write to help you work: to see how code behaves, to reproduce a bug, to prove an idea.
Write as much of it as you like, in any size and at any level, and run it by itself with `npx vitest run <file>` or
`npx playwright test <file>`. Its job ends when it has given its answer.

**The suite** is what gets committed, and it comes from the test design below. Before the PR, take each scaffolding test and:

- **move** it to where the design wants it, if it already protects an outcome well,
- **rewrite** it, if the outcome matters but the test follows the implementation, or
- **delete** it, if it only proved something or another test covers it.

`npm run check:docs` fails on a test that the flow map doesn't name, so leftover scaffolding shows up there.

## Test design

A feature, or a deliberate change in behaviour, has two designs: how it works, and how it stays working. Write the second
one with the first, in the ticket, before the code. It answers:

- **Which outcomes are new, changed or gone?** Say each as what the user gets, with its flow and [level](#levels).
- **Which one test protects each?** Browser or unit, and either a new test or the existing task it becomes a step of.
- **What is left unprotected on purpose, and why?**

| Outcome | Level | Change | Test |
| --- | --- | --- | --- |
| A deleted Breakdown comes back with Undo or from the trash | 1 | new | Browser, new: a deleted Breakdown comes back with Undo or from the trash |

A bug fix needs a design only if it reached the user: which outcome was missing or badly checked, and which test catches it now.
A refactoring needs none, because the outcomes stay the same.

**New outcomes that turn up later go through the same design**, whether you or a review found them: change the ticket's design first, then the
tests. Often an outcome there only needs better wording, and its test one more step. A test for each finding is how a suite balloons.

**An existing test that fails is news.** If the design names its outcome as changed, change the test. Otherwise the code
broke something, so fix the code.

## Rules

- **Each outcome has one test, at one level.** Use a browser test if a person can reach the outcome in a normal
  task. Use a unit test for a failure that a browser test can't bring about simply, such as an answer that
  arrives late or storage that breaks halfway.
- **New test or existing one?** An outcome that is a natural step of a task a test already walks through goes into that test,
  and into the wording of its row below. An outcome with a task or a setup of its own gets its own test.
- **Examples of one rule go in one test**, in a loop or as several expectations.
- **A browser test follows one person through a whole task**, as in [`write.spec.ts`](../e2e/write.spec.ts). Its title says what the user gets. Find things by role, label or text.
  Look into storage or Drive only if what is stored is the outcome. Shared steps are in [`fixtures.ts`](../e2e/fixtures.ts) and [`fakeGoogle.ts`](../e2e/fakeGoogle.ts).
- **Expected values are written out**, not calculated the way the app does it.
- **Fake only what is outside the app**: Google, the clock, and storage when it must fail. The app's own modules
  run for real; `fakeKv` and `fakeViews` stand in for IndexedDB. An example is [`driveSync.test.ts`](../src/lib/__tests__/driveSync.test.ts).
- **One width, a phone's.** A test about layout sets the other widths itself.
- **The suite stays quick.** It may take longer as the app grows, but not from
  waiting. One that takes many minutes is unacceptable, unless it runs against real external services (owner decision).
- **No test sits through a wait that it doesn't check**, and none has a fixed wait. The app's deliberate waits are in [`timings.ts`](../src/lib/timings.ts), and the browser
  tests load next to nothing for them. A new wait goes there too. A test about a wait uses the fake clock, or sets its own `timings`.
  A message keeps its real time, because one that leaves at once can't be seen. If it is in the way, the test closes it like a user.

## A test that can fail

Coverage and the flow map can't tell whether a test checks its outcome.

- **Break the app on purpose** for each new or changed level 1 outcome: see its test fail, then restore the code. Do it for every
  part of the outcome, and run only its tests. If nothing fails, either the test has a gap or a second safeguard caught it, so break both.
- **Answer no as well as yes** to every question the app asks. Tests that only say yes miss an app that ignores the answer.
- **Set up what could leak** before checking that it doesn't. “The other account sees nothing” proves nothing if there was nothing to see.
- **When you merge, shorten or delete a test, account for each of its checks**: moved, or dropped for a reason.

## Proportion

Tests may grow with the app, not faster. `npm run check:docs` prints how many lines of test code there are for each line of app code. It
isn't a limit. When a PR raises it noticeably, the new outcomes should explain why.

To trim, start from the outcomes and keep the chosen test for each. Don't start from the tests and ask whether each is useless, because
almost any test catches some small fault. Faults that are
[knowingly left uncaught](https://github.com/alexfeigin/dance-breakdown/pull/80#issuecomment-8103050959) are listed in #80.

## Levels

Levels say how unusable the app is if the outcome breaks, and set how much of the flow's code the tests must run:

| Level | If it breaks | Coverage |
| --- | --- | --- |
| 1 | Work is lost, accounts mix, something is shared or deleted unasked, or the app has no use | 90% |
| 2 | A main task can't be done | 85% |
| 3 | There is a way around it | 80% |
| 4 | It is only less pleasant | 75% |

An outcome can have a higher level than its flow. Losing work, mixing up accounts, and unasked sharing or deletion
are level 1 everywhere.

## Commands

| Command | What it does |
| --- | --- |
| `npm test` | The unit tests. |
| `npm run test:browser` | The browser tests, on a fresh build. |
| `npm run coverage` | Both suites, and then the lines of each flow's files that either ran, against its target. `UNCOVERED=1` also lists the lines that nothing ran. |

`npm run check:docs` compares this page with the code: every file in `src/` belongs to one flow, every outcome names a
test that exists, and every test belongs to an outcome. The scripts read the headings, the **Files** lines and the tables
below, so keep their form.

## Flows

A file belongs to the highest-level flow that relies on it.

### Write a Breakdown on this browser

Level 1 · target 90%

**Files**: `views/LocalView.vue` `composables/openBreakdown.ts` `views/BreakdownEditorView.vue` `components/SegmentCard.vue` `lib/wording.ts` `lib/timings.ts` `components/SegmentTitleInput.vue` `components/DropMenu.vue` `components/AutoTextarea.vue` `composables/store.ts` `lib/local/localStore.ts` `lib/local/localRecords.ts` `lib/local/localMarker.ts` `lib/local/localChoices.ts` `lib/breakdown/editState.ts` `lib/retry.ts` `lib/kv.ts` `lib/breakdown/seed.ts` `lib/ids.ts` `lib/breakdown/types.ts` `lib/clone.ts` `components/AddSegmentMenu.vue` `composables/segmentList.ts` `composables/localState.ts` `composables/localBreakdowns.ts` `composables/localUrls.ts` `composables/moveLibrary.ts` `lib/local/pendingSaves.ts` `lib/local/localCollection.ts` `lib/local/localUpgrade.ts` `lib/migration/examine.ts` `lib/migration/schemas.ts` `lib/migration/unversioned.ts`

| Level | Outcome | Test |
| --- | --- | --- |
| 1 | A first Breakdown is written without a connection and is there after a reload | Browser: a first Breakdown is written offline and is there after a reload |
| 1 | Segments are added, named, reordered, deleted and brought back with their notes and Cut | Browser: Segments are added, reordered, deleted and brought back |
| 1 | What was typed right before the tab closes is there next time | Browser: an edit made right before the tab closes is there next time |
| 1 | Data and links from older versions open and get their current version, also folders, the trash, versions that wait for a choice, and Drive documents with the edits that never reached them. Unfinished work goes on without repeating what was done, and what was stopped stays stopped | Browser: data and links saved by an older version still open |
| 1 | Damaged unsaved edits can be downloaded, are discarded only after a yes, and what was saved is back then | Browser: damaged unsaved edits can be downloaded, then discarded to reach the saved ones |
| 1 | After a failed or damaged read nothing is written or reset, and what is damaged or from a later version stays as it is | Unit: a failed or damaged read never leads to a write |
| 1 | A page that is being hidden stores its edits before anything else | Unit: a page that is hidden stores its edits at once |
| 1 | A damaged Pending Save stays until the user discards that one | Unit: a damaged Pending Save stays until the user discards that one |
| 1 | Every tab that closed with unsaved edits gets them back | Unit: recovers the edits of two tabs that closed together |
| 1 | Recovering never repeats or undoes later work | Unit: applies a Pending Save once, even if its tab lives on or two pages recover it |
| 1 | Recovering never brings back what was deleted since | Unit: a Pending Save that could not be removed does not bring back what was deleted since |
| 1 | An older Pending Save never replaces newer work | Unit: recovers an old Pending Save, but not over newer work |
| 1 | What is typed or undone while an edit is being stored is kept, also after a crash, and a save that failed is tried again | Unit: what is typed or undone while an edit is being stored is kept |
| 1 | Old data is converted once without changing anything else, also what waits for a choice or is in the trash. An interruption loses nothing, and an old tab brings back nothing that was deleted or reset | Unit: migrates once, leaves the old lists alone and can be interrupted |
| 1 | Old data that can’t be converted can be downloaded | Unit: offers everything as a backup when the migration cannot be stored |
| 1 | A reset that fails keeps the data, and one that works keeps what belongs to Drive | Unit: a reset that fails keeps the data and goes on saving |
| 1 | An open tab writes its data again if the browser emptied its storage | Unit: writes everything again if storage was emptied under an open tab |

### Play a Video and set Cuts

Level 1 · target 90%

**Files**: `components/VideoPanel.vue` `views/BreakdownCutView.vue` `lib/video/cutting.ts` `lib/video/time.ts` `lib/video/playhead.ts` `composables/localVideos.ts` `lib/browser.ts` `components/VideoFileInput.vue` `composables/segmentPlayback.ts`

| Level | Outcome | Test |
| --- | --- | --- |
| 1 | A video file plays, and Space pauses it. A Segment plays once or loops, until it is stopped or the user goes elsewhere in the Video | Browser: a video file plays, and a Segment plays once or loops |
| 1 | Cuts are set while the Video plays, skipped and undone | Browser: Cuts are set while the Video plays, skipped and undone |
| 1 | A start time is typed, corrected and cleared, and clearing all asks first | Browser: a start time is typed, corrected and cleared |
| 2 | After a reload the file is asked for by name, and one that is too large leaves the Video alone | Browser: after a reload the video file is asked for again, and a file that is too large changes nothing |
| 1 | Cutting an empty Breakdown adds a Segment each time | Unit: adds a blank Segment at each Cut and never ends by itself |
| 1 | Undo takes the added Segment away | Unit: undo removes the added Segment and rewinds a little before it |
| 1 | Cutting goes on at the first Segment without a time | Unit: starts at the first untimed Segment and seeks to the one before |
| 1 | Each Segment gets its time in turn | Unit: sets each time in turn and ends after the last |
| 1 | Skip and undo keep and restore times | Unit: skip keeps the time; undo restores it and does not rewind past the previous start |
| 2 | Almost any key cuts, but not the ones that do something else | Unit: cuts on almost any key, but not on control keys, shortcuts or held keys |
| 2 | Times are understood however they are typed | Unit: reads and writes times in every form people type |

### Create, save and reopen in Drive

Level 1 · target 90%

**Files**: `views/DriveView.vue` `lib/drive/drive.ts` `composables/driveSync.ts` `composables/driveEdits.ts` `composables/driveOpening.ts` `lib/drive/driveDraft.ts` `lib/drive/draftStanding.ts` `lib/drive/driveDocuments.ts` `lib/drive/driveCreate.ts` `composables/createInDrive.ts` `lib/drive/driveClient.ts` `lib/drive/driveErrors.ts` `composables/documentCache.ts` `App.vue` `main.ts` `router.ts` `env.d.ts` `composables/driveWorkspace.ts` `components/DriveBar.vue` `composables/driveScreens.ts` `components/DriveDrafts.vue` `composables/driveDrafts.ts` `lib/signals.ts` `composables/lifetime.ts`

| Level | Outcome | Test |
| --- | --- | --- |
| 1 | A new Breakdown becomes one file, follows its title, and opens elsewhere with every edit | Browser: a new Breakdown becomes one file in Drive and opens in another browser |
| 1 | A new Breakdown that didn’t reach Drive waits to be opened, and is discarded only after a yes and not while another tab has it open | Browser: a new Breakdown that never reached Drive waits in the library |
| 1 | A failed save is tried again until it works, also after leaving the page or coming back to it, and the user knows that the changes are only on this device. After closing the tab they are recovered or abandoned only as the user answers, whichever tab asks, and closing the question loses nothing | Browser: edits made offline are saved when the connection returns, or recovered or abandoned after closing the tab |
| 1 | A version that is newer in Drive is replaced only after a yes, and the user can tell the two apart | Browser: a newer version in Drive is replaced only after a yes |
| 1 | A folder that others can see is named before anything is created or duplicated in it | Browser: creating in a shared folder asks first |
| 1 | Losing edit rights keeps the unsaved edits, also through a reload or after leaving the page, and losing access hides the Breakdown | Browser: losing the right to edit keeps the unsaved edits, and losing access hides the Breakdown |
| 1 | A Breakdown that an older version saved is upgraded once, in the same file, by opening it. Its name, sharing, Video, Cuts and notes stay, and nothing else writes, not even the library | Browser: a Breakdown saved by an older version is brought up to date once, when someone who may edit it opens it |
| 1 | An upgrade never replaces a document that this tab may not change, that is damaged, from a later version, changed meanwhile or holds more than the app knows, and never makes a draft continue somebody else's edit | Unit: an upgrade never writes over what it may not change, can’t read or didn’t see, also not over a draft |
| 1 | What is typed during a save is saved after it | Unit: serializes edits during a held acknowledgement and refreshes an idle editor without echoing the change |
| 1 | A save whose answer was lost is recognized, also with newer edits or an undo, after any number of others without an answer, or once access is back | Unit: recognizes a lost acknowledgement while newer edits still need saving |
| 1 | An older offline draft never replaces newer notes, nor does a choice made before the user saw them. Keeping the version in Drive discards nothing if Drive has another one by then or doesn’t answer | Unit: protects phone notes when a laptop reopens an older offline draft |
| 1 | Drive is checked again right before each save, and a draft without a known base replaces nothing | Unit: checks the draft base again when Drive changes between reopen and retry |
| 1 | A failed save or create keeps the edits, for their account only | Unit: retains failed drafts through a different account, a failed retry and loss of edit rights |
| 1 | A late save never lands in what was opened since | Unit: does not route a late save into a reopened document or clear its newer draft |
| 1 | Full browser storage is reported, or storage that can’t be read for a moment, and Drive still gets the edits | Unit: warns on quota failure and still saves the current revision to Drive |
| 1 | Discarding drops only the draft it asked about, and nothing if that fails. The app knows if some of it can be in Drive | Unit: discards only the draft that the question was about |
| 2 | A file follows its title, unless it was renamed in Drive | Unit: renames a file with its title, unless it was renamed in Drive |
| 1 | A create without an answer ends in one file with the latest edits | Unit: a new Breakdown whose answer was lost becomes one file with the latest edits |
| 1 | A new Breakdown changed elsewhere before its answer came, or before its upgrade, is a conflict | Unit: a new Breakdown that landed and was then changed elsewhere is a conflict, not overwritten |
| 1 | Nothing is created without a yes where others can see it, also through a folder around it or since the start | Unit: creates nothing without a yes when the folder was shared since the start |
| 1 | A private save refuses a shared folder and belongs to one account | Unit: isolates retries by account, rejects unavailable files and refuses shared destinations |
| 1 | Damaged documents are refused before editing | Unit: opens every kind of Video reference and refuses damaged documents |
| 1 | The app’s folders are found again, never guessed, made twice or taken from someone else | Unit: finds or creates the workspace folders once, and nothing from uncertain answers |
| 1 | A workspace folder that went missing is replaced only after a yes | Unit: replaces a missing workspace folder only after a yes |

### Connect, expire, switch account and Disconnect

Level 1 · target 90%

**Files**: `lib/drive/googleAuth.ts` `lib/drive/rememberedGrant.ts` `components/AccountMenu.vue` `composables/driveSession.ts`

| Level | Outcome | Test |
| --- | --- | --- |
| 1 | The connection lasts through reloads until it expires, one click brings it back, and a tile of the first account doesn’t open for another | Browser: a connection lasts through reloads until it expires, then one click brings it back |
| 1 | An expiry keeps an open Breakdown and its edits, and an ordinary click or Reconnect brings the connection back and saves them, also after leaving the page | Browser: unsaved edits outlive an expired connection and are saved once a click or Reconnect brings it back |
| 1 | A renewal never changes the account, and Google’s window isn’t opened again by the next click | Unit: a renewal is for the same account, is tried once until the user reconnects, and stops at Disconnect |
| 1 | Another account sees and saves nothing of the first, also of what it opened or was sent, also in messages and the drawer of missed ones | Browser: another account sees nothing of the first one and never saves its edits |
| 1 | Disconnect clears the account from every tab and from this browser’s storage, and unsaved edits wait for it | Browser: Disconnect clears the account from every tab and keeps its unsaved edits |
| 2 | Closing, cancelling or refusing Google’s window changes nothing and says what to do | Browser: closing, refusing or cancelling the sign-in leaves everything as it was |
| 1 | A late answer for a replaced sign-in changes nothing | Unit: ignores late account results and keeps the previous workspace on denial until expiry |
| 1 | A cancelled or replaced sign-in is never remembered | Unit: a superseded or cancelled attempt never writes the remembered grant |
| 1 | A connection that Google ended, or that ran out while the computer slept, ends like any expiry | Unit: a token that Google rejects, or that ran out during sleep, ends the connection like an expiry |
| 1 | Disconnect also ends a sign-in or renewal in another tab, and a switch isn’t undone by one, whether under way or just finished | Unit: Disconnect ends an attempt in another tab, in the chooser or while it connects |
| 1 | A switch reaches the other tabs, whatever they were doing, and a suspended one when it is back on screen | Unit: a switch replaces an attempt in the other tab, and its late answer changes nothing |
| 1 | A tab that is still loading never undoes a switch | Unit: a tab still loading the old account never stores it over a switch |
| 1 | A failed switch never brings the old account back | Unit: a switch whose account cannot be reached from the other tab never brings the old one back |
| 2 | Sign-in works when storage or Google’s script fails at first | Unit: sign-in recovers from blocked storage and a script that failed to load |

### View mode

Level 2 · target 85%

**Files**: `views/BreakdownWatchView.vue`

| Level | Outcome | Test |
| --- | --- | --- |
| 2 | The Segments follow the Video, and stepping through them moves it | Browser: View mode follows the Video, and stepping through the Segments moves it |
| 1 | Someone with read rights can’t change anything | Browser: a reader sees everything in View mode and can change nothing |

### Share, and open a shared Breakdown

Level 2 · target 85%

**Files**: `components/DriveShare.vue` `lib/drive/driveSharing.ts` `lib/drive/googlePicker.ts` `composables/driveShared.ts`

| Level | Outcome | Test |
| --- | --- | --- |
| 1 | Only the chosen files are shared, a half-done share says so, and access can be taken back | Browser: sharing gives access to the chosen files, says when half of it failed, and can be undone |
| 1 | Leaving the Video out leaves its access alone, and one attached since isn’t included by itself | Browser: sharing without the Video leaves its access alone |
| 1 | The recipient approves both files once, sees the Breakdown and finds it again. If an older version saved it, that changes nothing in the file | Browser: a recipient approves both files once and finds the Breakdown again in any browser |
| 1 | What someone else shared is hidden until Drive confirms access, and goes when access ends | Browser: a shared Breakdown stays hidden until Drive confirms access, and goes when access ends |
| 1 | A replaced Video is offered to the recipients, never shared by itself or with someone whose access ended | Browser: a replaced Video is shared only after a yes |
| 1 | Changing one file’s access leaves the other’s, and access from a folder can’t be changed here | Unit: keeps stronger rights and changes or revokes a single file only |
| 1 | A retry shares only what is missing | Unit: reports the denied second grant and retries only missing work |
| 1 | After a failed check nothing is shared | Unit: does not silently fall back to document only or share after a failed read or expired grant |
| 1 | The Video is not shared while the Breakdown’s share is unconfirmed | Unit: never attempts the Video when a new document grant stays absent |
| 1 | A share without an answer is read back, not repeated | Unit: reads back an uncertain first grant and preserves stronger Video access under a Gmail alias |
| 2 | A move out of a shared folder keeps people’s access or says it couldn’t | Unit: restores only lost inherited roles after a move and reports unsafe copies |
| 2 | Shared Breakdowns stay listed unless Drive says that access is gone | Unit: keeps a shared Breakdown through every failure except lost access |
| 1 | Only the files the link names can be approved, and only while connected | Unit: offers linked files in one window and accepts any of them, but nothing else |

### Find and organise

Level 2 · target 85%

**Files**: `views/BreakdownsView.vue` `components/DriveLibrary.vue` `components/LocalLibrary.vue` `components/BreakdownCard.vue` `components/BreakdownMenu.vue` `components/ItemMenu.vue` `components/CreateButton.vue` `components/FolderForm.vue` `components/FolderTile.vue` `components/FolderTrail.vue` `components/MoveBar.vue` `lib/breakdown/breakdownSearch.ts` `lib/breakdown/folders.ts` `composables/openFolder.ts` `lib/drive/driveFolders.ts` `lib/drive/driveLibrary.ts` `lib/breakdown/breakdownActions.ts` `composables/moving.ts` `composables/tileDrag.ts` `lib/folderHover.ts` `components/DragPreview.vue` `composables/focus.ts` `lib/drive/driveMove.ts` `composables/driveRecent.ts` `lib/drive/driveListings.ts` `composables/driveFolder.ts` `composables/driveRequests.ts` `composables/driveListRefresh.ts` `composables/driveMoving.ts` `composables/localFolders.ts`

| Level | Outcome | Test |
| --- | --- | --- |
| 1 | Folders on this browser: make, move, undo a move, open, and all of it after a reload. A new Breakdown is kept with any input or with a URL of its own, and dropped only without both | Browser: Breakdowns and folders on this browser are moved, and stay there after a reload |
| 1 | Folders in Drive: browse, make, move, undo a move, and a move asks first if someone gains or loses access. Each move that was cut off before access was settled, by a closed tab or Disconnect, is told once, by one tab and only to its account, and nobody is given access again | Browser: Breakdowns and folders in Drive are moved, and a move out of a shared folder says so |
| 1 | On this browser, a tile is dragged through folders and out again, a cancelled drag changes nothing, Undo works, and pressing a tile still opens it. Dropping on the bin deletes that item only, never by letting go where the bin appeared, and Undo puts it back in its folder | Browser: tiles on this browser are dragged through folders and stay there after a reload |
| 1 | In Drive, a drag that changes who has access moves only after a yes, by the sharing at that moment. A drop in an opened folder goes there, and an expiry ends the drag. Dropping on the bin deletes that item only, in the version the user saw, and Undo puts it back in its folder | Browser: a tile dragged into a shared Drive folder moves only after a yes |
| 1 | A move asks again if the sharing changes while it asks, and not if the same people have access | Unit: a move asks only about other people, by the sharing at that moment |
| 1 | Undo of a move takes back the access it added, no other, and never opens the item to others | Unit: Undo takes back the access that a move added, and no other |
| 1 | Access that Undo couldn’t take back is said, and an Undo message goes with its account. A move that was cut off stays known until it is told, also after a later one | Unit: says whose access Undo could not take back, and to nobody after Disconnect |
| 1 | A dropped item goes where it was dropped, even if a listing arrives late | Unit: a dropped item goes where it was dropped, even if a listing arrives late |
| 3 | A resting pointer opens one folder, not a chain | Unit: a resting pointer opens one folder, not a chain |
| 2 | Search covers this browser, the open Drive folder and shared Breakdowns | Browser: one search finds Breakdowns on this browser, in Drive and shared by others |
| 1 | A tile’s menu acts on that Breakdown only, and never deletes a version the user hasn’t seen or edits that another tab has. A duplicate in Drive is made in the original’s folder with unsaved edits in it, and the original keeps them. If Drive doesn’t get the duplicate, it waits in the library and becomes one file later | Browser: the menu of a tile acts on that Breakdown, and deletes only the version on screen |
| 2 | Search looks at every part of a Breakdown | Unit: finds a word in any part of a Breakdown, or in the name of one that is not loaded |
| 1 | A move, a deletion or a new Video checks the item and the rights again | Unit: refuses to move, trash or give a new Video to an item that changed |
| 1 | Moving a folder takes everything in it along | Unit: moves a folder with everything in it, and refuses a name that is taken |
| 2 | A folder path in Drive is reused, and only what is missing is made | Unit: reuses the folders of a path in Drive and creates each missing one once |
| 1 | After a failed listing, or in a folder that others see, no folder is made | Unit: creates no folder in Drive after a failed listing or on the way through a shared one |
| 1 | A listing asked for before a move, deletion or restoration doesn’t undo it on screen | Unit: a listing asked for before something left keeps it out, and one asked for afterwards decides again |

Unprotected on purpose: how a drag and the bin look, where the bin is, that it is missing for what the user can’t delete (Drive refuses that too) and for a Drive folder during a save to Drive, scrolling near the edges and the exact timing, which are judged by eye, and a long press on real phones,
which is part of the MVP phone pass.

### Delete, undo and restore

Level 1 · target 90%

**Files**: `composables/deleting.ts` `composables/undo.ts` `lib/local/localTrash.ts` `views/TrashView.vue` `lib/drive/driveTrash.ts` `composables/driveTileActions.ts`

| Level | Outcome | Test |
| --- | --- | --- |
| 1 | A Breakdown or folder deleted on this browser comes back with all its content, and is gone for good only after a yes. Undo works while a dialog is open, and a question stays until it is answered | Browser: a deleted Breakdown comes back with Undo or from the trash |
| 1 | A Breakdown, folder or Video deleted in Drive comes back, with the edits made right before, and nothing is deleted if Drive can’t get those. A Breakdown stays usable without its Video | Browser: what is deleted in Drive comes back from the trash |
| 1 | Nothing leaves this browser’s trash before 30 days | Unit: the trash keeps an item for 30 days |
| 1 | Undo never overwrites what happened to the item since | Unit: Undo changes nothing if the item changed since |
| 1 | A folder comes back whole, and overwrites nothing that took its name or URL | Unit: a folder comes back whole, around what took its place meanwhile |
| 1 | An item whose Drive folder is in the trash too stays in the library when it is restored | Unit: an item whose folder is in the trash too comes back to the top of its library |
| 2 | The message about a deleted Video never claims uses that weren’t checked | Unit: counts the uses of a deleted Video only when all of them can be read |

Unprotected on purpose: how the message looks and exactly how long it stays, because that changes after use, and how the
real Drive restores into a missing folder. That is in the [live checks](drive-probe.md#trash).

### Videos in Drive

Level 2 · target 85%

**Files**: `composables/uploadVideo.ts` `lib/drive/driveVideo.ts` `lib/video/videoCache.ts` `components/VideoDialog.vue` `components/DriveVideoDialog.vue` `lib/video/videoSize.ts` `lib/video/videoChecksum.ts` `lib/video/videoChecksum.worker.ts` `lib/drive/driveVideoChoice.ts` `lib/drive/driveVideoUses.ts` `composables/drivePlayback.ts` `composables/driveVideoChange.ts` `components/DriveVideoTile.vue` `components/DriveVideoFolder.vue`

| Level | Outcome | Test |
| --- | --- | --- |
| 1 | A Video upload goes on on another page and after a closed tab, with the file chosen last. If that couldn’t be kept, the app asks for it. Cancel after it was sent doesn’t say that nothing changed | Browser: an interrupted Video upload goes on with the file chosen last, or asks for it |
| 1 | A Video is attached, replaced and detached with all Cuts and notes kept, and only a yes detaches or trashes anything. Back moves between View mode, the editor and Cut mode, and a reload stays there | Browser: a Drive Video is attached, detached and trashed only after a yes |
| 2 | An uploaded Video replaces another, and a failed clean-up is told apart from the change | Browser: an uploaded Video replaces the old one and starts a Breakdown of its own |
| 2 | A Video is downloaded once and plays again after a reload | Browser: a Video is downloaded once, plays again after a reload and stops when access ends |
| 2 | Without its Video a Breakdown stays usable, and says what can be done | Browser: a Video that is missing, too large or interrupted leaves the notes usable |
| 1 | Every reader of a cached Video is checked for access | Unit: shares one transfer across consumers but checks each permission and revision |
| 2 | Incomplete or damaged downloads are never played | Unit: rejects truncated and same-length wrong content and retries without stale bytes |
| 2 | The size limit holds with and without a listed size | Unit: accepts exactly 250 MB and refuses more, also when Drive omits the size |
| 1 | A Video goes to trash only if nothing uses it, checked again after the yes | Unit: checks nested, shared and newly added uses before a Video is trashed |
| 1 | If someone else’s Breakdown uses it or the uses can’t be known, the Video is kept without asking | Unit: keeps the Video without asking when its uses or rights are uncertain |
| 1 | A Video used by a Breakdown that another tab opened is kept, also if an older version of the app opened it or a later one, and Disconnect forgets that Breakdown | Unit: counts a Breakdown another tab opens while the cleanup question is on screen |

### Backup, and moving between browser and Drive

Level 2 · target 85%

**Files**: `lib/breakdown/transfer.ts` `composables/saveToDrive.ts` `lib/storageKeys.ts` `lib/drive/driveSave.ts` `lib/drive/driveOnce.ts` `lib/drive/driveFolderOnce.ts` `lib/drive/workState.ts` `lib/drive/workStore.ts` `lib/locks.ts` `composables/driveWork.ts` `composables/unfinishedWork.ts` `lib/breakdown/downloads.ts` `components/BackupMenu.vue`

| Level | Outcome | Test |
| --- | --- | --- |
| 1 | A reset happens only after a yes and keeps unsent edits of Drive Breakdowns, and a backup adds everything else again | Browser: a backup restores everything after a reset |
| 1 | Saving to Drive needs a yes, takes the folder and Video along, and removes the local copy only when Drive has it. It goes on while the user is on another page | Browser: a Breakdown moves to Drive with its folder and Video, and stays here if that fails |
| 1 | After a closed tab, a save to Drive ends with everything there once and the Video linked, also in a tab that was open before | Browser: a save to Drive that was interrupted loses nothing and makes nothing twice |
| 1 | Only the same account goes on with a save, in one tab, and never after Cancel. No message about it reaches another account, also while storage can’t be read | Browser: only the same account goes on with an interrupted save, in one tab, and not after Cancel |
| 1 | When several tabs try to go on at the same moment and the one that does closes, another one finishes it | Unit: any tab that is left goes on, also one that lost the race for it |
| 2 | Work that can’t go on says whether Drive or storage is the reason, is tried again after a pause by one tab, and is finished once it can be | Browser: a save that can’t go on says why and is tried again until it is done |
| 1 | Lost answers make no second file or folder, also after a reload, an edit or an upgrade, and an upgrade isn't sent twice | Unit: lost answers make nothing twice, also after a reload and an edit |
| 1 | While what was done can’t be read or stored, or a later version stored it, or it is damaged, nothing is sent, what the user stopped stays stopped, also if asking again can’t be stored, and the rest ends in one file once storage works | Unit: while the browser can’t read or store what was done, nothing is sent and nothing stopped comes back |
| 1 | A save goes on only with the Video that the user agreed to | Unit: a save doesn’t go on with another Video than the user agreed to |
| 1 | What an earlier try left in Drive counts only while it is unchanged, private and not deleted. Otherwise it stays as it is, and only the user’s next save or copy makes a new one, also if the tab closes while the app finds that out | Unit: an earlier try that was changed, shared or deleted in Drive is left alone |
| 1 | With the browser’s database broken, the latest edits can be downloaded, and importing them elsewhere adds to what is there | Browser: with the browser’s database broken, the latest edits can be downloaded and imported elsewhere |
| 1 | Import and export keep every field, with new identities, also from an old backup. An export says which format it has | Unit: round-trips a backup and a single Breakdown with fresh IDs |
| 2 | Old and incomplete files open, and other files are refused | Unit: opens old and incomplete files and rejects junk |
| 1 | A local copy that changed during the save is kept | Unit: removes a Breakdown that Drive confirmed only if nothing changed meanwhile |
| 1 | A backup from a broken database has every tab’s edits | Unit: the backup offered when the database cannot be read has the edits of every tab |

### Several tabs and conflicts

Level 3 · target 80%

**Files**: `composables/driveEditing.ts` `lib/drive/editLease.ts` `components/TwoVersions.vue` `lib/breakdown/versions.ts`

| Level | Outcome | Test |
| --- | --- | --- |
| 1 | Tabs show each other’s changes, and after competing edits the user chooses, also between Segments with the same name. There is never a second Breakdown | Browser: two tabs follow each other, and competing edits wait for a choice |
| 1 | Both versions are safe until the choice, and what the user hasn’t seen isn’t dropped | Unit: a version that waits for a choice is safe until the user makes it |
| 1 | Editing a Drive Breakdown moves to the tab that asks, with the last edits, unless they exist nowhere else. A draft that another tab left comes up before a deletion | Browser: editing moves to the tab that asks for it, with the last edits |
| 1 | A tab that doesn’t answer loses editing and writes nothing after that | Browser: a tab that does not answer loses editing and writes nothing more |
| 1 | An item edited here and deleted there is kept, and one that wasn’t edited stays deleted | Unit: keeps an edited item that another tab deleted, whichever saves first |
| 1 | A new address or folder and an edit from another tab are combined, and typing meanwhile overwrites neither | Unit: combines a new URL or folder with edits from another tab |
| 1 | A tab whose edits exist nowhere else is never overruled, nor one that only just got editing | Unit: a tab that refuses keeps editing, however long the other waits |
| 1 | Closing the editing tab lets the next one edit | Unit: closing the editing tab frees the lease, and a waiting tab gets it |
| 1 | A tab that wakes up can’t write over its successor | Unit: a tab that wakes up after losing the lease cannot write to its successor’s draft or to Drive |
| 1 | A late upload that lands on newer edits, or on a version that waits for a choice, doesn’t lose them | Unit: brings a newer version back when the previous tab’s upload lands on top of it |
| 1 | Edits that couldn’t be stored stay in their tab | Unit: edits the browser cannot store stay in their tab, unsaved, until editing returns |

### Save a copy

Level 3 · target 80%

**Files**: `components/SaveCopy.vue` `composables/copyToDrive.ts` `lib/drive/driveCopy.ts` `composables/localCopy.ts`

| Level | Outcome | Test |
| --- | --- | --- |
| 1 | A reader’s copy is their own, with the Video chosen for it. After a closed tab it goes on, and is made once | Browser: a reader makes a copy of their own, with the original Video, a copy of it or none |
| 2 | A copy on this browser plays after Disconnect | Browser: a copy saved on this browser plays after Disconnect |
| 1 | A retry finishes the same copy, for its own account, and never one that others see. If the Video can’t be read for a moment, it waits | Unit: continues the same copy after a lost answer, never in another account |
| 2 | Rights decide which choices are offered | Unit: reads the two sets of rights separately and never picks another choice |
| 1 | A source that changed since the choice is asked about again, and an interrupted copy of it doesn’t go on | Unit: asks again when either file changed since the choice, but ignores a Video being left out |
| 1 | A copy that couldn’t be stored, was cancelled or whose Video changed leaves nothing behind | Unit: a local copy that fails or is cancelled leaves nothing behind |

### Handout and Markdown

Level 3 · target 80%

**Files**: `views/BreakdownPrintView.vue` `components/HandoutSheet.vue` `lib/breakdown/markdown.ts` `lib/breakdown/splitParts.ts` `components/CopyDialog.vue` `components/HandoutParts.vue` `components/HandoutStage.vue`

| Level | Outcome | Test |
| --- | --- | --- |
| 3 | The handout and the copied text have everything on screen | Browser: the handout and the copied text have every Segment with its notes |
| 3 | The text has every field, in order | Unit: writes every field of a Breakdown as Markdown, in order |
| 3 | A long handout is split between Segments, and nothing is left out | Unit: splits a long handout between Segments without leaving any out |

### Messages

Level 2 · target 85%

**Files**: `composables/messages.ts` `components/AppMessages.vue` `components/MissedMessages.vue` `components/SaveStatus.vue` `components/LocalSaveStatus.vue` `components/FieldProblem.vue` `composables/dialogs.ts` `components/AppDialog.vue` `components/ConfirmationDialog.vue` `composables/confirmation.ts` `lib/userFacingError.ts`

| Level | Outcome | Test |
| --- | --- | --- |
| 2 | A missed error can be found in the drawer, and one the user dealt with isn’t there | Browser: a missed error is found again |
| 2 | Several events at once are all shown | Unit: shows several events at once, and keeps the problems that nobody touched |

That messages go with their account is a step of a test in *Connect*, and that they work over a dialog one in *Delete, undo and restore*.

Unprotected on purpose: how messages look, where they are and exactly how long they stay, because that changes after use.

### Move Library

Level 3 · target 80%

**Files**: `views/LibraryView.vue`

| Level | Outcome | Test |
| --- | --- | --- |
| 3 | Names are added, changed and deleted, and offered while writing | Browser: names in the Move Library are added, changed, deleted and offered while writing |

### Conveniences and layout

Level 4 · target 75%

**Files**: `components/DriveRecent.vue` `lib/drive/driveViewCache.ts` `components/DriveThumbnail.vue` `lib/breakdown/lookalikes.ts` `lib/breakdown/autocap.ts` `components/SlugDialog.vue` `lib/breakdown/slug.ts` `composables/settings.ts` `lib/objectKey.ts`

| Level | Outcome | Test |
| --- | --- | --- |
| 4 | Recent and the tiles seen before show at once, before Drive answers | Browser: Recent and the tiles seen before show at once after a reload |
| 4 | Every main screen fits a small phone, a phone and a desktop | Browser: every main screen fits a small phone, a phone and a desktop |
| 4 | Text is tidied without changing what was meant | Unit: tidies text without changing names and abbreviations |
| 4 | Tiles that look the same are told apart | Unit: names what differs between tiles that look the same, or numbers them |
| 4 | Every menu can be used with the arrow keys: Down and Up open it and go through its choices, past what is disabled, Home and End go to its ends, and a field in a menu keeps the keys that move in its text | Browser: a menu is used with the arrow keys |
| 4 | Recent keeps what can’t be checked and drops what is gone | Unit: Recent drops what Drive no longer finds and keeps what could not be checked |

### Publishing and docs scripts

| Level | Outcome | Test |
| --- | --- | --- |
| 1 | A build that contains the browser key is stopped | Unit: stops a Pages build containing a browser key before it enters the publication repository |
| 3 | Drive setup keeps the key private and never overwrites other settings | Unit: sets up the key privately and never overwrites another configuration |
| 4 | Broken links in the docs are found | Unit: reports missing files and headings but skips external links and code |
| 4 | Words the glossary avoids are found | Unit: flags avoided glossary terms in UI and docs, but not in exempt fixtures |
| 4 | Old names of a Segment and a Breakdown are found, except where stored data has them | Unit: finds the old names of a Segment and a Breakdown in code, text and file names, but not in stored keys |
| 4 | Repo skills work for every agent | Unit: requires each repo skill to have valid frontmatter and a Codex symlink |

