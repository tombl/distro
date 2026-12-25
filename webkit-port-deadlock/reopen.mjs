// reopen.mjs <side> <guests>: each guest runs 60 shells that fork, then closes.
import { serve, open, web_process, sleep } from "./lib.mjs";
const [side, guests] = process.argv.slice(2);
const s = await serve(), id = `reopen-${side}-${process.pid}`, p = await open("webkit", side, s.url, { HANG_ID: id });
for (let g = 1; g <= +guests; g++) {
  let r; try { await p.call("open", 4); r = await p.call("sh", "i=0; while [ $i -lt 60 ]; do sh -c '(:); :' || exit 1; i=$((i+1)); done"); await p.call("close"); } catch (e) { r = { code: "threw", stderr: String(e).split("\n")[0] }; }
  await sleep(2000); console.log(`${side} guest ${g} closed: anon ${web_process(id).rss} MB, code ${r.code} ${r.stderr.trim().slice(0, 150)}`);
  if (r.code === "threw") break;
}
await p.close(); s.close();
