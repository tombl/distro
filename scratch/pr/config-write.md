**Merge this only after the display device has landed in tombl/distro, and move the kernel pin to it only together with the input device's PR.** It adds a call from the kernel to the host, so a host without that call can't start this kernel.

A guest can now have a keyboard, a mouse and a touchscreen, as `/dev/input/event*`. The kernel's own virtio-input driver runs them, unchanged.

That driver learns a device's name, keys and axes by asking: it writes a question to the device's config space and reads the answer back. The host never heard about the write, so every answer was empty. The kernel now tells the host and waits until it has answered, in the same way as it waits for a reset.

## Proof

The same test program in a Node guest with a keyboard, a pointer and a touchscreen:

| | Only the drivers enabled | This branch |
|---|---|---|
| Names | empty | "Lowland keyboard", "Lowland pointer", "Lowland touchscreen" |
| Kinds of event each device reports | none | keys; keys, wheel and position; keys and position |
| Key press, pointer move, click, wheel, finger down | nothing arrives | each arrives with the right code and value |

The host side was the input device from tombl/distro's `gui/virtio-gpu`, on the host code of https://github.com/tombl/distro/pull/613.

With the new host call added to that host code, tombl/distro's 125 guest integration tests, its LTP filesystem test and its kcmp kselftest pass. Without it, the machine fails to boot with a `LinkError` that names `config_written`.

The kernel grows from 6,288,811 to 6,303,249 bytes (gzipped, from 2,135,723 to 2,154,450).

## Risks

- **Every config write now waits for the host**, on all virtio devices. That is at least 50 µs each. Drivers write there only while setting up or when a setting changes, not for each request.
- **https://github.com/tombl/linux/pull/121 turns `CONFIG_INPUT` off**, because no guest had input devices. Whichever lands second has to keep it on. The rest of that PR still fits.
- **It conflicts with https://github.com/tombl/linux/pull/162 in `defconfig`**, because both remove `# CONFIG_VIRTIO_MENU is not set`. That one goes first, and I will update this branch then.
