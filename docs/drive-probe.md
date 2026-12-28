# How Google Drive behaves

What was seen on live Google Drive that its documentation doesn't say, or that the app relies on. What the app does with it is in the
[contracts](contracts/). Everything was seen in desktop Chrome on macOS between 21 and 28 December 2026, with one or two accounts and small disposable files.
Drive can change, and single measurements promise nothing.

**Not checked yet:** [#118](https://github.com/alexfeigin/dance-breakdown/issues/118) and
[#107](https://github.com/alexfeigin/dance-breakdown/issues/107) list what only the fake Drive has shown. Phones are part of
[#39](https://github.com/alexfeigin/dance-breakdown/issues/39), with the [device protocol](drive-video-checks.md#physical-device-protocol).

**For another check:** use disposable content and take back temporary access afterwards. Keep account details, tokens, API keys, file IDs and
resource keys out of reports, and Picker frames out of screenshots, because their addresses can contain credentials.

## What the app can see

The app asks only for [`drive.file`](https://developers.google.com/workspace/drive/api/guides/api-specific-auth): files it created or the user selected for it.

- **A folder made by hand in Drive** was missing from the app's listing, also inside Breakdowns. After selecting it in Picker it was
  listed, and the app could create folders in it. Folders that the user had made inside that one stayed invisible until they were selected too.
- **Access and approval are separate.** Someone with a Viewer grant got a 404 by ID until they had selected the file in Picker. Previewing it in Drive didn't help. A
  Breakdown and its Video each need their own approval.
- **A 404 says little.** No access, no approval and no such file look the same.
- **Rights are per file.** An Editor of the Breakdown and Viewer of its Video could edit and share only the first.

## Google Picker

- **A newly shared file can be missing** from the general view and from search. It took about a minute, and two files shared a second apart were still missing after 53 s and 64 s. A
  view for exact file IDs showed both at the first look, after 37 s. A shared folder appeared at once.
- **A view for two IDs, one of them not shared with the user,** shows only the other.
- **Selecting two files:** a plain click replaces the selection, and ⌘ click adds to it. Both opened by ID right after.

## Renewing an expired connection

The token was asked for with a hint and an empty `prompt`, for an account that had already agreed.

- **From a click on an ordinary field**, a window of 590×830 opened and closed by itself after about 0.7 s, without a chooser or a question. The new token lasted 3599 s. The field stayed the page's active element.
- **While the old token was still valid**, it worked the same way. Drive accepted both tokens afterwards.
- **Without a click**, Chrome blocked the window, and Google reported `popup_failed_to_open`.

## Access from folders

- Permissions have `permissionDetails` with an `inherited` flag.
- **Out of a shared folder**, the inherited grant was gone at once, and a direct one could be added. The new grant had the same ID as the inherited one.
- **Into a shared folder**, a direct grant was absorbed by the inherited one. Deleting that permission on the file then returned 403.
- **A child's permissions can lag** behind its newly shared folder, or not. Don't rely on either.
- **A weaker role of one's own doesn't last under a stronger folder role.** A Viewer of the Breakdown who was an Editor of its folder had only the inherited
  Editor role in Drive's answer, whichever was shared first. The Viewer role didn't return when the folder's grant was removed.
- **Editor through one folder, Commenter through the other:** after the move the person was a Commenter, and the app said that it couldn't confirm the access. Undo made them an Editor again.
- **An invitation without an email** to an address without a Google Account returned 400.

## The shared list

| Check | Result |
| --- | --- |
| A Breakdown shared only through a folder, then approved | Listed by `not 'me' in owners`, never by `sharedWithMe=true` |
| Shared directly, then approved | Listed by both |
| Time from approval to the list | From 9 s to about two minutes |
| A Breakdown that stayed out of the list | One of five was still missing more than 10 minutes after approval, also after its owner renamed it. It opened by ID throughout. The cause is unknown |
| Renamed or moved by its owner | It stayed in the list |

## Last-viewed times

- Creating a file, or downloading it through the API, doesn't set `viewedByMeTime`.
- **Setting it** leaves the checksum, the revision, `modifiedTime` and other people's times alone. The file's `version` goes up. A Viewer may do it.
- `orderBy=viewedByMeTime desc` had the change after about 1 s in one run and 40 s in another. A file that was never viewed came last.
- Sharing a file changed its `modifiedTime` once.

## Checksums and versions

- A file's `version` went up several times after an upload without any edit, so it can't tell whether the content changed.
- A file of 0 bytes has no checksum. The app never writes one, and doesn't delete one.

## Signed-out viewing · 2026-12-24

A Breakdown and its Video in a fresh browser without a Google session. The API was asked from a page on localhost with the browser key and without a token.

| Sharing | API | Drive link |
| --- | --- | --- |
| Both restricted | 404 for both | Google's sign-in page for both |
| Only the Breakdown public | 200 for the Breakdown, 404 for the Video | The Breakdown opened as raw JSON. The Video asked for sign-in |
| Both public | 200 for both, and 206 for a part of the Video | Both opened, the Video in Drive's player |

- Each change showed on the next read, a few seconds later.
- **Signed in without a grant of one's own**, the app got a 404 for a public Breakdown until it was selected in Picker.
- **No file had a resource key**, and all opened without one. Drive reported `securityUpdateEnabled: true` for them, so that flag alone doesn't mean a key is needed.

So a static page can read public files with the browser key, which the app doesn't do
([#69](https://github.com/alexfeigin/dance-breakdown/issues/69)). The published address, a large Video and Drive's limits under many visitors weren't tried. To repeat a read, send
this from a page on an address that the browser key allows, without an `Authorization` header:

```text
GET https://www.googleapis.com/drive/v3/files/FILE_ID?supportsAllDrives=true&fields=id,mimeType,size&key=BROWSER_KEY
X-Goog-Drive-Resource-Keys: FILE_ID/RESOURCE_KEY
```

`alt=media` instead of `fields` reads the content. The second line is only for a file with a key.

## Trash

| Step | What Drive did |
| --- | --- |
| List `trashed=true` | Only files of this app. What is inside a trashed folder is listed too, with `explicitlyTrashed: false` |
| Trash with `appProperties.deletedAt` in the same request | Both stored. Sending `null` while restoring removes it |
| Trash a folder | In the trash list after about 0.7 s. The files in it still said `trashed: false` right after, and `true` later |
| Restore a folder | The files in it still said `trashed: true` right after, and were listed as live after about 1.1 s |
| Restore a file whose folder is in the trash | Drive moved it out of the library, to another parent |
| The same with `addParents` and `removeParents` in that request | It landed in the chosen folder and was listed there |
| Trash a file, then its folder, then restore the folder | The file came back too, although it had been deleted on its own |
| Trash a file, then delete its folder forever | The file stayed in the trash, without any parent |
| Any restored file | Left the trash list after about 1.2 s |

The owner of a file had `canTrash`, `canUntrash` and `canDelete`, in the trash and outside it.
