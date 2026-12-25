# usage: sigterm.py <runner> : sends SIGTERM to the runner while a guest program computes on every cpu
import os, pty, select, signal, subprocess, sys, time
def go(tty, loops):
    if tty: m, s = pty.openpty()
    else:
        s, m = os.pipe()          # stdin from us
        r, w = os.pipe()
    p = subprocess.Popen([sys.argv[1], "-j", "2"], stdin=s, stdout=s if tty else w, stderr=s if tty else w, start_new_session=True)
    rd = m if tty else r
    seen = b""
    def until(x, limit):
        nonlocal seen
        end = time.time() + limit
        while x not in seen:
            if not select.select([rd], [], [], max(0, end - time.time()))[0]: return False
            seen += os.read(rd, 65536)
        return True
    time.sleep(6)
    os.write(m, b"echo rea''dy\n")
    ok = until(b"\nready", 15)
    for _ in range(loops): os.write(m, b"awk 'BEGIN { while (1) i++ }' &\n")
    time.sleep(3)
    t = time.time(); p.send_signal(signal.SIGTERM)
    try: code = p.wait(10); print(f"tty={tty} loops={loops} shell={ok}: ended with {code} after {(time.time()-t)*1000:.0f} ms")
    except subprocess.TimeoutExpired: print(f"tty={tty} loops={loops} shell={ok}: STILL RUNNING after 10 s"); p.kill(); p.wait()
for tty in (True, False):
    for loops in (0, 2): go(tty, loops)
