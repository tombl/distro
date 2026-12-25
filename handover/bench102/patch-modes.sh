# adds modes: "late" (2000 timers per boot at C=50 and 500) and "rss" with settled + peak numbers
D=/home/user/workspace/repo/.amp/in/orb-backup/bench102
python3 - <<'P'
D="/home/user/workspace/repo/.amp/in/orb-backup/bench102/"
s=open(D+"scenario.js").read()
s=s.replace('for (const m of ["micro", "spawn", "timer"])','if (mode === "late") { for (let i = 0; i < 6; i++) out.push(...(await run(["/bin/bench", "timer"])).split("\\n")); return { boot, kernel, out, answers: 0 }; }\n    for (const m of ["micro", "spawn", "timer"])')
s=s.replace('setTimeout(r, 3000)); return { boot, out }','setTimeout(r, 8000)); const m = process.memoryUsage(); return { boot, out, settled: m.rss / 2 ** 20, external: m.external / 2 ** 20, heap: m.heapTotal / 2 ** 20 }')
open(D+"scenario.js","w").write(s)
P
