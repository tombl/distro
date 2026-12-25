# Guest windows

This is the browser harness for the [guest apps](../../apps/site/src/windows/readme.md).
Start at the repository root, with the kernel and guest agent
[in place](../../contributing.md#building-and-running).

```sh
pnpm install
pnpm --filter=lowland build
pnpm --filter=@lowland/workspace-tests start
```

This builds the images the first time, and again when a guest app changes.

Open [localhost:5590](http://localhost:5590/).
Refreshing starts a fresh VM and discards its
writable layer.

## What to try

```sh
files
preview README.md
edit notes.txt
ls /etc | pick
seq 100 | awk '{print $1, sin($1/6), cos($1/6)}' | plot
processes
sqlite3 -header -csv :memory: < guide/commands.sql | preview -t csv
```

The default session is a terminal inside **Workspace**. A foreground app
returns to the prompt when you close it. Add `&` to keep the prompt. Try
`find /usr/share -type f -print0 | pick -0 | xargs -0 -r preview` to
inspect one of the installed files. Use `files /usr/share` to browse.
Choose a document to inspect it, or use the terminal button to open a
shell in that directory.

To browse the [included guide](guest/README.md), run `files`, turn on the
preview pane with the eye button, select **README.md** and follow **Using
pipes**. The folder and selected filename follow each link. Back retraces
your steps within the reader. A click selects. Double-click or press Enter
to enter a folder or open a file in its default application. On a touch
screen, one tap opens a folder.

Drag a title to an edge to split, to the strip to detach, or over another
tab to see its layout. Escape cancels. Double-click a split pane title to
maximise or restore it. On a phone, new panes open in new workspaces. The
number on a tab lets you switch between existing panes if they no longer fit.

In a terminal or editor, press **Esc** then **Tab** to let the browser leave
the text. Tab past any remaining controls. The ring around a pane means its
title has focus. Use the arrows to move, Space to maximise or restore,
Page Up and Page Down to switch workspaces, Delete to request close, and
Enter to return to the app. For a plain HTML page, Shift+Tab from the
title goes back to the page’s last control.

## What boots

The browser loads Linux, shows the boot log and passes a display address to
`/etc/session`. That executable presents the first and only top-level view.
The same host runs all five images, which [images.ts](images.ts) describes.

| Image | Purpose |
| --- | --- |
| [Workspace](http://localhost:5590/) | Default tabbed terminal and split panes |
| [Terminal](http://localhost:5590/?image=term) | Run an app inside a terminal with no manager |
| [Tiles](http://localhost:5590/?image=tiles) | Minimal alternate manager with Notes and System |
| [Notes](http://localhost:5590/?image=notes) | A single app as the whole session |
| `bare.erofs` | Test fixture for the display protocol without the demo session |

The small [guest fixtures](guest) exercise plain forms, multiple managers
and nested displays. Run `notes --form` for a form-only client or `notes`
for a client with a dirty indicator and keyboard save. Both edit the same
file. Run `workspace` in a shell for another independent manager.

## Networking and tests

The harness serves the boot page on port 5590, with relays for guest ports
8080 and 8081 on 5591 and 5592. The browser needs a secure context. Use
localhost for development. The local server also allocates eight ephemeral
relay origins. Each is leased to one dynamic guest port until its last
view closes. A subsequent process may reuse browser storage on that origin.
Keep durable state in Linux. A deployment can supply its own comma-separated
`ORIGINS` list, in the same order, with a different number of dynamic origins.

Run the browser checks from the repository root. Substitute `firefox` or
`webkit` for `chromium` to change engine.

```sh
pnpm --filter=@lowland/workspace-tests build
pnpm --filter=@lowland/workspace-tests test --project=chromium
```

The [browser tests](tests) run real commands inside the guest. They cover
the display, workspace interactions, terminal, documents and pipe tools.
The pure [layout](../../apps/site/src/windows/workspace/layout.test.mjs)
and [plot](../../apps/site/src/windows/plot/data.test.mjs) tests run with
`pnpm --filter=@lowland/site test`, beside the [display](../../apps/site/src/display/readme.md) tests.
