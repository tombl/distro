# The workspace

Each pane in this tab is a Linux program showing its own page. The terminal,
the file manager and this reader are all processes you can see in `ps`.

[Home](../README.md) · [Shell recipes](recipes.md) · [Install to disk](install.md)

## Applications

Start any of these from a terminal, or from the **Applications** menu.

| Command | What it does |
| --- | --- |
| `terminal [command …]` | A new shell, or any command, on its own terminal |
| `files [directory]` | Browse, rename, import and download files |
| `preview [-t ext] [file]` | Read a file or a pipe: Markdown, HTML, CSV, code, images |
| `edit file` | Edit one text file and save it back |
| `pick [-0] [file]` | Choose one line and print it |
| `plot [file]` | Chart columns of numbers, live |
| `processes` | Find a busy program and ask it to stop |
| `packages [name]` | Find, install, update and remove software |
| `open path` | Open a directory in Files or a file in its default app |
| `view url` | Show a web page served from inside Linux |

Add `&` to keep using the shell while a pane is open, as in `files . &`.
Without it, the shell waits until you close the pane, just like `vi` or
`less`. Login shells set `EDITOR=edit` and `PAGER=preview`, so programs such
as `git commit` and `git log` open panes too.

## Panes and tabs

- **Move a pane** by dragging its title onto another pane's edge. Or press
  **Ctrl+Shift+.**, then **Shift** and an arrow. **Shift+Page Up** and
  **Page Down** send it to another workspace.
- **Narrow screens** show one pane at a time. The count in the tab lists the
  others.
- **Move between panes** with **Ctrl+Shift+[** and **]**, and between
  workspaces with **Ctrl+Shift+Page Up** and **Page Down**.
  **Ctrl+Shift+Enter** opens a terminal beside the focused pane.
- **Search commands** with **Ctrl+Shift+P** (**⌘⇧P** on Mac), or
  **Ctrl+Shift+Space** if the browser takes that shortcut. You get the focused
  pane's commands plus the workspace's own, such as **Install Lowland to
  disk**. Try typing `save` in Edit or `focus` anywhere.
- **Leave a terminal or editor** with **Esc**, then **Tab**. Once the frame
  has a ring, the arrows move between panes, Space maximises and Enter goes
  back in.

## Files

`files .` opens the current directory. Enter opens, Backspace goes up and
typing jumps to a name. The eye button shows a preview of the selection.

- **F2** renames. **Delete** asks first, then removes the selection.
- **+** makes a folder or opens a new file in Edit.
- **Drop** files or folders from your computer onto the list to import them.
- **Download** saves a file, or a tar archive of a folder or selection.
- **Drag** rows between two Files panes to move them. Hold Ctrl or Option to
  copy.

## Preview and Edit

Preview streams text as it arrives, then renders Markdown, HTML, CSV and TSV
once the input ends. Choose **Source** for the raw text. `-t` overrides
detection:

```sh
echo '<h1>Hi</h1>' | preview -t html
cat /etc/passwd | tr : '\t' | preview -t tsv
```

Search with **Ctrl/⌘ F**, jump with `g` and `G`, and close with `q`.

Edit saves with **Ctrl/⌘ S**, or saves and closes with **Ctrl/⌘ Enter**. It
refuses to overwrite a file that changed on disk since you opened it, and
keeps your draft so you can copy it.

## Open files with another app

`open` and Files pick an app from the file type. To edit text files instead
of previewing them, write `~/.config/mimeapps.list`:

```sh
mkdir -p ~/.config
cat > ~/.config/mimeapps.list <<'EOF'
[Default Applications]
text/plain=land.low.Edit.desktop;
EOF
```

## Add your own app

Anything that serves HTTP inside Linux can become a pane. `view` asks the
workspace to show a URL. `localhost` means this machine:

```sh
mkdir -p /tmp/site
echo '<h1>From Linux</h1><input type=range>' > /tmp/site/index.html
httpd -p 39214 -h /tmp/site
view http://localhost:39214/
```

To list it under **Applications**, install a desktop entry:

```sh
cat > /usr/share/applications/example.Site.desktop <<'EOF'
[Desktop Entry]
Type=Application
Name=My site
Icon=system
Exec=/usr/local/bin/my-site
EOF
```

`Exec` is one executable, optionally followed by `%f` for a file. Use a small
wrapper script for anything more, ending it with `exec view URL`.

## Limits worth knowing

- Files live in memory and vanish on reload, until you
  [install to disk](install.md).
- Edit opens UTF-8 files up to 4 MiB. Preview shows text up to 4 MiB, hex up
  to 64 KiB and images up to 16 MiB.
- Pick reads up to 100,000 lines. Plot draws up to 100,000 rows of up to six
  series.
- Tables show up to 10,000 rows.
