import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import {
  bootMachine,
  type BlockStorage,
  consoleDevice,
  createNetwork,
  entropyDevice,
  fileSystemDevice,
  guestFetchHandler,
  hostFetchNetwork,
  type MachinePluginInput,
} from "lowland/machine";
import { guestAgent, MountFlags, type GuestBoot } from "lowland/guest";
import { BrowserFS } from "lowland/browser";
import { serveGuest } from "@lowland/bridge-site/client";
import { openSession } from "./storage.ts";

const terminalElement = document.querySelector<HTMLElement>("[data-terminal]");
const placeholderElement = document.querySelector<HTMLElement>("[data-terminal-placeholder]");
let activeTerminal: Terminal | undefined;

function reportError(error: unknown) {
  console.error(error);
  const message = [
    "The machine could not start.",
    "",
    String(error),
    "",
    "Continue with the documentation or inspect the source.",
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

const recovery = parameters.live === "1";
const session = await openSession(recovery);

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

/**
 * Boots the installed system, whose ext4 root lives in a worker that owns the
 * persistent file, so it is a device rather than a mount table source.
 */
async function bootInstalled(guest: GuestBoot) {
  for (const [type, path] of [
    ["proc", "/proc"],
    ["sysfs", "/sys"],
    ["devpts", "/dev/pts"],
  ]) {
    await guest.fs.mkdir(path, { recursive: true });
    await guest.mount(type, path, { type });
  }
  await guest.fs.mkdir("/sysroot");
  await guest.mount(await guest.disk("root"), "/sysroot", { type: "ext4" });
  for (const name of ["dev", "proc", "sys"]) {
    await guest.mount(`/${name}`, `/sysroot/${name}`, {
      flags: MountFlags.MOVE,
    });
  }
  await guest.switchRoot();
}

const network = createNetwork(hostFetchNetwork({ fetch: (request) => fetch(request) }));
const installedRoot = session.mode === "installed" ? session.disk : undefined;
const installDisk =
  session.mode === "install" || session.mode === "retry" ? session.disk : undefined;
const bootDirectory = session.mode === "live" ? undefined : session.boot;
// The live system boots the published image beneath a temporary overlay. The
// image's /init prints the welcome and runs the console shell, and its exit
// powers the machine off.
const guest = installedRoot
  ? guestAgent({ boot: bootInstalled, init: ["/init"] })
  : guestAgent({
      mounts: [
        {
          path: "/",
          source: await openLiveDisk(),
          type: "erofs",
          mode: "overlay",
        },
      ],
      init: ["/init"],
    });
const networkAttachment = network.attach();

const args: string[] = [];
if (installDisk) args.push("lowland.install=1");
if (session.mode === "retry") args.push("lowland.retry=1");
if (cmdline) args.push(cmdline);

const plugins: MachinePluginInput[] = [guest, ttyConsole];
if (installDisk) plugins.push(installDisk);
plugins.push(entropyDevice());
if (bootDirectory) {
  plugins.push(
    fileSystemDevice(new BrowserFS(bootDirectory), {
      tag: "boot",
      cache: false,
    }),
  );
}
if (installedRoot) plugins.push(installedRoot);
plugins.push(networkAttachment);

await bootMachine({
  cpus: cpuCount,
  args,
  plugins,
});

if (bootDirectory) {
  await guest.fs.mkdir("/boot", { recursive: true });
  await guest.mount("boot", "/boot", { type: "virtiofs" });
}
terminalElement.setAttribute("aria-busy", "false");
termFit.fit();

if (location.origin === "https://low.land") {
  serveGuest({
    hub: "https://hub.localhost.low.land",
    fetch: (port) => guestFetchHandler(networkAttachment, { port }),
  });
}
