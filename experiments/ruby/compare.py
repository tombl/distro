# compare.py NATIVE GUEST: totals of two core-tests.sh directories, and the tests that fail only in the guest.
import glob, re, sys


def read(directory):
    files = {}
    for path in sorted(glob.glob(directory + "/*.log")):
        text = open(path, errors="replace").read()
        name = path.split("/")[-1][:-4]
        m = re.search(r"(?m)^FILE \S+ .*?(\d+) tests, (\d+) assertions, (\d+) failures, (\d+) errors, (\d+) skips", text)
        failed = re.findall(r"(?m)^ *\d+\) (?:Failure|Error|Timeout):\n(\S+#[^\s:\[]+)", text)
        files[name] = ([int(x) for x in m.groups()] if m else None, set(failed))
    return files


native, guest = read(sys.argv[1]), read(sys.argv[2])
for name, run in ("native", native), ("guest", guest):
    totals = [sum(c[i] for c, _ in run.values() if c) for i in range(5)]
    print(name, len(run), "files; tests, assertions, failures, errors, skips:", *totals)
for name, (counts, failed) in guest.items():
    if name not in native:
        continue
    if not counts:
        print("no result:", name)
    for test in sorted(failed - native[name][1]):
        print("only in the guest:", test)
