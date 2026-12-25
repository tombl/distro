# Guest applications

[Boot a local machine](../../../../packages/workspace-tests/readme.md) or read the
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

Use `view` directly to present a live URL. [packages.ts](packages.ts)
builds the guest packages. Their pages come from [one script](../../scripts/windows.ts),
which needs no Nix: `pnpm --filter @lowland/site build:windows` writes them
to `apps/site/build/windows`. App directories contain their entry point,
HTML and TypeScript. The small C programs use [lib/http.h](lib/http.h)
for a port-zero listener, bounded requests and writes. Each process owns
the routes it serves. [lib](lib) also holds the shared
[listboxes](lib/listbox.ts) and table controls. Apps bundle their own assets.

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

## Data and limits

- **Terminal** starts a shell or command on a new PTY. The server opens the
  slave in the child after creating a session. Binary WebSocket messages
  carry PTY bytes. Text messages carry size changes and acknowledge parsed
  output. The command’s exit closes the view and returns its exit status.
  Closing the view hangs up the PTY.
  Copy with Ctrl+Shift+C, paste with Ctrl+Shift+V and search the scrollback
  with Ctrl+Shift+F, or use ⌘C, ⌘V and ⌘F on a Mac. Ctrl+C always reaches
  the program. Ctrl/⌘-click a link to open a browser tab. A guest
  `localhost` address opens at its public `PORT.localhost.low.land` name.
