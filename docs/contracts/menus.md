# Menus

What a menu does with the keyboard, such as the three-dot menu of a tile or a Segment, **Add Segment** or **Backup**. Code:
[`DropMenu.vue`](../../src/components/DropMenu.vue), which every menu uses.

- **Opening:** Enter, Space, Down or Up on the menu's button. Down goes to the first choice and Up to the last. If the menu has a
  field that takes the focus, such as the search in **Add Segment**, the focus goes there instead.
- **Moving:** Down and Up go to the next and previous choice, and from either end to the other. Home goes to the first and
  End to the last. Tab works too.
- **Choices** are buttons, links, fields and files to choose. What is disabled is passed over.
- **In a text field**, Home and End move in the text. Down and Up leave the field.
- **Choosing** with Enter or Space on a button closes the menu and puts the focus back on the menu's button, unless the action moves it on.
- **Escape** closes the menu and puts the focus on its button.
- **With Shift, Ctrl, Alt or Cmd**, the arrow keys, Home and End keep their usual meaning.
