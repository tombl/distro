// SPDX-License-Identifier: MIT

// Downloads crates from crates.io, so it only runs with `pnpm test:pkgs:online`.
// A new version of a crate can break it.

import assert from "node:assert/strict";
import test from "node:test";
import { networkDevice } from "../../../src/devices/index.ts";
import { natNetwork } from "../../../src/node/index.ts";
import { ported_crates } from "../../../src/pkgs/rust/crates.ts";
import { caCertificates, lib } from "../../../src/pkgs/index.ts";
import { merge } from "../../../src/build/index.ts";
import { fixture } from "../fixture.ts";
import { boot } from "../guest.ts";

const MAIN = `use std::sync::Arc;

#[derive(serde::Serialize)]
struct Report {
    token: usize,
    same_pid: bool,
    time_size: usize,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut poll = mio::Poll::new()?;
    let waker = Arc::new(mio::Waker::new(poll.registry(), mio::Token(7))?);
    std::thread::spawn(move || waker.wake());
    let mut events = mio::Events::with_capacity(1);
    poll.poll(&mut events, None)?;
    let token = events.iter().next().unwrap().token().0;

    let pid = rustix::process::getpid().as_raw_nonzero().get();
    let same_pid = pid == unsafe { libc::getpid() };
    let time_size = size_of::<libc::time_t>();
    println!("{}", serde_json::to_string(&Report { token, same_pid, time_size })?);
    Ok(())
}
`;

test("cargo adds, downloads and builds crates, in versions that work here", async (t) => {
  const { options } = await fixture(t);
  const network = natNetwork();
  const root = merge(lib.rustenv(), caCertificates());
  const guest = await boot(t, root, options, {
    cpus: 4,
    devices: [networkDevice(network, { dhcp: true })],
  });
  await guest.sh(`
    mkdir -p /root /etc
    grep nameserver /proc/net/pnp > /etc/resolv.conf
    cargo new --quiet app && cd app
    cargo add --quiet mio --features os-poll,net
    cargo add --quiet serde --features derive
    cargo add --quiet rustix --features process
    cargo add --quiet serde_json libc
  `);
  await guest.fs.writeTextFile("/tmp/app/src/main.rs", MAIN);
  await guest.sh("cd app && cargo build --quiet");
  assert.equal(
    await guest.text(["/tmp/app/target/debug/app"]),
    '{"token":7,"same_pid":true,"time_size":8}\n',
  );

  // The lock file is one that works anywhere.
  const lock = await guest.fs.readTextFile("/tmp/app/Cargo.lock");
  assert.doesNotMatch(lock, /patch/);
  for (const crate of ["libc", "mio", "rustix"]) {
    const [, version] = new RegExp(`name = "${crate}"\nversion = "(.*)"`).exec(lock)!;
    assert.ok(
      ported_crates.some((port) => port.name === crate && port.version === version),
      `${crate} ${version}`,
    );
  }
});
