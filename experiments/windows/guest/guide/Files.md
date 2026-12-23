# Working with files

Start a file browser in the background so the prompt stays available.

```sh
files /root &
```

Right-click **notes.txt** and choose **Edit**. Type a line, save it and close the editor. The selected row updates when you return.

Click a file once to select it. The eye button toggles the preview pane for this window. Press Space to inspect a file and Escape to go back. On a phone, tap a file to preview it.

Double-click a file, press Enter or choose **Open** to launch your default application. Files uses the same `xdg-open` command as the shell.

## Read it back

```sh
cat /root/notes.txt
```

Files, Edit and the shell see the same filesystem. To work in a different directory, browse there and use the terminal button beside the path.

## Bring a project in

Drop a folder from your computer onto the file list. Files copies it into the current directory. You can also right-click the list and choose **Import files**.

Right-click a folder and choose **Open** to see both directories. Drag a file to the other list to move it. You can also drop onto a folder or the up arrow. Hold Ctrl or Option to copy, or press Escape to cancel. A matching name stops that item. If Linux can only copy an item, Files tells you it kept the original.

Ctrl-click (⌘-click on Mac) toggles a row. Shift-click selects a range. Drag any selected row to move the group. Release Ctrl before dragging unless you want a copy.

With the list focused, hold Shift and use the arrow keys to extend or shrink a range. Ctrl or ⌘ with A selects all. Escape returns to one row.

Use **+** to create a folder or start a new file in Edit. To rename an item, select it and press F2. Delete asks before removing a selection, including anything inside a folder.

Right-click a selection and choose **Download** to keep a copy on your computer. A single file downloads as is. A folder or several items download together as a tar archive. Reloading the demo starts a fresh Linux session.

## Read a folder of Markdown

Turn on the eye button in Files and select **README.md**. Following a link changes the selected file. **Back** in the reader returns to the previous page. The arrow beside the filename returns to the directory list.

[Using pipes](Pipes.md) · [Lowland](../README.md)

## Compare a directory with the shell

```sh
files /usr/bin &
ls -l /usr/bin | "$PAGER"
```

Files shows a symbolic link’s target beside its name. Use the shell listing to check permissions.

The session sets `EDITOR=edit` and `PAGER=preview`. You can change them in the shell.
