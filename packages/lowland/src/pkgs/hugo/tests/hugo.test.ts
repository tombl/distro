// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, hugo, lib } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

const FILES: Record<string, string> = {
  "hugo.toml": 'baseURL = "https://example.com/"\ntitle = "Trees"\ndisableKinds = ["taxonomy"]\n',
  "layouts/home.html":
    "<h1>{{ .Site.Title }}</h1>{{ range .Site.RegularPages }}<a href={{ .RelPermalink }}>{{ .Title }}</a>{{ end }}",
  "layouts/page.html": "{{ .Content }}",
  "content/oak.md": "---\ntitle: Oak\n---\nAn *old* one.\n\n```go\nfunc main() {}\n```\n",
};

test("hugo builds and serves a site", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), hugo()), options, { cpus: 2 });
  assert.match(await guest.text(["hugo", "version"]), new RegExp(`^hugo v${pin.version}\\b`));

  await guest.sh("mkdir -p site/layouts site/content; ip link set lo up");
  for (const [name, text] of Object.entries(FILES))
    await guest.fs.writeTextFile(`/tmp/site/${name}`, text);
  await guest.sh("cd site; HOME=/tmp hugo --minify");
  const read = (path: string) => guest.fs.readTextFile(`/tmp/site/public/${path}`);
  assert.match(await read("index.html"), /<h1>Trees<\/h1><a href=\/oak\/>Oak<\/a>/);
  assert.match(await read("oak/index.html"), /An <em>old<\/em> one\..*class=chroma|<pre/s);

  // The kernel has no inotify.
  const flags = ["--bind", "127.0.0.1", "--disableLiveReload", "--poll", "500ms"];
  await guest.spawn(["hugo", "server", ...flags], {
    cwd: "/tmp/site",
    env: { HOME: "/tmp" },
    stdio: ["null", "null", "null"],
  });
  await guest.listening(1313);
  await guest.sh("sed -i 's/old/tall/' site/content/oak.md");
  // The server sees the change and builds the page again.
  await guest.sh(
    "until wget -qO- http://127.0.0.1:1313/oak/ | grep -q '<em>tall</em>'; do sleep 0.2; done",
  );
});
