p='firefox-memory.mjs'; s=open(p).read()
a=s.index('  const sums = new Map();'); b=s.index('await snapshot("the shell");')
s=s[:a]+'''  const sums = new Map();
  for (const { process: name, path, units, amount } of JSON.parse(gunzipSync(readFileSync(file))).reports) {
    if (units !== 0 || !/localhost/.test(name) || !path.startsWith("explicit/")) continue;
    // One line for all workers, all addresses and all scripts.
    const parts = path
      .replace(/worker\\([^)]*\\)/g, "worker")
      .replace(/class\\(([^,)]*)[^)]*\\)/g, "class $1")
      .replace(/\\(.*?\\)/g, "")
      .split("/");
    const key = [...parts.slice(1, 2), ...parts.slice(2).slice(-4)].join("/");
    const [bytes, count, largest] = sums.get(key) ?? [0, 0, 0];
    sums.set(key, [bytes + amount, count + 1, Math.max(largest, amount)]);
  }
  // Workers that share a module or a memory may each report all of it, so a sum
  // can be more than the process has resident.
  console.log("the page's process: MiB in all, reports, MiB in the largest");
  const mib = (bytes) => String(Math.round(bytes / 2 ** 20)).padStart(6);
  for (const [key, [bytes, count, largest]] of [...sums].sort((a, b) => b[1][0] - a[1][0]).slice(0, 15))
    console.log(mib(bytes), String(count).padStart(5), mib(largest), key);
  console.log(file);
}
'''+s[b:]
open(p,'w').write(s)
