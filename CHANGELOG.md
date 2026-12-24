# Changelog

## [Unreleased]

The first release of [`lowland`](https://low.land), which runs Linux in a
browser tab or a Node.js process.

- `npx lowland run` runs a command in a fresh machine, or opens a shell.
  `npx lowland image` makes a root image for it from packages and files.
- `bootMachine()` and `guestAgent()` do the same from JavaScript, with disks,
  shared folders, terminals and networks.
- `npx lowland build` compiles software in machines and caches the results.
  `lowland/pkgs` has recipes to use or copy.
- It needs Node.js 24.20 or later on 24.x, or 26.7 or later. In browsers it
  needs Chrome or Edge 137, Firefox 131, or Safari 18.4, or later.

Start with the [manual](docs/README.md), and read its
[limits](docs/limits.md) before you rely on it.
