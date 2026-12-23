# Guest applications

[Boot a local machine](../../../../experiments/windows/readme.md) or read the
[interface guidelines](hig.md). The [display protocol](../display/readme.md)
is the stable boundary to experiment with. The helpers in this directory
are private to the site.

## Start with a command

A program offers a URL by writing one line to a vsock connection. The
connection owns the view. HTTP carries the document and any application
traffic. This example works in the guest image.

```sh
mkdir -p /tmp/site
echo '<h1>From Linux</h1><input type=range>' >/tmp/site/index.html
httpd -p 39214 -h /tmp/site
view http://localhost:39214/
```

The server must listen on the guest network interface. `localhost` in the
offered URL names the VM. Closing the view returns from `view`, leaving
this independent server running. A script can use `exec view URL` as its
last command. Neither JavaScript nor launcher registration is required.

## Where things live

| Directory | Command | Main responsibility |
| --- | --- | --- |
| [workspace](workspace) | `workspace` | One split tree per tab, including folded phone layouts |
| [terminal](terminal) | `terminal [command ...]` | xterm, PTY and WebSocket server |
| [files](files) | `files [directory]` | Manage files, inspect content and download a selection |
| [pick](pick) | `pick [-0] [file]` | Select one input record and write it to stdout |
| [plot](plot) | `plot [file]` | Inspect numeric samples while a producer is running |
| [preview](preview) | `preview [-t extension] [file]` | Read a file or a pipe, with optional rendering |
| [edit](edit) | `edit file` | Edit one document and save it back to Linux |
| [processes](processes) | `processes` | Find a busy program, inspect it or request that it stop |
| [packages](packages) | `packages [name]` | Browse, install, update and remove packages with `apk` |

[open](open) dispatches a directory to Files and a file or pipe to Preview.
Use `view` directly to present a live URL. [packages.nix](packages.nix)
builds the guest packages. Their pages come from [one script](../../scripts/windows.ts),
which needs no Nix: `pnpm --filter @lowland/site build:windows` writes them
to `apps/site/build/windows`. App directories contain their entry point,
HTML and TypeScript. The small C programs use [lib/http.h](lib/http.h)
for a port-zero listener, bounded requests and writes. Each process owns
the routes it serves. [lib](lib) also holds the shared CodeMirror setup,
file detection, [listboxes](lib/listbox.ts) and table controls. Apps bundle their own assets.

## Develop on Linux without a VM

The apps are ordinary Linux programs. Run `pnpm install` once at the repo
root, then from `apps/site`:

```sh
node scripts/native-build.ts            # every app, or name some
node scripts/native.ts files /tmp       # opens your browser
node scripts/native.ts --watch files /tmp
```

[native.ts](../../scripts/native.ts) sets `LOWLAND_DISPLAY` to a Unix socket,
runs the command with the built apps first on `PATH`, and exits with its
status. Its page shows the program's windows side by side. Closing the page
closes them. `--watch` rebuilds an app you have built when you save it, and starts
the command again in the same page. `--no-open` only prints the URL. A shell works as the
command too, for running several apps in turn.

The build needs `cc`, `esbuild`, `git` and OpenSSL's headers, and
fetches the pinned sources it lacks into `build/native/src`. On NixOS, build
Terminal inside `nix-shell -p openssl`. Installer only makes sense in a guest.

Native apps act on your own files as you. They listen on loopback, unlike in
a guest, and refuse requests from other sites. Other users of the computer
can still connect to them.

Terminal starts a login shell, which reads your computer's own profile. If
that replaces `PATH`, run `terminal bash` to keep the built apps on it.

[native-address.test.ts](../../scripts/native-address.test.ts) checks address
parsing. [native.test.ts](../../scripts/native.test.ts) drives the built apps.
Run both with `node --test`. Set `CHROMIUM` to use an installed browser.

## Who owns a view

```text
Browser boot page       Linux
  │                       /etc/session
  └─ Workspace  ◀──────── workspace
       ├─ Terminal ◀───── terminal ── PTY ── sh
       ├─ Files    ◀───── files
       │   └─ Preview ◀──   ├─ preview ./README.md
       └─ Edit     ◀────────└─ edit ./README.md
```

The arrows show where a process presents its document. Files presents
Preview inside its own inspector. Choosing Edit releases that preview and
gives the editor the enclosing display address. The manager chooses a split
or a new workspace. Both commands inherit the directory from Files and
receive an argument vector. Filenames never become shell source.

A parent app can accept an embedded view using the same functions as the
workspace. Pass the listener address to a guest process as `LOWLAND_DISPLAY`.
Here the guest already serves the two modules.

```ts
import { serve } from "/display/display.js";
import { connectView, session } from "/window.js";

async function start() {
  const app = await session();
  const display = await serve(app, view => {
    connectView(view, app, () => {});
    document.querySelector("main").append(view);
  });
}
void start();
```

Don't use a top-level `await` in a page that runs in a frame. Safari before
27 can freeze the whole browser page if the frame closes during one. The
build wraps the apps in this folder in an async function, so their own
scripts may use it.

For a sibling, request `await app.destination()` from the embedding parent.
It may decline by returning `undefined`. A fixed guest endpoint can accept
the address, as in [launch.cgi](launch.cgi). `display.close()` stops
accepting new views. `view.close()` releases one connection. Either side
can end it, and `view.closed` lets the parent remove its chrome.

[window.ts](window.ts) adds optional title, focus and close messages over a
per-frame port. A bare HTML page uses the URL as its initial identity. A
cooperating app can set its own title and restore its work surface.

```ts
import { decide } from "../lib/inline.js";

app.title("Draft", "edit");
app.onFocus(() => editor.focus());
app.onClose(async () => {
  if (!dirty) return app.close();
  const choice = await decide(footer, "Save changes to Draft?", "Discard", true);
  if (choice === "save") await saveAndClose();
  if (choice === "action") app.close();
});
```

An explicit close request gives the app a chance to ask. An app that embeds
others and sets no `onClose` passes the request on to those that did, and
stays open. Losing the parent
or the VM ends the connection immediately. Keyboard commands belong to the
focused document. No parent shortcut list crosses the port.

An inspector can tell its immediate parent which resource it is showing.
For example, after following a link from README.md, Preview sends
`app.title("Pipes.md", "preview", "guide/Pipes.md")`. Files resolves the third
argument from the directory where it started Preview. An empty string means
the original selection. Parents that only need a title can ignore the path.
Files and Terminal send the absolute path of their folder, and the
workspace starts a new shell in the focused pane's folder.

The workspace puts the title immediately after its iframe in DOM order.
Tab from the last control reaches the title and Shift+Tab goes back, even
on a plain page with no script. Enter asks the app to restore its preferred
control. Use `app.onFocus` for that step because focusing an iframe alone
doesn’t reliably restore a caret or selection.

## Commands follow focus

Register an action on the element that owns it. Use `document` for actions
that make sense anywhere in the app. To present commands when booted on
its own, pass the shared palette to the app’s existing session.

```ts
import { command, session } from "/window.js";
import { palette } from "/palette.js";

void session(palette);
const save = document.querySelector<HTMLButtonElement>("#save")!;
const remove = command(document, {
  label: "Save",
  enabled: () => !save.disabled,
  run: () => save.click(),
});
```

An element receives the request when it or a descendant has focus. Its
actions disappear when it leaves the tree. Call `remove()` to unregister
earlier. A label getter or an `enabled` predicate reads current state when
the palette opens. The predicate runs again before the action runs.
`shortcut` is a display hint for an existing binding.

```text
Preview → Files → Workspace    labels, hints and a private reply port
Preview ← Files ← Workspace    one choice or cancellation
```

Each session listens for Ctrl+Shift+Space and Ctrl/⌘+Shift+P in its own
document. Use the former if the browser reserves the latter. A parent
advertises support during the window handshake. The outermost participant
presents the combined list. The workspace button starts from the active
pane and requests the same snapshot down its focus path. Filtering runs
locally. Callbacks stay in their documents. The display server and boot
page have no command registry. Plain HTTP pages need no script and still
get the surrounding workspace actions from the button.

### Context menus

Pass the same command objects to [contextMenu](lib/menu.ts) for actions
on a particular object. For example, a chart can expose a subset of its
commands on secondary click.

```ts
import { command } from "../window.js";
import { contextMenu } from "../lib/menu.js";

const latest = {
  label: "Latest sample",
  menuLabel: "Latest",
  enabled: () => samples.length > 0,
  run: () => select(samples.length - 1),
};
command(chart, latest);
contextMenu(chart, () => [latest]);
```

The palette uses `label`. The menu can use a shorter `menuLabel` when
the target is obvious. Both share the same predicate and callback.

The menu builder runs when the menu opens. It receives the element under the
pointer or the active option for a keyboard request. Return an empty list
to keep the browser menu. The app presents its own menu, so a standalone
page needs no workspace or additional frame messages. An embedded menu
stays within the pane. See the [targeting rules](hig.md#context-menus).

## Launchers and file handlers

To appear under Applications, install a file such as
`/usr/share/applications/example.Monitor.desktop` alongside your executable.
The workspace reads the guest directory each time the menu opens. Selecting
an app runs it in `/root` with the workspace’s `LOWLAND_DISPLAY`.

```ini
[Desktop Entry]
Type=Application
Name=Monitor
Icon=system
Exec=processes
```

```text
Workspace menu → /cgi-bin/applications ─┐
                                       ├─ desktop.sh → executable → view
open file → mimeapps.list or fallback ─┘
```

The [reader](lib/desktop.sh) supports a small Desktop Entry subset. Use
one executable name or absolute path, optionally followed by `%f` or `%F`
for one local file. Use a wrapper script for other arguments. An app that
requires a file should set `NoDisplay=true` and list its types in `MimeType`.
Tools like Pick and Plot that expect a pipeline stay shell commands.

Files and the shell's `open path` both use the guest's [xdg-open](open).
Directories default to Files and regular files to Preview. To open text
files in Edit, put this in `~/.config/mimeapps.list` (or in
`$XDG_CONFIG_HOME/mimeapps.list` if set).

```ini
[Default Applications]
text/plain=land.low.Edit.desktop;
```

The first installed handler for the detected type wins. Types come from a
short extension list. Unknown files use `application/octet-stream`. Use
`open` alone to pipe data to Preview and `view` for guest URLs.

## Data and limits

- **Pick** buffers at most 4 MiB or 100,000 records. Space-separated search
  terms match in any order. Arrows move the selection, Enter accepts, and
  Escape clears the filter or cancels. The guest writes the original bytes
  with one delimiter. `-0` uses NUL on both sides. Cancellation and empty
  input return status 1 without writing.
- **Plot** accepts one column of values, or x followed by up to six series.
  Separate numbers with spaces, tabs or commas. An optional first row names
  the columns. Blank lines and lines beginning with `#` are ignored. Hover,
  tap, or use the arrows to inspect a sample. End returns to the latest
  sample. It stops at 100,000 rows or the first malformed row.
- **Terminal** starts a shell or command on a new PTY. The server opens the
  slave in the child after creating a session. Binary WebSocket messages
  carry PTY bytes. Text messages carry size changes and acknowledge parsed
  output. The command’s exit closes the view and returns its exit status.
  Closing the view hangs up the PTY.
  Copy with Ctrl+Shift+C, paste with Ctrl+Shift+V and search the scrollback
  with Ctrl+Shift+F, or use ⌘C, ⌘V and ⌘F on a Mac. Ctrl+C always reaches
  the program. Ctrl/⌘-click a link to open a browser tab. A guest
  `localhost` address opens at its public `PORT.localhost.low.land` name.
- **Processes** reads Linux `/proc`. Filter by name or command line,
  sort by CPU, then select a row to see its parent, working directory and
  open files. CPU measures the change in user and system ticks between
  samples. One fully occupied core is 100%. **End process** requests a
  graceful exit with SIGTERM via a pidfd. The process may continue running.
- **Files** uses the process working directory. Enter opens a directory or
  file, Backspace goes up, and typing selects a name. Returning to the list
  from a shell or editor refreshes the directory and keeps the selection.
  Symbolic links show their targets. Wider panes add UTC modification
  time. Hover a filename for its numeric UID:GID.
  **+** creates a folder or opens a new file in Edit. Rename with F2. Enter commits a name and Escape or blur cancels.
  Delete confirms the selection, including the contents of directories.
  Both actions check the listed device and inode before changing a name.
  **Open** and double-click run `xdg-open` with a literal path. Enter
  opens files the same way and navigates into directories. The eye button
  toggles the preview pane in this window. The pane follows selection
  using Preview regardless of the default handler. On touch the pane
  starts enabled. Space previews the current file. Right arrow enters it.
  Keyboard focus starts on the first row. Ctrl/Command-click toggles an
  item, Shift extends a range, and dragging a selected row transfers the
  group. A conflict leaves that entry alone and the rest continue.
  Drop files or folders from the desktop to import them. Files writes
  one top-level item at a time in a private staging directory, in chunks
  of at most 1 MiB. Download saves a regular file to the computer.
  Downloading a folder or selection produces one tar archive.
  Between panes, the source captures the pointer. The parent translates
  coordinates and forwards the drop to a sibling that opted in. The two
  Files documents agree on the destination over a one-use MessagePort.
  Only the source calls renameat2 with RENAME_NOREPLACE. Ctrl or Option
  requests a copy. For a move across filesystems, a successful copy
  leaves the source in place and reports that to the user.
  Reopen a file to inspect an updated copy. Special files are listed but
  cannot be opened.

## Edit

`edit FILE` opens one CodeMirror editor in the caller’s working directory.
Save with Ctrl/⌘ S, or save and return to the shell with Ctrl/⌘ Enter.
Click the line and column readout to go to a line. Find opens search and replace.
The filename and shell shebang select syntax
highlighting. The demo’s interactive login shell reads [its profile](../../../../experiments/windows/guest/profile),
which defaults to `EDITOR=edit` and `PAGER=preview`. Edit accepts a single
path. Programs can wait for the editor to close, just as they would with vi.

A missing file is created on the first save. The [guest process](edit/edit.c)
serves its own page and a single `/file` resource. A PUT stages the new
contents beside the file, checks that the current contents still match the
last read or save, then replaces the file. If another program changed it,
the editor keeps your draft open. Copy the draft before discarding it.
The check does not lock out concurrent writers.

Edit accepts regular UTF-8 files up to 4 MiB. It preserves a UTF-8 BOM,
uses the first line ending throughout the file on save, and keeps ordinary
permission bits. It refuses symbolic and hard links. Saved files live
inside this VM and disappear when the page reloads.

## Preview

`preview [-t extension] [file | -]` reads a file or standard input. Use
Ctrl/⌘ F to search, the command menu to toggle line wrapping, `g` and
`G` to jump to the start and end, and `q` to close.

Text streams in as the writer produces it. Once input ends, Preview can
render Markdown, HTML, CSV and TSV. Choose Source to inspect the original text and
Page or Table to return to the rendered view. If you already scrolled through the incoming
text, Preview leaves you in Source.

Recognised code opens in read-only CodeMirror. Rendered documents and tables
start fetching the reader in the background and build the source view on
first use. Preview and Edit share language detection,
highlighting and styles at build time. Each package serves its own assets.
Plain text and live pipes use the browser’s native text selection and search.

- Use an extension to override detection. For example, `preview -t html`
  renders a piped HTML fragment, `preview -t py` highlights Python, and
  `preview -t txt` forces plain text.
- Otherwise, text files use their extension. For pipes and extensionless
  files, Preview looks for a Git or unified diff header, an HTML doctype or
  root element, a Markdown heading followed by a blank line, or at least
  three consistently sized comma- or tab-separated rows. Ambiguous input
  stays plain text.
- The guest configures Git to send plain text to its pager. Preview colours
  additions and deletions using the same grammar as Edit for `.patch` and
  `.diff` files. Both apps also highlight SQLite queries in `.sql` files.
- In Markdown, relative links open regular files in the same pane. A path is
  relative to the file containing the link, or the command’s directory for
  piped input. Back or Alt+Left returns to the previous page. Inside Files,
  the selection and Edit follow the document. See the [guest guide](../../../../experiments/windows/guest/README.md).
- Fenced examples use the editor’s language parsers and colours. Unlabelled
  blocks, unknown languages and blocks over 65,536 characters stay plain text.
- Markdown runs in a sandbox with an opaque origin. Only Preview’s navigation
  script receives a CSP nonce. HTML is scriptless and cannot follow local
  links. Fragment links jump within the document and HTTP and HTTPS links
  open in a fresh browser context. External subresources stay disabled. Use
  `view http://localhost:8081/file.html` for a live page.
- Tables use the first record as headings. Click a heading to sort. The number beside each record is its first source line. Select
  a row and choose Source to see that record highlighted, including quoted
  newlines. Table returns to the same sort and selection. Use Up and
  Down on a row number to move the selection.
  The limits are 10,000 data rows and 50,000 cells. `table` runs
  `preview -t tsv`. `processes` uses the same table UI for live guest data.
- PNG, JPEG, GIF and WebP use signature detection. Click the image to switch
  between fitting the pane and actual size. A NUL in the initial sample
  selects hex for other binary files. Text and hex stop at 4 MiB and 64 KiB
  respectively. Images must fit in 16 MiB.

Each invocation serves one input stream on its own guest port. Closing
the view releases the reader, even on a quiet pipe. No temporary file
is created. `command | open` also runs Preview.
