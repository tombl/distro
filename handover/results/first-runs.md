# First runs of experiments/code/measure, 25 Dec 2026

One run each on 8 cores and 16 GB, so no conclusions. ms unless noted.

`start.mjs chromium`, ms after Enter, guest marks corrected for the guest's clock:

| | plain | cache |
| --- | --- | --- |
| server's Node starts | 900 | about 740 |
| server listens | 1819 | about 1205 |
| the `code` command ends | 2906 | about 1970 |
| pane opens | 3057 | 2079 |
| workbench.js received | 4211 | 2906 |
| workbench.js loaded | 5288 | 4081 |
| workbench started | 5712 | 4501 |
| file tree shown | 6859 | 5741 |

An earlier `plain` run took 7748, an earlier `cache` run 5847. In `cache` a
server ran before, so only `warm` is a fair control. The cache was 8000 KiB.
Reading server-main.js, server-cli.js and workbench.js, twice each: 3, 2, 0, 0,
22, 22. `node -e 0`: 0.28, 0.63, 0.37 s. Guest clock minus page clock: -408
and -418, give or take 17.

`typescript.mjs chromium 1 quick`, native then guest: load 197, 303; parse 372,
4883; bind 137, 958; check 859, 6834.

`firefox-memory.mjs 1`, the page's process, shell then one VS Code window:
554 then 2291 MiB resident; 1996 then 9192 mappings. Largest sums, MiB, which
count some memory more than once: wasm code 781 then 5447, module data 274 then
1877, shared memory 121 then 966.
