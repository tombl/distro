p='probe.cjs'; s=open(p).read()
l='write("bootstrapped", performance.timeOrigin + performance.nodeTiming.bootstrapComplete);\n'
assert l in s; s=s.replace(l,'')
open(p,'w').write(s)
p='start.mjs'; s=open(p).read()
a=s.index('const before = Date.now();'); b=s.index('if (variant !== "plain") {')
s=s[:a]+'''// The guest's clock and Node's own start time are only as good as these two show.
await focus();
await page.keyboard.insertText(
  `clear; NODE_OPTIONS= node -e 'console.log("ready");process.stdin.once("data",()=>{const t=Date.now();console.log("clock",t,Math.round(t-performance.timeOrigin-performance.now()),"end");process.exit()})'`,
);
await page.keyboard.press("Enter");
await frame(".xterm-rows", (text) => /^\\s*ready/m.test(text), { limit: 15_000 });
const before = Date.now();
await page.keyboard.press("Enter");
const shell = await frame(".xterm-rows", (text) => /clock \\d+ -?\\d+ end/.test(text), { limit: 15_000 });
const after = Date.now();
const [, guest, origin] = /clock (\\d+) (-?\\d+) end/
  .exec((await shell.evaluate(() => document.querySelector(".xterm-rows").innerText)).replaceAll("\\u00a0", " "))
  .map(Number);

'''+s[b:]
s=s.replace('''  if (variant === "cache") await run(`kill -USR2 ${server}; sleep 1; du -sk /root/code-cache`);''','''  if (variant === "cache")
    console.log("code cache, KiB:", (await run(`kill -USR2 ${server}; sleep 1; du -sk /root/code-cache`)).match(/(\\d+)\\/root\\/code-cache$/)?.[1]);''')
s=s.replace('"same clock in guest and page": clocks, "file tree, ms": shown - enter }','"file tree, ms": shown - enter }')
s=s.replace('console.log("ms after Enter, what");','''console.log(`the guest's clock is ahead of the page's by ${guest - after} to ${guest - before} ms; a Node "start" below is ${origin} ms early`);
console.log("ms after Enter, what");''')
open(p,'w').write(s)
