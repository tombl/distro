# Lowland

This browser tab runs a Linux kernel compiled to WebAssembly. The terminal
and this manual are programs on the same machine. On a small screen, use
the pane count in the tab to switch between them.

Reloading the page starts a fresh machine and clears your files, unless you
[install Lowland to disk](workspace/install.md).

## Try it

Try one command at a time. Close the pane it opens to return to the prompt.

```sh
uname -a
ls /etc | pick
seq 80 | awk '{print sin($1 / 6)}' | plot
ps | preview
```

**Pick** prints the line you choose. **Plot** charts a column of numbers as it
arrives. **Preview** shows a file or a pipe, and is what you are reading now.

## Find your way

| I want to… | Read |
| --- | --- |
| Use the terminal, files and panes | [The workspace](workspace/README.md) |
| Copy a shell one-liner | [Shell recipes](workspace/recipes.md) |
| Keep my files across reloads | [Install to disk](workspace/install.md) |
| Run Linux from my own JavaScript | [The library](library/README.md) |
| Copy a JavaScript snippet | [Library recipes](library/recipes.md) |
| Look up a function or type | [API reference](reference/README.md) |
| Understand how it is built | [Developing Lowland](development/README.md) |

## Getting around

- Press **Ctrl+Shift+P** (**⌘⇧P** on Mac) or **Ctrl+Shift+Space** to search
  commands for the focused pane.
- Drag a pane's title to dock it somewhere else.
- In Preview, relative links open in place. **Alt+Left** goes back and **q**
  closes the pane.
- Open this guide again with `preview /usr/share/doc/lowland/README.md`.

## What's in the box

BusyBox, apk and the graphical tools in [the workspace](workspace/README.md).
Install more tools with `apk add`. For example, try filtering JSON with `jq`.

```sh
apk add jq
echo '{"hello":"world"}' | jq .hello
```

Lowland is open source under the MIT licence, with the Linux kernel under
GPL-2.0. Source: <https://github.com/tombl/distro>.
