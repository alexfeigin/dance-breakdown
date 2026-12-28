# Messages

How the app tells the user something ([#97](https://github.com/alexfeigin/dance-breakdown/issues/97)). Code:
[`messages.ts`](../../src/composables/messages.ts) (what is told, for how long, and what was missed),
[`AppMessages.vue`](../../src/components/AppMessages.vue) (how it looks) and
[`MissedMessages.vue`](../../src/components/MissedMessages.vue) (the drawer).

## Something that happened

- Every message floats at the bottom, over every page. Several are shown together, the newest last. If they don't fit, they scroll.
- **It leaves by itself**, errors too: after about 5 seconds, or 10 for a problem or a message with a button. A long text gets
  the time it takes to read. The countdown waits while the pointer moves over the messages, while the focus is in them, and
  while nobody can see the page. Moving to another page changes nothing.
- **The same text again** replaces the earlier message. One with a button is always its own.
- **What the app tries again** says so, once. The status beside the content stays for as long as it is true.
- **A problem that ends** takes its message along, such as a save that works in the end, also if the page was left and opened again.
- **In a dialog** they stay usable, because they move into the dialog in front.
- An open menu lies above them, and during a drag they are hidden. They aren't printed.
- Screen readers hear a message, and it never takes the focus.
- It names what it is about, because it can outlive its page. About a problem, it also says what the app does about it, or what was kept.
- A button that couldn't do anything, such as opening a page while a question is open, leaves its message there.

## Missed messages

- The bell in the header is always there. A small number says how many problems left without the user doing anything
  with them. It never opens or announces anything by itself.
- Closing a message, using its button or pressing on it means that it wasn't missed. Outcomes that are no problem aren't kept.
- The drawer holds the last 30, in this tab only. Nothing is stored, and a reload empties it.

## Accounts

A message that names someone's Drive files, or tells what became of them, is gone when another account is connected or
this one is disconnected, from the drawer too. An answer that arrives after that is never told. When the
connection only expires, it stays, because the account is the same. An offer to undo something in Drive goes then, because it needs the connection.

## Long work

It has a message for as long as it goes on, with its progress and a way to stop it where there is one. Work that takes less than a moment shows none.
Screen readers hear what is being done, not every percentage. When it worked, the message goes shortly after. What came of it is a message of its own.
[Work with Drive](drive-documents.md#when-something-interrupts-drive-work) goes on without its page. While it waits for a connection, a message says so.

## What is not a message

- **Saved and Saving** are a small status beside what is saved: the browser's Breakdowns, one Breakdown, the Move Library or this browser's Trash.
- **A place that can't show its content**, such as a Video or a folder in Drive, says so there and offers the next step. So does a page that is loading.
- **A wrong field** is marked, and says what is wrong right beside it.
- **A question** is a dialog. It stays until it is answered. The Back button doesn't leave it.
  If a Breakdown was changed in two places, the question is a panel on its page instead, because the user needs to see both versions, and can leave and answer later.

Tests: [Messages](../testing.md#messages).
