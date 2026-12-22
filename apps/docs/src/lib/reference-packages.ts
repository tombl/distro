// The reference documents the one published package, lowland, in a section
// per subpath. The facade's section carries the package README.
export const referenceSections = [
  {
    slug: "lowland",
    name: "lowland",
    entrypoints: ["lowland"],
    readme: true,
    description: "The machine and guest APIs together and the lowland command line.",
    groups: [],
  },
  {
    slug: "machine",
    name: "lowland/machine",
    entrypoints: ["lowland/machine"],
    readme: false,
    description: "Linux virtual machines, their virtio devices, and networks.",
    groups: [
      {
        title: "Boot a machine",
        description: "Configure CPUs and boot assets, start Linux, and control its lifecycle.",
        symbols: [
          "bootMachine",
          "BootMachineOptions",
          "Machine",
          "MachineExit",
          "InitramfsArchive",
          "ExecCacheOptions",
        ],
      },
      {
        title: "Attach devices",
        description: "Add block storage, consoles, filesystems, entropy, networks, and sockets.",
        symbols: [
          "Device",
          "blockDevice",
          "BlockStorage",
          "BlockDeviceOptions",
          "memoryStorage",
          "blobStorage",
          "StorageOptions",
          "consoleDevice",
          "ConsoleDevice",
          "entropyDevice",
          "fileSystemDevice",
          "FS",
          "FSAttributes",
          "FSCreateContext",
          "FSDirectoryEntry",
          "FSDeviceOptions",
          "FSSetAttributes",
          "FSStat",
          "FSTimestamp",
          "networkDevice",
          "NetworkDevice",
          "NetworkDeviceOptions",
          "vsockDevice",
          "VsockConnection",
          "VsockDevice",
          "VsockListener",
        ],
      },
      {
        title: "Run devices in workers",
        description: "Serve a device from a worker so its storage I/O stays off the main thread.",
        symbols: ["Endpoint", "serveDevice", "serveDeviceError", "workerDevice"],
      },
      {
        title: "Implement a virtio device",
        description: "Connect a driver and its queues to a machine.",
        symbols: [
          "virtioDevice",
          "VirtioDevice",
          "VirtioTransport",
          "VirtioDriver",
          "Virtqueue",
          "VirtqueueBuffer",
          "VirtqueueChain",
        ],
      },
      {
        title: "Handle errors",
        description:
          "The errno error of guest system calls and filesystem backends, and kernel panics.",
        symbols: ["SystemError", "ErrnoCode", "MachinePanicError"],
      },
    ],
  },
  {
    slug: "network",
    name: "lowland/network",
    entrypoints: ["lowland/network", "lowland/node"],
    readme: false,
    description: "In-memory Ethernet and IPv4 hosts, network services and adapters.",
    groups: [
      {
        title: "Exchange Ethernet frames",
        description:
          "Join ports to a learning switch. A machine's networkDevice takes the same switch.",
        symbols: ["ethernetNetwork", "EthernetNetwork", "EthernetPort", "MacAddress"],
      },
      {
        title: "Add an IPv4 host",
        description: "Connect to peers, listen for traffic or forward it to a handler.",
        symbols: [
          "ipv4Host",
          "IPv4Host",
          "IPv4HostOptions",
          "Binding",
          "NetworkAddress",
          "TcpConnection",
          "TcpConnectOptions",
          "TcpSession",
          "TcpHandler",
          "UdpConnection",
          "UdpConnectOptions",
          "UdpSession",
          "UdpHandler",
          "UdpDatagram",
        ],
      },
      {
        title: "Configure guests and resolve names",
        description: "Run DHCP and DNS on the same IPv4 host or on different hosts.",
        symbols: [
          "dhcpServer",
          "DhcpServer",
          "DhcpServerOptions",
          "dnsServer",
          "DnsServer",
          "DnsServerOptions",
        ],
      },
      {
        title: "Translate HTTP and Fetch",
        description: "Handle HTTP requests with Fetch or send Fetch requests to a TCP server.",
        symbols: ["httpToFetch", "fetchToHttp"],
      },
      {
        title: "Forward through Node sockets",
        description: "Import the TCP and UDP handlers from lowland/node.",
        symbols: ["nodeTcpProxy", "nodeUdpProxy", "NodeProxyOptions"],
      },
    ],
  },
  {
    slug: "guest",
    name: "lowland/guest",
    entrypoints: ["lowland/guest", "lowland/node", "lowland/browser"],
    readme: false,
    description: "A bootable Linux guest with processes and files, and its host adapters.",
    groups: [
      {
        title: "Start a guest",
        description: "Attach the agent and open a session after the kernel starts.",
        symbols: ["guestAgent", "GuestAgent", "Guest", "PowerOptions", "Mount", "RunResult"],
      },
      {
        title: "Run processes",
        description: "Execute programs, stream their output, inspect exits, and send signals.",
        symbols: [
          "SpawnOptions",
          "RunOptions",
          "ChildProcess",
          "CommandStatus",
          "exitCode",
          "Signal",
          "StdioSpec",
          "TerminalSize",
        ],
      },
      {
        title: "Work with files",
        description: "Read, write, inspect, and traverse the guest filesystem.",
        symbols: [
          "FileSystem",
          "FileData",
          "FsFile",
          "FileInfo",
          "DirEntry",
          "OpenOptions",
          "WriteFileOptions",
          "MkdirOptions",
          "SeekMode",
        ],
      },
      {
        title: "Mount filesystems",
        description: "Attach and detach filesystems inside the running guest.",
        symbols: ["MountOptions", "Unmount", "MountFlags", "UnmountFlags"],
      },
      {
        title: "Open disk storage",
        description: "Attach files in Node and origin private files in a browser worker.",
        symbols: ["fileStorage", "opfsStorage"],
      },
      {
        title: "Share host directories",
        description:
          "Expose a host directory to the guest. Import NodeFS from lowland/node and BrowserFS from lowland/browser.",
        symbols: ["NodeFS", "NodeFSOptions", "BrowserFS"],
      },
      {
        title: "Handle errors",
        description:
          "A broken connection to the guest agent. A failed system call is a SystemError from lowland/machine.",
        symbols: ["ProtocolError"],
      },
    ],
  },
  {
    slug: "image",
    name: "lowland/image",
    entrypoints: ["lowland/image", "lowland/image/build"],
    readme: false,
    description: "The canonical system image, and a builder for your own.",
    groups: [
      {
        title: "Attach an image",
        description: "Open the bundled image as read-only block storage.",
        symbols: ["rootImage"],
      },
      {
        title: "Build an image",
        description:
          "Build an image from apk packages and host files in Node. Import buildImage from lowland/image/build.",
        symbols: [
          "buildImage",
          "BuildImageOptions",
          "ImageFile",
          "ImageFormat",
          "ImageCompression",
        ],
      },
    ],
  },
] as const;

export type ReferenceSection = (typeof referenceSections)[number];

// Every export is documented once, on the page of the section that groups it.
// Another section that re-exports it links there instead.
export const referenceHomes: ReadonlyMap<string, string> = (() => {
  const homes = new Map<string, string>();
  for (const section of referenceSections) {
    for (const group of section.groups) {
      for (const symbol of group.symbols) {
        const home = homes.get(symbol);
        if (home) throw new Error(`${symbol} is grouped in both ${home} and ${section.slug}`);
        homes.set(symbol, section.slug);
      }
    }
  }
  return homes;
})();

export function referenceSymbolId(name: string): string {
  return name.replaceAll(/[^a-zA-Z0-9_-]/g, "-");
}

export function referenceGroupId(name: string): string {
  return name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/(^-|-$)/g, "");
}
