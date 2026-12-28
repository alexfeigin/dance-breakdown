# Menus

What a menu does with the keyboard, such as the three-dot menu of a tile or a Segment, **Add Segment** or **Backup**. Code:
[`DropMenu.vue`](../../src/components/DropMenu.vue), which every menu uses.

- **Opening:** Down or Up on the menu's button. Down goes to the first choice and Up to the last. If the menu has a
  field that takes the focus, such as the search in **Add Segment**, the focus goes there instead. Enter opens a menu too, and the
  focus stays on its button unless such a field takes it.
- **Moving:** Down and Up go to the next and previous choice, and from either end to the other. Home goes to the first and
  End to the last. Tab works too.
- **Choices** are buttons, links, fields and files to choose. What is disabled is passed over.
- **In a text field**, Home and End move in the text. Down and Up leave the field.
- **Choosing** a button with Enter closes the menu and puts the focus back on the menu's button, unless the action moves it on.
  **Remove** beside a [missed message](messages.md#missed-messages) leaves the menu open, so that several can be removed.
- **Escape** closes the menu and puts the focus on its button.
- **With Shift, Ctrl, Alt or Cmd**, the arrow keys, Home and End keep their usual meaning.

## Keys that the page takes first

- **Space** opens a menu and chooses a button like Enter, but not while a Video is loaded on the page. Then it plays and pauses the Video
  ([`VideoPanel.vue`](../../src/components/VideoPanel.vue)), except in a field, where it types.
- **In Cut mode**, Enter sets a Cut and Escape goes back to the editor, also while a menu has the focus
  ([`BreakdownCutView.vue`](../../src/views/BreakdownCutView.vue)). Down, Up, Home and End work in menus there as described above, apart from
  Home and End on the button of a closed menu, which set a Cut.
