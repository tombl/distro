import { FitAddon, Terminal } from "./vendor/xterm/dist.js";
import { guestAgent, serialUsbDevice } from "lowland/guest";
import {
  blockDevice,
  bootConsole,
  bootMachine,
  consoleDevice,
  entropyDevice,
} from "lowland/machine";
import { FakeSerialPort, FakeUsbDevice } from "./fakes.js";

const term = new Terminal({ convertEol: true, fontFamily: "monospace", fontSize: 14 });
const fit = new FitAddon();
term.loadAddon(fit);
term.open(document.querySelector("#terminal"));
fit.fit();

let type;
const input = new ReadableStream({
  start(controller) {
    type = (text) => controller.enqueue(new TextEncoder().encode(text));
    term.onData(type);
  },
});
// Copied, because xterm keeps the bytes after the guest has reused them.
const output = () =>
  new WritableStream({
    write: (chunk) => new Promise((resolve) => term.write(Uint8Array.from(chunk), resolve)),
  });

const console_device = consoleDevice(input, output());
const resize = () => {
  fit.fit();
  console_device.resize(term.cols, term.rows);
};
resize();
new ResizeObserver(resize).observe(document.querySelector("#terminal"));

async function root_device() {
  const response = await fetch("rootfs.erofs");
  if (!response.ok) throw new Error(`the root filesystem did not load: ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return blockDevice({
    capacity: bytes.byteLength,
    read(offset, target) {
      const source = bytes.subarray(offset, offset + target.byteLength);
      target.set(source);
      return source.byteLength;
    },
  });
}

/** A board that answers lines of text, as many microcontrollers do. */
function fake_board() {
  let line = "";
  return new FakeSerialPort((data, port) => {
    for (const character of new TextDecoder().decode(data)) {
      port.send(character === "\r" ? "\r\n" : character);
      if (character !== "\r" && character !== "\n") line += character;
      else if (line) {
        port.send(line === "temp" ? "21.5 C\r\n" : `unknown command: ${line}\r\n`);
        line = "";
      }
    }
  });
}

const kinds = {
  serial: {
    api: navigator.serial,
    name: "Web Serial",
    request: () => navigator.serial.requestPort(),
    fake: fake_board,
    async attach(guest, port) {
      const attachment = await guest.attachUsb(serialUsbDevice(port));
      port.addEventListener("disconnect", () => attachment.detach());
      return attachment;
    },
    describe: () => "The port is /dev/ttyACM0 in Linux.",
    commands: ["microcom -s 115200 /dev/ttyACM0", "stty -F /dev/ttyACM0", "lsusb"],
  },
  usb: {
    api: navigator.usb,
    name: "WebUSB",
    request: () => navigator.usb.requestDevice({ filters: [] }),
    fake: () => new FakeUsbDevice(),
    async attach(guest, device) {
      const attachment = await guest.attachUsb(device);
      navigator.usb?.addEventListener("disconnect", (event) => {
        if (event.device === device) void attachment.detach();
      });
      return attachment;
    },
    describe: (device) => `${device.productName || "The device"} is plugged into Linux.`,
    commands: ["lsusb -t", "lsusb -v 2>/dev/null | less", "dfu-util -l"],
  },
};

function connect_section(guest, section) {
  const kind = kinds[section.dataset.kind];
  const status = section.querySelector(".status");
  const buttons = section.querySelectorAll("[data-connect]");
  if (!kind.api) {
    section.querySelector("[data-connect=real]").disabled = true;
    status.textContent = `This browser has no ${kind.name}. The fake one still works.`;
  }
  for (const button of buttons) {
    button.onclick = async () => {
      try {
        const device = await (button.dataset.connect === "real" ? kind.request() : kind.fake());
        status.textContent = "Connecting…";
        const attachment = await kind.attach(guest, device);
        status.textContent = kind.describe(device);
        for (const other of buttons) other.hidden = true;
        const extras = kind.commands.map((command) => {
          const suggestion = document.createElement("button");
          suggestion.className = "try";
          suggestion.textContent = command;
          suggestion.onclick = () => {
            type(`${command}\r`);
            term.focus();
          };
          return suggestion;
        });
        const unplug = document.createElement("button");
        unplug.textContent = "Unplug";
        unplug.onclick = () => attachment.detach();
        extras.push(unplug);
        section.append(...extras);
        await attachment.closed.catch(() => {});
        for (const extra of extras) extra.remove();
        for (const other of buttons) other.hidden = false;
        status.textContent = "Unplugged.";
      } catch (error) {
        // The browser rejects with NotFoundError when nothing was chosen.
        status.textContent = error.name === "NotFoundError" ? "Nothing chosen." : `${error}`;
      }
    };
  }
}

const machine_status = document.querySelector("#machine");
try {
  const guest = guestAgent();
  await bootMachine({
    cpus: Math.min(navigator.hardwareConcurrency, 4),
    args: ["loglevel=4"],
    plugins: [bootConsole(output()), await root_device(), guest, console_device, entropyDevice()],
  });
  await guest.exec(["sh", "-c", "exec setsid cttyhack sh -l </dev/hvc0 >/dev/hvc0 2>&1"], {
    cwd: "/root",
    env: { TERM: "xterm-256color", PS1: "# " },
  });
  for (const section of document.querySelectorAll("section")) connect_section(guest, section);
  // For tests, and for the browser console.
  Object.assign(globalThis, { guest, term, serialUsbDevice });
  machine_status.textContent = "Linux is running.";
} catch (error) {
  machine_status.textContent = `${error}`;
  throw error;
}
