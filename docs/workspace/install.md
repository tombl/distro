# Install to disk

By default this machine starts fresh every time the page loads. Installing
gives it a disk stored in your browser, so files, installed packages and
settings survive reloads.

[Home](../README.md) · [The workspace](README.md)

## Install

Open the menu at the top right, search for **Install Lowland to disk**,
choose the disk size and press **Install**. Once it finishes, choose
**Restart from disk**. The installed workspace starts with a single shell.
Open Preview from the menu to return to this manual.

The installer first checks that your browser has room for the disk, then asks
it to keep the disk. If the browser won't promise that, the installer says
what can help. You can still install.

Installation creates a fresh system. It doesn't copy files from the temporary
session. Export anything you want to keep before restarting.

You can also install from the shell.

```sh
install-lowland
```

The default disk is 128 MiB. To allocate 2 GiB instead, run this command on a blank disk.

```sh
install-lowland --size 2G
```

Sizes are whole MiB or GiB, at least `64M`. When it finishes, run `reboot`.
The next boot, and every reload after it, starts from the disk.

## What to expect

- The disk lives in this site's browser storage, on this device, in this
  browser profile. Clearing site data deletes it.
- One tab at a time can use the disk. Another tab says the disk is in use and
  boots a temporary machine instead.
- If the install is interrupted, for example by closing the tab, the next boot
  says so. Run `install-lowland --retry` to start again at the same size.

## Add an app icon

The browser's **Install** or **Add to Home Screen** action gives Lowland
its own window. Until you install to disk, opening the app starts a temporary
machine with the installer beside the shell.

In Chrome, Edge and Firefox the app shares the browser's disk. In Safari, an
app on the Home Screen or in the Dock has storage of its own, so add the app
first and install to disk from there.

## Check where you booted from

```sh
cat /proc/cmdline
grep -q ' / ext4 ' /proc/mounts && echo "booted from disk"
```

## Configure the next boot

On an installed machine, edit `/boot/boot.json` and run `reboot`. For example,
to use two CPUs and show more kernel messages, save this file.

```json
{"cpus": 2, "cmdline": ["loglevel=6"]}
```

Both settings are optional. The default uses up to four CPUs, depending on
the browser. Choose between one and four. Each string in `cmdline` adds a
kernel argument. An empty object restores the defaults.
