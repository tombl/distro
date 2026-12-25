# Lowland

This shell runs in Linux inside your browser. Each pane is a program on the same machine. Reloading the page starts a fresh machine and clears your files.

[Working with files](guide/Files.md) · [Using pipes](guide/Pipes.md)

## Try a pipe

```sh
ls /etc | pick
seq 80 | awk '{print sin($1 / 6)}' | plot
ps | preview
```

**Pick** prints the selected line. **Plot** takes a column of values, or x followed by one or more series. **Preview** accepts data from a pipe or a file.

## Work on a file

```sh
files .
edit notes.txt
preview notes.txt
```

In **Files**, open a directory or select a document to inspect it. The terminal button starts a shell in that directory. Add `&` to a command to keep using the current shell.

## Move between panes

Drag a title to dock a pane. Narrow workspaces show one pane at a time. The count in the tab lists the others.

Press **Ctrl+Shift+Space** or **Ctrl+Shift+P** (**⌘⇧P** on Mac) or use the menu at the right of the tab strip to search commands for the current pane. Try `save` in an editor or `focus` to switch panes.

In a terminal or editor, press **Esc**, then **Tab** to leave the text. Tab through any remaining controls to reach the frame. Once the frame has a ring, use the arrows to move, Space to maximise, or Enter to go back in.

## Which commands share an executable?

```sh
sqlite3 -header -csv :memory: < guide/commands.sql | preview -t csv
```

The first row counts the commands that lead to BusyBox. Open [the query](guide/commands.sql) in Files and choose **Edit**. Change `/usr/bin` to `/bin`, save and rerun the command. SQLite reads the directory each time.

## Review a change with Git

```sh
cd guide
git init -b work
git add commands.sql
edit commands.sql
git diff
```

Save a change to the query and close the editor. Git sends the diff to Preview. Press **q** to return to the prompt. Run `git diff --cached` to see the original query you staged.
