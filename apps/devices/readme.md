# Your devices in Linux

A page that lends your serial ports, USB devices and Bluetooth LE devices to a
Linux guest running in the browser. Your device stays on your computer: the
guest runs in the page, and the browser asks which device it may use.

**No real device has been tried yet.** Everything here has run against fake or
emulated devices only.

**Commands you type in the guest can write to a real device.** `dfu-util -D`
overwrites its firmware. Opening a serial port may restart a board.

## Open it

On x86-64 Linux with Nix:

```sh
nix run --accept-flake-config "github:tombl/distro/devices/bluetooth#devices"
```

Then open <http://localhost:8000>. With an empty Nix store, the first start took
6 minutes in one test: it downloads 1.6 GB and compiles the kernel. Later starts
take seconds.

**On a Mac or ARM Linux, don't use that command:** Nix would compile LLVM first.
Build the page on x86-64 Linux with `nix build .#devices`, and copy
`result/share/devices` and `apps/devices/serve.js` to the other computer. There,
run `node serve.js devices` and open <http://localhost:8000>. Browsers only offer
these devices on `localhost` or over HTTPS.

## Browser and system

Use desktop Chrome or Edge on macOS, Windows or Linux. Firefox 151 or later does
serial only. Safari does none of the three.

| System | USB | Serial |
| --- | --- | --- |
| macOS | No extra steps, according to Chrome's documentation | No extra steps known |
| Linux | Add the udev rule below, then replug the device | Your user needs access to the port, usually through the `dialout` group (`uucp` on Arch) |
| Windows | The device needs the WinUSB driver. [Zadig](https://zadig.akeo.ie) can install it, but it replaces the device's current driver. | The port's usual driver |

The udev rule goes in `/etc/udev/rules.d/50-webusb.rules`. Replace `xxxx` with the
device's vendor ID, which `lsusb` shows before the colon. Your user must be in the
`plugdev` group.

```
SUBSYSTEM=="usb", ATTR{idVendor}=="xxxx", MODE="0664", GROUP="plugdev"
```

## Which devices

- **Serial** should work with anything that shows up as a serial port: Arduino,
  ESP32, or FTDI, CP210x and CH340 adapters. Use the serial button for these, not
  the USB one, because the system's driver already holds them.
- **USB** should work with devices that no system driver has claimed: boards in DFU
  mode, debug probes, an Android phone with USB debugging on, vendor-specific
  gadgets.
- **The browser blocks** USB sticks, keyboards, mice, audio, webcams, hubs, smart
  cards, Bluetooth dongles and most security keys.

## Try a serial device

1. Under "Serial port", click "Choose a port", pick it, and click Connect. The page
   says "The port is /dev/ttyACM0 in Linux."
2. Click `microcom -s 115200 /dev/ttyACM0`. For another speed, type the command
   with that number.
3. You should see what the board prints, and what you type goes to the board.
   Ctrl+X leaves. An Arduino will probably restart when the port opens.

## Try a USB device

1. Under "USB device", click "Choose a device", pick it, and click Connect. The page
   says that it "is plugged into Linux."
2. Click `lsusb -t`. The device appears under `vhci_hcd`. `Class=[unknown]` is normal
   here.
3. Click `lsusb -v` to page through its descriptors. `q` quits.
4. For a board in DFU mode, click `dfu-util -l`. It lists the board's memory areas.

## Try a Bluetooth LE device

Chrome on Linux leaves Web Bluetooth off. It worked with an emulated device when
Chromium was started with `--enable-features=WebBluetooth
--enable-experimental-web-platform-features`.

1. If the device has services of its own, type their IDs first. The browser hides
   every service that the page doesn't name.
2. Under "Bluetooth LE device", click "Choose a device" and pick it. The page says
   that it "is in range of Linux" and gives its address there.
3. Click the `btgatt-client` command. It lists the device's services with their
   handles. `read-value` followed by a value handle, such as `read-value 0x0003`,
   reads one, and `help` lists the other commands.

## If something fails

The page shows the browser's error. "Access denied" usually means that the udev,
group or driver step above is missing. Each section also has a fake device, which
shows whether the page itself works.

Known limits:

- USB audio devices and cameras can't work, because isochronous transfers are
  refused.
- A new baud rate closes and reopens the port, which may restart some boards. CTS
  always reads as on.
- `btgatt-client` hangs while connecting after an interrupted `hcitool lescan`.

## Not tested

- WebUSB with any real device. Only Chromium's device chooser has been opened. The
  fake follows Chromium's rules.
- Serial with a real board. Chromium's own Web Serial opened a computer's built-in
  port and passed on the guest's speed and parity, but nothing was there to answer.
  Firefox's own passed data both ways with its mock port.
- Flashing tools that change speed midway.
- A real Bluetooth LE device.
- The page on macOS or Windows.

## Test scripts

`tests` holds the scripts that tried all this. They print what they saw for a person
to read, and CI doesn't run them. They were written for a prototype and use the
`guestAgent()` API from before #700.

| Script | What it does | Needs |
| --- | --- | --- |
| `page.cjs` | Fake serial port and USB device in Chromium, with screenshots | |
| `bluetooth.cjs` | Fake Bluetooth device in Chromium | |
| `engines.cjs` | All three fakes; takes `chromium`, `firefox` or `webkit` before the URL | |
| `firefox-serial.cjs`, `firefox-unplug.cjs` | Firefox's own Web Serial with its mock port | Firefox |
| `bluetooth-emulated.cjs` | Chromium's own Web Bluetooth with an emulated device | full Chromium in `CHROMIUM` |
| `chromium-serial.cjs` | Chromium's own Web Serial on `/dev/ttyS0`, clicking the real chooser at fixed screen positions | full Chromium in `CHROMIUM`, a 1280x800 X display, `xdotool`, `sudo`, access to the port |
| `bench.cjs` | Speed in Chromium | a page that serves `rootfs.nix` as `rootfs.erofs` |
| `usb-programs.ts`, `serial-programs.ts`, `bluetooth-programs.ts` | Guest programs under Node, without the page | `rootfs.nix`, built to `/tmp/devices-rootfs` |

Start the page, then run a script from the root of the repository in the environment
of the browser tests:

```sh
nix develop .#checks.x86_64-linux.browser-tests-check-firefox -c \
  node apps/devices/tests/engines.cjs firefox http://localhost:8000
```

`CHROMIUM` names a Chromium to use instead of Playwright's. Screenshots go to
`SHOTS`, or to the temporary directory.

[split.md](split.md) says how this branch divides into pull requests.
