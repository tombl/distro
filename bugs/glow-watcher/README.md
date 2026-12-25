# glow's reader panics when it can't watch files

glow 3.1.0 opens a file in its reader and then stops with a nil pointer
dereference, if the system won't give it a file watcher. A guest does that,
because its kernel has no inotify. The bug is glow's: it happens on x86-64 Linux
too, when a user has no inotify instances left.

`initWatcher()` in `ui/pager.go` logs the error from `fsnotify.NewWatcher()` and
carries on, which leaves `m.watcher` nil. `watchFile()` then calls
`m.watcher.Add()`. `unwatchFile()` would do the same with `Remove()`. The code of
`initWatcher()` was the same on glow's `master` branch on 25 December 2026.

## Show it on ordinary Linux

With glow 3.1.0 installed, in a terminal:

```sh
mkdir notes && echo '# Trees' >notes/first.md
unshare -Ur sh -c 'echo 0 >/proc/sys/user/max_inotify_instances; glow notes'
```

Press Enter to open the file. The limit applies only to that command. glow shows
the file, then prints this and exits with 1:

```
Caught panic:

runtime error: invalid memory address or nil pointer dereference
...
github.com/fsnotify/fsnotify.(*Watcher).Add(...)
	github.com/fsnotify/fsnotify@v1.9.0/fsnotify.go:314
charm.land/glow/v3/ui.(*pagerModel).watchFile(0x114afb56a008)
	charm.land/glow/v3/ui/pager.go:750 +0x55
```

Without the `echo`, the file stays open, and `q` quits with status 0.

## In a guest

The stock kernel gives the same panic. On a kernel with `CONFIG_INOTIFY_USER`,
glow opens the file, shows changes to it and quits normally, with no patch.
Rendering a page without the reader, as in `glow <first.md`, works on both.

## The libuv and gmp bugs

Their patches describe them:

- libuv's thread function, in `thread-type.patch` on `packages/libuv`
- gmp's `gmp_sscanf()` and `gmp_fscanf()`, in `scanf-types.patch`, and its
  `t-nextprime` test, in `nextprime.patch`, both on `packages/gmp`
