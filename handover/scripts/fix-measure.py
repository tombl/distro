import re
p='start.mjs'; s=open(p).read()
a=s.index('  // The options that /usr/lib/code/open'); b=s.index('  await sleep(2000);')
s=s[:a]+'''  // With the function that `code` itself uses, which logs to server.log.
  await run("code --version >/dev/null 2>&1; sed '/^shift$/,$d' /usr/lib/code/open >/tmp/server.sh");
  try {
    await run("sh -c '. /tmp/server.sh; start_server'", 25_000);
  } catch (error) {
    await page.keyboard.press("Control+C");
    throw new Error(`${error.message}\\nserver.log: ${await run("tail -5 ~/.vscode-server-oss/server.log", 5000)}`);
  }
'''+s[b:]
s=s.replace('/^code\\/(will|did)/.test(mark.name))','/^code\\/(will|did)(?!CreateWorkbenchContribution)/.test(mark.name))')
open(p,'w').write(s)
p='firefox-memory.mjs'; s=open(p).read()
s=s.replace('import { mkdtempSync, readdirSync, readFileSync, statSync }','import { mkdtempSync, readdirSync, readFileSync, readlinkSync, statSync }')
s=s.replace('return /firefox/.test(readFileSync(`/proc/${pid}/cmdline`, "utf8"));','return /firefox[^/]*$/.test(readlinkSync(`/proc/${pid}/exe`));')
open(p,'w').write(s)
