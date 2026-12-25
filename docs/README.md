# Lowland documentation

Start with the [`lowland` package](../packages/lowland/README.md), which shows how
to boot a machine and run a program in it.

- [Files and disks](recipes/files.md): move files in and out, share a directory,
  and serve a disk from anywhere.
- [Programs](recipes/programs.md): run them, feed them, stream them, stop them.
- [Devices](recipes/devices.md): write a virtio device or a filesystem in
  JavaScript.
- [Package recipes](packages.md): build software from source, and make images.
- [Architecture](architecture.md): how the parts fit together.

The API reference is made from the comments in the source. To read it, run
`pnpm build` in `packages/lowland`, then `pnpm check` in `docs`, and open
`docs/reference/README.md`.
