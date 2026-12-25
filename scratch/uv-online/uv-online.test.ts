// uv against the real PyPI, with a host-built uv: run from ~/quick after quick.sh uv
import test from "node:test";
import { networkDevice } from "/home/user/quick/packages/lowland/src/devices/index.ts";
import { natNetwork } from "/home/user/quick/packages/lowland/src/node/index.ts";
import { busybox, python3, uv, lib, caCertificates } from "/home/user/quick/packages/lowland/src/pkgs/index.ts";
import { fixture } from "/home/user/quick/packages/lowland/test/pkgs/fixture.ts";
import { boot } from "/home/user/quick/packages/lowland/test/pkgs/guest.ts";
test("pypi", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), python3(), uv(), caCertificates()), options, { cpus: 4, devices: [networkDevice(natNetwork(), { dhcp: true })] });
  const r = await guest.run(["sh", "-c", process.env.SCRIPT!], { cwd: "/tmp", env: { HOME: "/tmp", UV_CACHE_DIR: "/tmp/cache", PATH: "/usr/bin:/bin:/usr/sbin:/sbin", UV_PYTHON_DOWNLOADS: "never" } });
  const d = new TextDecoder(); console.log(JSON.stringify(r.status), d.decode(r.stdout), d.decode(r.stderr));
});
