// SPDX-License-Identifier: MIT

// Preloaded into `lowland run`, so that a guest reaches a test's server at
// 198.51.100.1. The server listens on loopback, which a guest cannot address,
// and the Nix sandbox has no other address to listen on.
import { syncBuiltinESMExports } from "node:module";
import net, { type NetConnectOpts, type TcpNetConnectOpts } from "node:net";

const connect = net.createConnection;
net.createConnection = ((options: NetConnectOpts) => {
  const { host } = options as TcpNetConnectOpts;
  return connect(host === "198.51.100.1" ? { ...options, host: "127.0.0.1" } : options);
}) as typeof net.createConnection;
syncBuiltinESMExports();
