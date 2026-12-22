# Lowland

Lowland runs Linux in a browser tab or a Node.js process. It is a real Linux
kernel compiled to WebAssembly, running programs compiled to WebAssembly.
Nothing emulates a PC. You can use it as a small computer in a tab, or embed
it in your own app as a sandbox with files, disks and a network.

If you are reading this in a terminal pane at [low.land](https://low.land),
this tab is one of those machines. Reloading the page starts a fresh one and
clears your files, unless you [install Lowland to disk](workspace/install.md).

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
Install more tools with `apk add`:

```sh
apk add jq
echo '{"hello":"world"}' | jq .hello
```

Press **Ctrl+Shift+P** (**⌘⇧P** on Mac) or **Ctrl+Shift+Space** to search
commands for the focused pane. In Preview, links open in place, **Alt+Left**
goes back and **q** closes the pane. Open this page again with
`preview /usr/share/doc/lowland/README.md`.

## Find your way

| I want to… | Read |
| --- | --- |
| Use the terminal, files and panes | [The workspace](workspace/README.md) |
| Copy a shell one-liner | [Shell recipes](workspace/recipes.md) |
| Keep my files across reloads | [Install to disk](workspace/install.md) |
| Run Linux from my own JavaScript | [Recipes](recipes/README.md) |
| Look up a function or type | [API reference](reference/README.md) |
| Know what will not work, or what is safe | [Limits and security](limits.md) |
| Change Lowland itself | [Developing Lowland](development/README.md) |

## How it works

Lowland adds a `wasm` architecture to the Linux kernel. Where a kernel on real
hardware would use privileged instructions, this one calls JavaScript, for
example to start a worker or notify a disk. Each thread runs in its own
worker, and `cpus` sets how many of them can run at once.

Your code hands the machine its devices: disks, network cards, shared
directories. One of them is the guest agent, a small program that Linux runs
as PID 1. It lets JavaScript mount disks, start programs and work with files
inside the machine.

Lowland is open source under the MIT licence, with the Linux kernel under
GPL-2.0. Source: <https://github.com/tombl/distro>.
