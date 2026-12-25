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
