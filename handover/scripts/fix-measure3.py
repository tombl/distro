p='start.mjs'; s=open(p).read()
s=s.replace("// The guest's clock and Node's own start time are only as good as these two show.","// The guest's clock was 0.4 s behind the page's, so its marks are moved by the difference.")
s=s.replace('''  .map(Number);

''','''  .map(Number);
const ahead = Math.round(guest - (before + after) / 2);

''',1)
s=s.replace('[`${name} ${event}`, Number(at)],','[`${name || "node"} ${event}`, Number(at) - ahead],')
a=s.index("console.log(`the guest's clock"); b=s.index('console.log("ms after Enter, what");')
s=s[:a]+'''console.log(`The guest's clock differs from the page's by ${ahead} ms, give or take ${Math.ceil((after - before) / 2)}; corrected below. Node's "start" is off by ${origin} ms.`);
'''+s[b:]
open(p,'w').write(s)
