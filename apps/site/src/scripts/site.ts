import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import {
  blockDevice,
  bootMachine,
  type BlockStorage,
  consoleDevice,
  type Device,
  entropyDevice,
  fileSystemDevice,
  networkDevice,
} from "lowland/machine";
import { guestAgent, MountFlags, type Guest } from "lowland/guest";
import {
  dhcpServer,
  dnsServer,
  ethernetNetwork,
  fetchToHttp,
  httpToFetch,
  ipv4Host,
} from "lowland/network";
import { BrowserFS } from "lowland/browser";
import { serveGuest } from "@lowland/bridge-site/client";
import { guestFetch, openSession } from "./storage.ts";

const terminalElement = document.querySelector<HTMLElement>("[data-terminal]");
const placeholderElement = document.querySelector<HTMLElement>("[data-terminal-placeholder]");
let activeTerminal: Terminal | undefined;

function reportError(error: unknown, heading = "The machine could not start.") {
  console.error(error);
  const message = [
    heading,
    "",
    String(error),
    "",
    "Open /?live=1 to start with your local disk offline.",
  ].join("\n");
  // Before hydration, replace the static handoff. Afterwards, append the
  // failure to the same terminal history as the loading message.
  if (placeholderElement?.isConnected) placeholderElement.textContent = message;
  else activeTerminal?.write(`\r\n${message}\r\n`);
}

addEventListener("error", (event) => reportError(event.error));
addEventListener("unhandledrejection", (event) => reportError(event.reason));

if (!(terminalElement instanceof HTMLElement)) throw new Error("the terminal element is missing");

const parameters = Object.fromEntries(new URLSearchParams(location.search));
const cpuCount = Math.max(1, Math.min(navigator.hardwareConcurrency || 1, 4));
const handoffDelay = parameters.handoff === "slow" ? 1000 : 0;

// The delay is a visual-test hook. Production initializes xterm immediately.
if (handoffDelay > 0) await new Promise((resolve) => setTimeout(resolve, handoffDelay));

// xterm needs resolved colors rather than CSS color functions such as
// light-dark(). A short-lived element lets the browser resolve each shared
// theme variable for the active color scheme.
function resolveColor(variable: string) {
  const probe = document.createElement("span");
  probe.style.color = `var(${variable})`;
  document.body.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
}

function terminalTheme() {
  return {
    background: resolveColor("--code-background"),
    foreground: resolveColor("--terminal-foreground"),
    cursor: resolveColor("--terminal-cursor"),
    cursorAccent: resolveColor("--code-background"),
    selectionBackground: resolveColor("--terminal-selection-background"),
    selectionForeground: resolveColor("--terminal-selection-foreground"),
    black: resolveColor("--terminal-black"),
    red: resolveColor("--terminal-red"),
    green: resolveColor("--terminal-green"),
    yellow: resolveColor("--terminal-yellow"),
    blue: resolveColor("--terminal-blue"),
    magenta: resolveColor("--terminal-magenta"),
    cyan: resolveColor("--terminal-cyan"),
    white: resolveColor("--terminal-white"),
    brightBlack: resolveColor("--terminal-bright-black"),
    brightRed: resolveColor("--terminal-bright-red"),
    brightGreen: resolveColor("--terminal-bright-green"),
    brightYellow: resolveColor("--terminal-bright-yellow"),
    brightBlue: resolveColor("--terminal-bright-blue"),
    brightMagenta: resolveColor("--terminal-bright-magenta"),
    brightCyan: resolveColor("--terminal-bright-cyan"),
    brightWhite: resolveColor("--terminal-bright-white"),
  };
}

const term = new Terminal({
  convertEol: true,
  cursorBlink: true,
  drawBoldTextInBrightColors: false,
  fontFamily: getComputedStyle(terminalElement).fontFamily,
  fontSize: 15,
  theme: terminalTheme(),
});
activeTerminal = term;
// The browser tests read the whole buffer, scrollback included.
Object.assign(window, { terminal: term });
const termFit = new FitAddon();

term.loadAddon(termFit);
// Populate xterm before attaching it, so its first visible paint is identical
// to the static no-JavaScript state. Boot output then appends to this buffer.
await new Promise<void>((resolve) => term.write(placeholderElement?.textContent ?? "", resolve));
placeholderElement?.remove();
term.open(terminalElement);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  term.options.theme = terminalTheme();
});
termFit.fit();
addEventListener("resize", () => {
  termFit.fit();
});

if (parameters.webgl !== "0") {
  try {
    term.loadAddon(new WebglAddon());
  } catch (error) {
    console.warn(error);
  }
}
if (!window.crossOriginIsolated) throw new Error("This page is not cross-origin isolated.");

const { cmdline = "" } = parameters;
const stdin = new ReadableStream({
  start(controller) {
    term.onData((data) => controller.enqueue(data));
  },
}).pipeThrough(new TextEncoderStream());

const toTerminal = (data: string | ArrayLike<number>) =>
  new Promise<void>((resolve) =>
    term.write(typeof data === "string" ? data : Uint8Array.from(data), resolve),
  );

const stdout = new WritableStream({
  write: toTerminal,
});
const ttyConsole = consoleDevice(stdin, stdout);
const resizeConsole = () => ttyConsole.resize(term.cols, term.rows);
term.onResize(resizeConsole);
resizeConsole();

async function openLiveDisk(): Promise<BlockStorage> {
  const manifestResponse = await fetch("/rootfs.erofs.json");
  if (!manifestResponse.ok) {
    throw new Error(`failed to fetch rootfs manifest: ${manifestResponse.status}`);
  }
  const { sha, size } = await manifestResponse.json();
  const url = `/rootfs-${sha}.erofs`;
  const chunkSize = 256 * 1024;
  const chunks = new Map<number, Promise<Uint8Array>>();
  let whole: Uint8Array | undefined;

  const loadChunk = (index: number): Promise<Uint8Array> => {
    if (!chunks.has(index)) {
      chunks.set(
        index,
        (async () => {
          const start = index * chunkSize;
          const end = Math.min(start + chunkSize, size);
          const response = await fetch(url, {
            headers: { Range: `bytes=${start}-${end - 1}` },
          });
          if (response.status === 200) {
            whole = new Uint8Array(await response.arrayBuffer());
            if (whole.byteLength !== size) throw new Error("rootfs has the wrong size");
            return whole.subarray(start, end);
          }
          if (response.status !== 206) {
            throw new Error(`failed to fetch rootfs range: ${response.status}`);
          }
          const data = new Uint8Array(await response.arrayBuffer());
          if (data.byteLength !== end - start) throw new Error("short rootfs range response");
          return data;
        })(),
      );
    }
    return chunks.get(index)!;
  };

  return {
    capacity: size,
    async read(offset: number, target: Uint8Array) {
      const length = target.byteLength;
      if (offset < 0 || length < 0 || offset + length > size) {
        throw new RangeError("rootfs read is outside the disk");
      }
      if (whole) {
        target.set(whole.subarray(offset, offset + length));
        return length;
      }
      const first = Math.floor(offset / chunkSize);
      const last = Math.floor((offset + length - 1) / chunkSize);
      const loaded = await Promise.all(
        Array.from({ length: last - first + 1 }, (_, index) => loadChunk(first + index)),
      );
      for (let index = 0; index < loaded.length; index++) {
        const chunkIndex = first + index;
        const chunkStart = chunkIndex * chunkSize;
        const from = Math.max(offset, chunkStart);
        const to = Math.min(offset + length, chunkStart + loaded[index].byteLength);
        target.set(loaded[index].subarray(from - chunkStart, to - chunkStart), from - offset);
      }
      return length;
    },
  };
}

async function mountLiveSystem(guest: Guest) {
  // The installer formats /dev/vdb. Verify both identities before starting it.
  if ((await guest.fs.readTextFile("/sys/block/vda/serial")) !== "live") {
    throw new Error("Expected the live system on /dev/vda");
  }
  if (
    session.mode === "install" &&
    (await guest.fs.readTextFile("/sys/block/vdb/serial")) !== "install"
  ) {
    throw new Error("Expected the installation disk on /dev/vdb");
  }
  await guest.fs.mkdir("/lower");
  await guest.mount("/dev/vda", "/lower", { type: "erofs", flags: MountFlags.RDONLY });
  await guest.fs.mkdir("/rw");
  await guest.mount("tmpfs", "/rw", { type: "tmpfs" });
  await guest.fs.mkdir("/rw/upper");
  await guest.fs.mkdir("/rw/work");
  await guest.mount("overlay", "/system", {
    type: "overlay",
    data: "lowerdir=/lower,upperdir=/rw/upper,workdir=/rw/work",
  });
  for (const [path, mode] of [
    ["/system/run", "0755"],
    ["/system/tmp", "1777"],
  ]) {
    await guest.fs.mkdir(path, { recursive: true });
    await guest.mount("tmpfs", path, { type: "tmpfs", data: `mode=${mode}` });
  }
}

const session = await openSession(parameters.live === "1");
let liveDisk: BlockStorage | undefined;
if (session.mode !== "installed") {
  try {
    liveDisk = await openLiveDisk();
  } catch (error) {
    // Release the exclusive OPFS handle before reporting the failed boot.
    if (session.mode === "install") await session.disk.virtio.close();
    throw error;
  }
}

const lan = ethernetNetwork();
const router = ipv4Host(lan, "192.0.2.1/24");
const dhcp = dhcpServer(router, { dns: [router.address] });
const dns = dnsServer(router, { resolve4: () => [router.address] });
const http = router.listenTcp(
  80,
  httpToFetch((request) => guestFetch(session, request)),
);
const nic = networkDevice(lan, { dhcp: true });
const agent = guestAgent();

const args: string[] = [];
if (session.mode === "live") args.push(`lowland.disk=${session.reason}`);
if (session.mode === "installed") {
  // A reload cuts power. Keep buffered I/O, but start writeback after
  // half a second so small edits can reach disk between journal commits.
  args.push("sysctl.vm.dirty_expire_centisecs=50", "sysctl.vm.dirty_writeback_centisecs=50");
}
if (cmdline) args.push(cmdline);

const devices: Device[] = [agent, ttyConsole, entropyDevice(), nic];
if (liveDisk) devices.push(blockDevice(liveDisk, { serial: "live" }));
if (session.mode !== "live") {
  devices.push(session.disk, fileSystemDevice(new BrowserFS(session.boot), { tag: "boot" }));
}

const machine = await bootMachine({ cpus: cpuCount, args, devices });
void machine.exited.then((exit) => {
  http.close();
  dns.close();
  dhcp.close();
  router.close();
  lan.close();
  term.options.disableStdin = true;
  term.options.cursorBlink = false;
  if (exit.reason === "crash") reportError(exit.error, "The machine stopped unexpectedly.");
  // Resolve the boot files again. Installation can change the boot medium.
  if (exit.reason === "reboot") location.reload();
});
try {
  const guest = await agent.init(machine);
  await guest.fs.mkdir("/system");
  if (session.mode === "installed") {
    await guest.mount("/dev/vda", "/system", { type: "ext4", data: "commit=1" });
  } else {
    await mountLiveSystem(guest);
  }
  await guest.enterRoot("/system");
  if (session.mode !== "live") {
    await guest.fs.mkdir("/boot", { recursive: true });
    await guest.mount("boot", "/boot", { type: "virtiofs" });
  }

  // Give /init the console directly so cttyhack can start the login shell.
  const tty = await guest.fs.open("/dev/console", { read: true, write: true });
  const init = await guest
    .spawn(["/init"], {
      env: { HOME: "/", TERM: "linux" },
      stdio: [tty, tty, tty],
    })
    .finally(() => tty.close());
  // An explicit poweroff or reboot can tear down the session first.
  void init.status
    .then(
      () => guest.shutdown(),
      () => machine.exited,
    )
    .catch(reportError);
} catch (error) {
  await machine[Symbol.asyncDispose]();
  throw error;
}
terminalElement.setAttribute("aria-busy", "false");
termFit.fit();
term.focus();

if (location.origin === "https://low.land") {
  const address = await dhcp.addressOf(nic, { signal: AbortSignal.timeout(10_000) });
  serveGuest({
    hub: "https://hub.localhost.low.land",
    fetch: (port) => fetchToHttp(({ signal }) => router.connect(address, { port, signal })),
  });
}
