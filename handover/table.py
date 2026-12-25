# usage: table.py <log prefix>: markdown tables from bench-<engine>.log
import re, sys
pre = sys.argv[1]; E = ["node", "chromium", "firefox", "webkit"]; H = ["Node", "Chromium", "Firefox", "WebKit"]
N = dict(boot_ms="Boot, ms", getppid_ns="System call (`getppid`), ns", pipe64_ns="64 B through a pipe, ns", read4k_ns="Read 4 KiB, ns", signal_ns="Signal and its handler, ns", pingpong_us="Two processes over a pipe and back, µs", thread_ms="Start and join a thread, ms", spawn_ms="Start a program and wait, ms", compute1_ms="One thread computes, ms", compute2_ms="Two threads compute, ms", shell30_ms="30 programs from a shell, ms", gzip_ms="gzip, ms", python_ms="Python, ms", host_cpu_ms="Host CPU for a whole run, ms", peak_rss_mb="Peak host memory, MB")
d = {}
for e in E:
    for l in open(f"{pre}{e}.log"):
        m = re.match(r"(\w+)\s+(\S+) \[(\S+)\.\.(\S+)\]\s+(\S+) \[(\S+)\.\.(\S+)\]\s+(\S+) %", l)
        if m: d[m[1], e] = m.groups()[1:]
def table(f):
    print("| | " + " | ".join(H) + " |\n|---|" + "---|" * 4)
    for k, n in N.items(): print(f"| {n} | " + " | ".join(f(d[k, e]) if (k, e) in d else "" for e in E) + " |")
table(lambda r: f"{r[0]} → {r[3]}")
print("\n<details><summary>Lowest and highest run</summary>\n")
table(lambda r: f"{r[1]}–{r[2]} → {r[4]}–{r[5]}")
print("\n</details>")
