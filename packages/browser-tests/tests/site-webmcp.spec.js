import { expect, test } from "@playwright/test";

// A minimal stand-in for the browser's WebMCP registry, shaped like the
// ChatGPT/Chromium `document.modelContext` API: registerTool(tool, { signal })
// with the signal withdrawing the tool. Test-only; the page feature-detects
// it exactly as it would a native implementation.
function installModelContext() {
  const tools = new Map();
  const log = [];
  Object.defineProperty(document, "modelContext", {
    configurable: true,
    value: {
      async registerTool(tool, { signal } = {}) {
        if (tools.has(tool.name)) throw new DOMException("duplicate tool", "InvalidStateError");
        if (signal?.aborted) throw signal.reason;
        tools.set(tool.name, tool);
        log.push(["register", tool.name]);
        signal?.addEventListener("abort", () => {
          tools.delete(tool.name);
          log.push(["unregister", tool.name]);
        });
      },
    },
  });
  window.__webmcp = { tools, log };
}

const call = (page, name, input) =>
  page.evaluate(
    async ([name, input]) => {
      const tool = window.__webmcp.tools.get(name);
      if (!tool) return { missing: name };
      try {
        return { ok: await tool.execute(input, { signal: new AbortController().signal }) };
      } catch (error) {
        return { error: `${error.name}: ${error.message}` };
      }
    },
    [name, input],
  );

test("registers machine tools after boot, runs them, and withdraws them on shutdown", async ({
  page,
}) => {
  test.setTimeout(240_000);
  page.on("pageerror", (error) => console.log(`browser error: ${error.stack ?? error}`));
  page.on("dialog", (dialog) => dialog.dismiss());
  await page.addInitScript(installModelContext);
  await page.goto("/?webgl=0");

  // Nothing is registered while the kernel boots.
  expect(await page.evaluate(() => window.__webmcp.tools.size)).toBe(0);
  await expect(page.locator("#machine-tools-status")).toHaveText(/Waiting/);

  await expect
    .poll(() => page.evaluate(() => [...window.__webmcp.tools.keys()]), { timeout: 120_000 })
    .toEqual(["run", "read_file", "write_file", "list_directory", "stop_process", "machine_info"]);
  await expect(page.locator("#machine-tools-status")).toHaveText(/document\.modelContext/);

  const definitions = await page.evaluate(() =>
    Object.fromEntries(
      [...window.__webmcp.tools.values()].map((t) => [t.name, t.annotations.readOnlyHint]),
    ),
  );
  expect(definitions).toEqual({
    run: false,
    read_file: true,
    write_file: false,
    list_directory: true,
    stop_process: false,
    machine_info: true,
  });

  // The first registered tool is immediately usable: registration waited for the agent.
  const echo = await call(page, "run", { argv: ["echo", "hello", "agent"] });
  expect(echo.ok).toMatchObject({
    exit_code: 0,
    stdout: "hello agent\n",
    stderr: "",
    timed_out: false,
  });

  const fail = await call(page, "run", { argv: ["sh", "-c", "echo oops >&2; exit 3"], cwd: "/" });
  expect(fail.ok).toMatchObject({ exit_code: 3, stdout: "", stderr: "oops\n" });

  const stdin = await call(page, "run", { argv: ["tr", "a-z", "A-Z"], stdin: "shout\n" });
  expect(stdin.ok.stdout).toBe("SHOUT\n");

  // Not `yes | head`: the guest agent currently starts children with SIGPIPE
  // ignored, so the writer would spin on EPIPE forever.
  const big = await call(page, "run", {
    argv: ["sh", "-c", "head -c 200000 /dev/zero | tr '\\0' x"],
  });
  expect(big.ok.truncated).toBe(true);
  expect(big.ok.stdout).toMatch(/\n\[\.\.\. \d+ bytes truncated \.\.\.\]\n/);
  expect(big.ok.stdout.length).toBeLessThan(70_000);

  const slow = await call(page, "run", { argv: ["sleep", "30"], timeout_seconds: 1 });
  expect(slow.ok).toMatchObject({ timed_out: true, exit_code: null });

  // A grandchild holding stdout open does not keep run waiting.
  const detached = await call(page, "run", { argv: ["sh", "-c", "sleep 30 & echo parent-done"] });
  expect(detached.ok).toMatchObject({ exit_code: 0, stdout: "parent-done\n", timed_out: false });

  expect((await call(page, "run", { argv: "ls" })).error).toMatch(
    /ToolInputError: argv must be an array/,
  );
  expect((await call(page, "run", { argv: ["ls"], rm: true })).error).toMatch(/unknown field: rm/);
  expect((await call(page, "read_file", { path: "relative" })).error).toMatch(/must match/);

  const write = await call(page, "write_file", {
    path: "/tmp/agent/nested/hello.sh",
    content: "#!/bin/sh\necho from-script\n",
    executable: true,
  });
  expect(write.ok).toMatchObject({ bytes_written: 27 });
  expect((await call(page, "run", { argv: ["/tmp/agent/nested/hello.sh"] })).ok.stdout).toBe(
    "from-script\n",
  );

  const read = await call(page, "read_file", { path: "/tmp/agent/nested/hello.sh" });
  expect(read.ok).toMatchObject({
    size: 27,
    truncated: false,
    content: "#!/bin/sh\necho from-script\n",
  });

  await call(page, "write_file", { path: "/tmp/agent/bin", content: "AP8A", encoding: "base64" });
  expect((await call(page, "read_file", { path: "/tmp/agent/bin" })).error).toMatch(
    /not valid UTF-8/,
  );
  expect(
    (await call(page, "read_file", { path: "/tmp/agent/bin", encoding: "base64" })).ok.content,
  ).toBe("AP8A");
  expect((await call(page, "read_file", { path: "/tmp/missing" })).error).toMatch(/ENOENT/);

  const list = await call(page, "list_directory", { path: "/tmp/agent" });
  expect(list.ok.entries).toEqual([
    { name: "bin", type: "file", size: 3 },
    { name: "nested", type: "directory", size: null },
  ]);

  const server = await call(page, "run", {
    argv: ["sh", "-c", "echo started; exec sleep 300"],
    background: true,
  });
  const { pid } = server.ok;
  expect(server.ok.running).toBe(true);
  const info = await call(page, "machine_info", {});
  expect(info.ok.kernel).toMatch(/^Linux version/);
  expect(info.ok.memory_total_mib).toBeGreaterThan(0);
  expect(info.ok.background_processes).toEqual([
    expect.objectContaining({ pid, running: true, stdout_tail: "started\n" }),
  ]);
  const stopped = await call(page, "stop_process", { pid });
  expect(stopped.ok).toMatchObject({ pid, running: false, signal: "SIGTERM", stdout: "started\n" });
  expect((await call(page, "stop_process", { pid })).error).toMatch(
    /not started in the background/,
  );

  // Every call is visible to the human.
  await expect(page.locator("#agent-activity li")).toHaveCount(8);
  await expect(page.locator("#agent-activity li").last()).toContainText("stop_process");

  // The HTML fallback drives the same tools.
  await page.locator("#machine-tools summary").click();
  const form = page.locator('form[data-machine-tool="run"]');
  await form.locator('input[name="command"]').fill("echo via-form | tr a-z A-Z");
  await form.locator("button").click();
  await expect(form.locator("output")).toContainText('"stdout": "VIA-FORM\\n"');

  // Teardown: tools are withdrawn, and a stale reference fails cleanly.
  await page.evaluate(() => {
    window.__staleRun = window.__webmcp.tools.get("run");
    window.machine.close();
  });
  await expect.poll(() => page.evaluate(() => window.__webmcp.tools.size)).toBe(0);
  await expect(page.locator("#machine-tools-status")).toHaveText(/withdrawn/);
  const stale = await page.evaluate(() =>
    window.__staleRun.execute({ argv: ["true"] }).then(
      () => "resolved",
      (error) => error.message,
    ),
  );
  expect(stale).toMatch(/no longer running/);
  await expect(form.locator("button")).toBeDisabled();
});

test("leaves the page working without WebMCP", async ({ page }) => {
  test.setTimeout(240_000);
  page.on("dialog", (dialog) => dialog.dismiss());
  await page.goto("/?webgl=0");
  await expect(page.locator("#machine-tools-status")).toHaveText(/no WebMCP/, { timeout: 120_000 });
  await page.locator("#machine-tools summary").click();
  const form = page.locator('form[data-machine-tool="list_directory"]');
  await form.locator('input[name="path"]').fill("/etc");
  await form.locator("button").click();
  await expect(form.locator("output")).toContainText('"name": "resolv.conf"');
});
