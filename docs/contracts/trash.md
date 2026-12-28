# Delete, Undo and the Trash

Deleting works the same for every item, here and in Drive ([#85](https://github.com/alexfeigin/dance-breakdown/issues/85)). Code:
[`deleting.ts`](../../src/composables/deleting.ts) (the one Delete, used by the editors, every menu and [the bin](drive-workspace.md#dragging-tiles)),
[`undo.ts`](../../src/composables/undo.ts) (the offer), [`localTrash.ts`](../../src/lib/local/localTrash.ts)
(this browser), [`driveLibrary.ts`](../../src/lib/drive/driveLibrary.ts) (Drive) and
[`TrashView.vue`](../../src/views/TrashView.vue).

- **Delete never asks.** The item goes to the trash of the place it is in, a message names it and offers
  **Undo**. Only **Delete forever**, in the Trash view, asks.
- **What can be deleted:** a Breakdown, a folder with everything in it as one item, and in Drive also a Video or
  another file in the library. Deleting a Breakdown leaves its Video in Videos.
- **What stops it:** unsaved edits of a Drive Breakdown that a tile doesn't show, also of one inside the folder, or that the editor [couldn't save first](drive-documents.md#changing-videos-deleting-and-retiming), and a
  Breakdown that is being saved to Drive. A version that isn't the one on screen isn't deleted either.
- **After 30 days** the item is gone. Drive does that itself. This browser does it whenever the app loads or saves.

## Undo

- The offer is a [message](messages.md) of 10 seconds. Its countdown also waits while the app counts the Breakdowns that use a deleted Video.
  Several can be on screen, each with its own **Undo**.
- Ctrl+Z or ⌘Z undoes the newest, except in a text field or a dialog.
- Any action can offer it: `offerUndo` takes what to say and how to undo it. [Moving](drive-workspace.md#dragging-tiles) does too.
- **If the item changed since**, such as restored, edited or deleted forever in another tab, Undo changes nothing and says why.
- When the Drive connection ends, a message about a Drive file goes too, because it names that file.

## On this browser

- One deletion is one `trash:<id>` record with the whole stored records of what was deleted
  ([ADR 0003](../adr/0003-store-each-local-item-separately.md)). They leave their collection and enter the trash in one
  transaction, after this tab's own edits were stored in it.
- A folder takes everything that is in it at that moment, also what another tab just put there.
- **Another tab still has it open.** Without edits there, it disappears there too. Edits that go on from the deleted version bring the Breakdown back, and it leaves the trash. Edits
  that began with another version are kept beside the trash. The same holds for a Pending Save. Tabs with an older version ignore the record.
- **Restore** puts it into its old folder or, if that is gone, at the top level. Content and URL stay. If the URL is taken, it gets a number. A folder whose name is taken adds its
  contents to that folder. If the Breakdown lives on in the meantime, the user [chooses between the two](local-persistence.md#two-versions). Nothing is overwritten.
- **A local video file** stays open until the Undo message is gone. After Restore the player asks for the file again.
- **Reset** clears this trash. A **backup** doesn't have it. A damaged record is left alone and not shown.

## In Drive

- The app uses Drive's own trash. Only what was put there itself is listed, not what is inside a trashed folder. It never empties the whole trash.
- Drive has no deletion date for files in My Drive. The app stores one in the file's `appProperties` in the same request, and
  removes it on restoring. A file that was deleted in Drive is listed without a date.
- **A folder** is read in full first. If that fails, or a Breakdown in it has unsaved edits, nothing is deleted. Editing is
  [taken over](drive-documents.md#one-editing-tab) for every Breakdown in it. Files the app can't see go with the folder.
- **A Video** goes although it is used. The message says how many Breakdowns use it, or that this couldn't be checked. They keep their Cuts
  and notes and act as if the Video had been deleted in Drive.
- **Restore** uses the old folder. If that or one above it is in the trash, Drive would put the item at the top of My Drive. The app
  puts it at the top of its library instead, in the same request. If the old folder was deleted forever, the item has none, and goes to the top
  of its library the same way. Should Drive pick another place itself, the app moves the item there afterwards.
- Restoring a folder brings back everything in it. Drive then also restores what had been deleted from it earlier, on its own.
- **Rights.** Delete, Restore and Delete forever are offered only where Drive allows them. Each checks again when it runs. Something that by now is only part of a deleted folder is left alone.
- **Another account.** The question before Delete forever closes when the connection ends, and an answer never reaches another account.
- **Drive's lists lag behind** by a second or more. For 10 seconds after a change here, a listing can't bring back what was deleted or leave out
  what was restored, also inside a folder. The page remembers those changes, so a reload within that time can show the old state until the next listing. A folder that was just restored opens once its contents can be read, after up to 3 seconds. In the Trash view the app
  also asks Drive for each file that it deleted, restored or deleted forever in this session by itself.
- What Drive really did is in the [live checks](../drive-probe.md#trash--2026-12-27).

Tests: [Delete, undo and restore](../testing.md#delete-undo-and-restore).
