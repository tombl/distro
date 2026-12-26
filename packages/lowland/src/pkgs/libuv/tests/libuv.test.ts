// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { suite } from "../../../../test/pkgs/suite.ts";
import { file, host, tree } from "../../../build/index.ts";
import { lib, libuv, pkgconf } from "../../index.ts";
import { patches } from "../recipe.ts";
import pin from "../source.json" with { type: "json" };

test("libuv passes its own tests", async (t) => {
  const { options } = await fixture(t);
  const runner = host(new URL("./runner.patch", import.meta.url));
  const log = await suite(
    pin,
    {
      name: "libuv-check",
      src: lib.source(pin, { patches: [...patches, runner] }),
      // One test starts 34 threads, and each gets a stack of 8 MiB.
      maxMemory: 1024 ** 3,
      // Left out:
      // - what continues in a child made by fork()
      // - fs_statfs, as the build directory is in memory and has no size
      // - pipe_write_cancel_after_close, which writes 1 MiB to fill a pipe:
      //   with pages of 64 KiB, a pipe holds that much
      build: `
        ifconfig lo up
        echo "root:x:0:0:root:/root:/bin/sh
        nobody:x:65534:65534:nobody:/:/bin/false" | sed 's/^ *//' >/etc/passwd
        echo "root:x:0:
        nobody:x:65534:" | sed 's/^ *//' >/etc/group
        echo "127.0.0.1 localhost" >/etc/hosts
        echo "options timeout:1 attempts:1" >/etc/resolv.conf
        export UV_RUN_AS_ROOT=1
        # A process takes 65 ms to start, and one test tries to start 400 in the
        # 5 seconds a test can take.
        export UV_TEST_TIMEOUT_MULTIPLIER=10
        sed -i -e '/fork_/d; /pipe_close_stdout_read_stdin/d' \\
          -e '/fs_statfs/d; /pipe_write_cancel_after_close/d' test/test-list.h
        : >test/test-fork.c
        : >test/test-pipe-close-stdout-read-stdin.c
        # semaphore_1 expects a new thread to have run after 100 ms, which it may
        # not have on a busy machine.
        sed -i 's/uv_sleep(100)/uv_sleep(2000)/' test/test-semaphore.c
        ./configure
        make -j"$CORES" test/run-tests
        ./test/run-tests >"$out/log" 2>&1 || { grep -A 12 '^not ok' "$out/log" || true; tail -n 20 "$out/log"; exit 1; }
      `,
    },
    options,
  );
  assert.doesNotMatch(log, /^not ok/m);
  const planned = Number(log.match(/^1\.\.(\d+)$/m)?.[1]);
  assert.ok(planned > 450);
  assert.equal(log.match(/^ok \d+/gm)?.length, planned);
});

test("a program links with libuv, and runs a command and a thread", async (t) => {
  const { options } = await fixture(t);
  const program = file(`#include <stdio.h>
#include <uv.h>

static void work(uv_work_t *req) { *(int *)req->data = 42; }
static void worked(uv_work_t *req, int status) { printf("work %d %d\\n", status, *(int *)req->data); }
static void closed(uv_process_t *process, int64_t status, int signal) {
	printf("exit %d %d\\n", (int)status, signal);
	uv_close((uv_handle_t *)process, NULL);
}

int main(void)
{
	char *args[] = { "sh", "-c", "pwd; exit 3", NULL };
	uv_stdio_container_t stdio[2] = { { .flags = UV_IGNORE }, { .flags = UV_INHERIT_FD, .data.fd = 1 } };
	uv_process_options_t options = {
		.file = "sh", .args = args, .cwd = "/usr", .exit_cb = closed, .stdio = stdio, .stdio_count = 2,
	};
	uv_process_t process;
	uv_work_t req;
	int answer = 0;

	setvbuf(stdout, NULL, _IONBF, 0);
	req.data = &answer;
	if (uv_queue_work(uv_default_loop(), &req, work, worked)) return 1;
	if (uv_run(uv_default_loop(), UV_RUN_DEFAULT)) return 1;
	if (uv_spawn(uv_default_loop(), &process, &options)) return 1;
	return uv_run(uv_default_loop(), UV_RUN_DEFAULT);
}
`);
  const log = await suite(
    pin,
    {
      name: "libuv-program",
      src: tree({ "/program.c": program }),
      buildDeps: [libuv(), pkgconf()],
      build: `
        cc -o program program.c $(pkg-config --static --cflags --libs libuv)
        ./program >"$out/log"
      `,
    },
    options,
  );
  assert.equal(log, "work 0 42\n/usr\nexit 3 0\n");
});
