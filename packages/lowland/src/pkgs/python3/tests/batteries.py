# SPDX-License-Identifier: MIT
import sys, os, json, subprocess

expected = "3.13.14"
assert sys.version.startswith(expected), sys.version
assert sys.version_info[:3] == (3, 13, 14), sys.version_info
assert "PYTHONHOME" not in os.environ
assert sys.prefix == "/usr", sys.prefix

# arithmetic + string evaluation
assert eval("6 * 7") == 42
assert eval("'ab' * 3 + 'c'") == "abababc"
assert sum(range(101)) == 5050

# json round-trip
obj = {"n": 42, "xs": [1, 2, 3], "s": "héllo", "nested": {"ok": True}}
assert json.loads(json.dumps(obj)) == obj

# file I/O
p = "/tmp/io.txt"
payload = "line1\nline2\n"
with open(p, "w") as f:
    f.write(payload)
with open(p) as f:
    assert f.read() == payload

# compression batteries: compress + decompress round-trip
data = b"the quick brown fox" * 100
import zlib
assert zlib.decompress(zlib.compress(data)) == data
import bz2
assert bz2.decompress(bz2.compress(data)) == data
import lzma
assert lzma.decompress(lzma.compress(data)) == data

# sqlite3: an actual :memory: query
import sqlite3
con = sqlite3.connect(":memory:")
con.execute("CREATE TABLE t(a, b)")
con.execute("INSERT INTO t VALUES (6, 7)")
(product,) = con.execute("SELECT a * b FROM t").fetchone()
assert product == 42, product
con.close()

# curses: the terminal database comes with Python.
import curses
curses.setupterm()
assert curses.tigetstr("clear"), "xterm terminfo entry was not loaded"

# hashlib: known-answer vectors must hold regardless of which backend serves
# them. With _hashlib (OpenSSL) now built, hashlib routes the "guaranteed"
# algorithms (md5/sha1/sha2/sha3) through OpenSSL when available and falls back
# to the builtin HACL* modules otherwise; blake2 always comes from the builtin
# _blake2 (OpenSSL's BLAKE2 lacks the keyed/variable-length API hashlib exposes).
# We assert correctness hard and report the backend module for each digest.
import hashlib

def _backend(ctor, *args):
    # OpenSSL-backed digests are _hashlib.HASH/HASHXOF; builtins live in
    # _sha2/_sha3/_blake2/_md5. __module__ of the object's type names it.
    return type(ctor(*args)).__module__

assert hashlib.sha256(b"abc").hexdigest() == (
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
)
# SHA3-256("abc") — FIPS-202 vector.
assert hashlib.sha3_256(b"abc").hexdigest() == (
    "3a985da74fe225b2045c172d6bd390bd855f086e3e9d525b46bfe24511431532"
)
# BLAKE2b-512("abc") and BLAKE2s-256("abc") — RFC 7693 vectors.
assert hashlib.blake2b(b"abc").hexdigest() == (
    "ba80a53f981c4d0d6a2797b69f12f6e94c212f14685ac4b74b12bb6fdbffa2d1"
    "7d87c5392aab792dc252d5de4533cc9518d38aa8dbf1925ab92386edd4009923"
)
assert hashlib.blake2s(b"abc").hexdigest() == (
    "508c5e8c327c14e2e1a72ba34eeb452f37458b209ed63a294d999b4c86675982"
)
# keyed BLAKE2 (proves the builtin _blake2's extended API, absent from OpenSSL).
assert hashlib.blake2b(b"abc", key=b"secret").digest() != hashlib.blake2b(b"abc").digest()
# The OpenSSL build must actually be serving the SHA-2/SHA-3 family.
sha256_backend = _backend(hashlib.sha256)
sha3_backend = _backend(hashlib.sha3_256)
blake2_backend = _backend(hashlib.blake2b)
assert sha256_backend == "_hashlib", sha256_backend
assert sha3_backend == "_hashlib", sha3_backend
assert blake2_backend == "_blake2", blake2_backend

# --- ssl: module present and linked against the ported OpenSSL 3.5.10 ---
import ssl
# OPENSSL_VERSION carries the build date too ("OpenSSL 3.5.10" and a date), so
# match the prefix; OPENSSL_VERSION_INFO is the structured (major,minor,patch).
assert ssl.OPENSSL_VERSION.startswith("OpenSSL 3.5.10"), ssl.OPENSSL_VERSION
# OPENSSL_VERSION_INFO is (major, minor, fix, patch, status); 3.5.10 -> patch 10.
assert ssl.OPENSSL_VERSION_INFO[:2] == (3, 5), ssl.OPENSSL_VERSION_INFO
assert ssl.OPENSSL_VERSION_INFO[3] == 10, ssl.OPENSSL_VERSION_INFO

paths = ssl.get_default_verify_paths()
assert paths.openssl_cafile == "/etc/ssl/cert.pem", paths
assert paths.openssl_capath == "/etc/ssl/certs", paths
assert paths.cafile == "/etc/ssl/cert.pem", paths
assert paths.capath == "/etc/ssl/certs", paths

# create_default_context() must load the bundle from that default path.
dctx = ssl.create_default_context()
assert dctx.verify_mode == ssl.CERT_REQUIRED, dctx.verify_mode
assert dctx.check_hostname is True

# Full in-memory TLS 1.3 handshake over MemoryBIO + SSLObject (no sockets:
# AF_UNIX/socketpair are unavailable). The server presents the self-signed cert
# generated above; the client trusts it as a CA and verifies the chain. App data
# is round-tripped in both directions through the encrypted channel.
with open("/tmp/cert.pem") as f:
    cert_pem = f.read()
assert "BEGIN CERTIFICATE" in cert_pem, "cert fixture missing"

server_ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
server_ctx.load_cert_chain("/tmp/cert.pem", "/tmp/key.pem")
server_ctx.minimum_version = ssl.TLSVersion.TLSv1_3
server_ctx.maximum_version = ssl.TLSVersion.TLSv1_3

client_ctx = dctx
client_ctx.minimum_version = ssl.TLSVersion.TLSv1_3
client_ctx.maximum_version = ssl.TLSVersion.TLSv1_3

c_in, c_out = ssl.MemoryBIO(), ssl.MemoryBIO()
s_in, s_out = ssl.MemoryBIO(), ssl.MemoryBIO()
client = client_ctx.wrap_bio(c_in, c_out, server_hostname="localhost")
server = server_ctx.wrap_bio(s_in, s_out, server_side=True)

def _pump():
    # shuttle any pending ciphertext between the two BIO pairs
    d = c_out.read()
    if d:
        s_in.write(d)
    d = s_out.read()
    if d:
        c_in.write(d)

# drive the handshake to completion on both ends
for _round in range(50):
    done = 0
    for endpoint in (client, server):
        try:
            endpoint.do_handshake()
            done += 1
        except ssl.SSLWantReadError:
            pass
    _pump()
    if done == 2:
        break
else:
    raise AssertionError("TLS handshake did not converge")

assert client.version() == "TLSv1.3", client.version()
assert server.version() == "TLSv1.3", server.version()

def _send(src, src_out, dst, dst_in, payload):
    src.write(payload)
    while True:
        d = src_out.read()
        if not d:
            break
        dst_in.write(d)
    return dst.read(len(payload))

msg_c2s = b"ping from client " * 8
assert _send(client, c_out, server, s_in, msg_c2s) == msg_c2s
msg_s2c = b"pong from server " * 8
assert _send(server, s_out, client, c_in, msg_s2c) == msg_s2c

# subprocess.run must launch a child through os.posix_spawn (no fork()).
assert not subprocess._HAVE_FORK_EXEC, "expected _posixsubprocess to be absent"
r = subprocess.run(["echo", "hi"], capture_output=True, text=True)
assert r.returncode == 0, r
assert r.stdout.strip() == "hi", repr(r.stdout)

# PATH components from a str environment must be encoded for a bytes argv,
# matching os._execvpe and the fork path.
r = subprocess.run(
    [b"echo", b"bytes-path"],
    env={"PATH": "/bin:/usr/bin"},
    capture_output=True,
)
assert r.stdout.strip() == b"bytes-path", r

# cwd is implemented as a spawn file action and applies before PATH entries
# that are relative to the child working directory are resolved.
os.mkdir("/tmp/spawn-cwd")
r = subprocess.run(
    ["pwd"], cwd="/tmp/spawn-cwd", capture_output=True, text=True
)
assert r.stdout.strip() == "/tmp/spawn-cwd", repr(r.stdout)

# A failed PATH search must not fall back to spawning the bare name relative
# to cwd. Put an executable of that name in cwd to catch that exact regression.
missing = "python-definitely-missing"
with open("/tmp/spawn-cwd/" + missing, "w") as f:
    f.write("#!/bin/sh\necho wrongly-executed\n")
os.chmod("/tmp/spawn-cwd/" + missing, 0o755)
try:
    subprocess.run(
        [missing], cwd="/tmp/spawn-cwd", env={"PATH": "/bin:/usr/bin"}
    )
except FileNotFoundError:
    pass
else:
    raise AssertionError("missing PATH command did not raise FileNotFoundError")

# The error names the directory if that is what is missing.
try:
    subprocess.run(["true"], cwd="/tmp/no-such-directory")
except FileNotFoundError as exc:
    assert exc.filename == "/tmp/no-such-directory", exc
else:
    raise AssertionError("missing cwd did not raise FileNotFoundError")

# A child can have its parent's standard output and error swapped.
swap = "import subprocess; subprocess.run(['sh', '-c', 'echo out; echo err >&2'], stdout=2, stderr=1)"
r = subprocess.run([sys.executable, "-c", swap], capture_output=True, text=True)
assert (r.stdout, r.stderr) == ("err\n", "out\n"), r

# os.spawn*() work without fork().
assert os.spawnlp(os.P_WAIT, "sh", "sh", "-c", "exit 3") == 3
assert os.spawnve(os.P_WAIT, "/bin/sh", ["sh", "-c", "exit $X"], {"X": "4"}) == 4
assert os.spawnv(os.P_WAIT, "/no/such/file", ["file"]) == 127
_, status = os.waitpid(os.spawnvp(os.P_NOWAIT, "sh", ["sh", "-c", "kill $$"]), 0)
assert os.waitstatus_to_exitcode(status) == -15, status

# Endless recursion in C raises an exception before it overflows the stack.
class Endless:
    pass
Endless.__repr__ = Endless.__str__
for function in (str, repr):
    try:
        function(Endless())
    except RecursionError:
        pass
    else:
        raise AssertionError("endless recursion did not raise RecursionError")

# Session and process-group controls map directly to musl spawn attributes.
identity = "import os; print(os.getpid(), os.getsid(0), os.getpgrp())"
r = subprocess.run(
    [sys.executable, "-c", identity],
    start_new_session=True,
    capture_output=True,
    text=True,
)
pid, sid, _ = map(int, r.stdout.split())
assert sid == pid, (pid, sid)
r = subprocess.run(
    [sys.executable, "-c", identity],
    process_group=0,
    capture_output=True,
    text=True,
)
pid, _, pgrp = map(int, r.stdout.split())
assert pgrp == pid, (pid, pgrp)

# pty.spawn() gives the child a controlling terminal, and returns its status.
import pty
output = b""
def read_terminal(fd):
    global output
    data = os.read(fd, 1024)
    output += data
    return data
status = pty.spawn(["sh", "-c", "tty; echo opened >/dev/tty; exit 3"], read_terminal)
assert os.waitstatus_to_exitcode(status) == 3, status
assert b"/dev/pts/" in output and b"opened" in output, output

# close_fds=True is the default. Use a high inheritable descriptor so normal
# child startup cannot accidentally reuse its number and hide a leak.
import fcntl
leak_fd = fcntl.fcntl(1, fcntl.F_DUPFD, 50)
os.set_inheritable(leak_fd, True)
try:
    r = subprocess.run(["sh", "-c", f"test ! -e /proc/self/fd/{leak_fd}"])
    assert r.returncode == 0, "inheritable fd leaked through close_fds=True"
finally:
    os.close(leak_fd)

# pass_fds clears FD_CLOEXEC for exactly the requested descriptors. This is the
# same posix_spawn file action used by multiprocessing's control pipes.
pass_read, pass_write = os.pipe()
try:
    os.write(pass_write, b"passed")
    r = subprocess.run(
        [
            sys.executable,
            "-c",
            "import os, sys; print(os.read(int(sys.argv[1]), 6).decode())",
            str(pass_read),
        ],
        pass_fds=(pass_read,),
        capture_output=True,
        text=True,
    )
    assert r.returncode == 0 and r.stdout.strip() == "passed", r
finally:
    os.close(pass_read)
    os.close(pass_write)

# Options with no musl posix_spawn equivalent must fail explicitly.
unsupported = (
    ("preexec_fn", {"preexec_fn": lambda: None}),
    ("group", {"group": 0}),
    ("extra_groups", {"extra_groups": []}),
    ("user", {"user": 0}),
    ("umask", {"umask": 0}),
)
for option, kwargs in unsupported:
    try:
        subprocess.run(["true"], **kwargs)
    except NotImplementedError as exc:
        assert option in str(exc), (option, str(exc))
    else:
        raise AssertionError(option + " was silently ignored")

# fork() must fail cleanly rather than crash the runtime. musl omits the fork
# symbol on wasm, so CPython does not expose os.fork at all (as on Windows/WASI);
# a missing attribute is the cleanest possible failure. If some future build
# does expose it, calling it must still raise OSError rather than crash.
if hasattr(os, "fork"):
    try:
        os.fork()
    except OSError:
        pass
    else:
        raise AssertionError("os.fork() unexpectedly succeeded")
else:
    assert not hasattr(os, "forkpty")  # sanity: the whole fork family is absent

# The kernel-backed sem_open family enables CPython's _multiprocessing SemLock.
# Prove the extension against a fresh exec'd interpreter rather than only
# checking that it imports: the child reopens the parent's name and wakes it.
import _multiprocessing
assert _multiprocessing.flags["HAVE_SEM_OPEN"] == 1
assert hasattr(_multiprocessing, "sem_unlink")

semlock_name = f"/python-semlock-{os.getpid()}"
semlock = _multiprocessing.SemLock(1, 0, 3, semlock_name, False)
semlock_child = (
    "import _multiprocessing, sys; "
    "s = _multiprocessing.SemLock._rebuild(0, 1, 3, sys.argv[1]); "
    "s.release()"
)
try:
    child = subprocess.Popen([sys.executable, "-c", semlock_child, semlock_name])
    assert semlock.acquire(timeout=2), "exec'd child did not post named semaphore"
    assert semlock._get_value() == 0
    assert child.wait(timeout=2) == 0
finally:
    _multiprocessing.sem_unlink(semlock_name)

# The public synchronization wrappers do not require mmap or fork when used by
# threads in one interpreter. Exercise every non-mmap-backed primitive,
# including timed waits, sem_getvalue-backed bounds, and condition handoff.
import multiprocessing as mp
import threading
import time

sem = mp.Semaphore(0)
wakes = []

def wait_for_sem():
    wakes.append(sem.acquire(timeout=2))

waiter = threading.Thread(target=wait_for_sem)
waiter.start()
time.sleep(0.02)
assert wakes == []
sem.release()
waiter.join(2)
assert not waiter.is_alive()
assert wakes == [True]
assert sem.get_value() == 0

bounded = mp.BoundedSemaphore(1)
assert bounded.acquire(False)
bounded.release()
try:
    bounded.release()
except ValueError:
    pass
else:
    raise AssertionError("BoundedSemaphore allowed an overflowing release")

lock = mp.Lock()
assert lock.acquire(False)
assert not lock.acquire(False)
lock.release()

rlock = mp.RLock()
with rlock:
    with rlock:
        pass

condition = mp.Condition()
condition_ready = threading.Event()
condition_state = {"released": False, "observed": False}

def wait_for_condition():
    with condition:
        condition_ready.set()
        condition_state["observed"] = condition.wait_for(
            lambda: condition_state["released"], timeout=2
        )

waiter = threading.Thread(target=wait_for_condition)
waiter.start()
assert condition_ready.wait(2)
with condition:
    condition_state["released"] = True
    condition.notify()
waiter.join(2)
assert not waiter.is_alive()
assert condition_state["observed"]

event = mp.Event()
assert not event.wait(0.01)
event.set()
assert event.is_set() and event.wait(0.1)
event.clear()
assert not event.is_set()
