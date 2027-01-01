# Run by Python for x86-64, inside Blink. blink.test.ts has what it should print.
import ctypes, mmap, os, subprocess, threading

# A child inherits the pipe, but its writes to memory stay private.
def fork():
    memory = bytearray(b"parent") * 1000
    reader, writer = os.pipe()
    pid = os.fork()
    if pid == 0:
        if memory != b"parent" * 1000:
            os._exit(8)
        memory[:5] = b"child"
        os.write(writer, memory[:5])
        os._exit(7)
    os.close(writer)
    status = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])
    print("fork", status, os.read(reader, 5), bytes(memory[:6]))
    os.close(reader)

# Test both clone and the posix_spawn path used with other threads.
fork()
stop = threading.Event()
thread = threading.Thread(target=stop.wait, daemon=True)
thread.start()
fork()
print("run", subprocess.run(["/bin/echo", "from python"], capture_output=True).stdout)
stop.set()
thread.join()

# Memory that was given back is zero.
heap = mmap.mmap(-1, 1 << 20, mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS)
heap[:] = b"x" * len(heap)
heap.madvise(mmap.MADV_DONTNEED, 4096, 8192)
print("dontneed", heap[4095:4097], heap[12287:12289], heap[4096:12288].count(0))
heap[5000] = 1

libc = ctypes.CDLL(None, use_errno=True)
libc.mmap.restype = ctypes.c_void_p
libc.mmap.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_long]
libc.mprotect.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int]
SHARED, PRIVATE, SHARED_VALIDATE = 1, 2, 3
READ, WRITE = 1, 2
file = os.open("/tmp/shared", os.O_RDWR | os.O_CREAT)
os.write(file, b"x" * 4096)

# Maps the file, then makes the mapping writable if asked.
def map_file(flags, prot, then=None):
    ctypes.set_errno(0)
    at = libc.mmap(None, 4096, prot, flags, file, 0)
    if at == ctypes.c_void_p(-1).value:
        return os.strerror(ctypes.get_errno())
    if then and libc.mprotect(at, 4096, then):
        return "then " + os.strerror(ctypes.get_errno())
    return "ok"
for flags in SHARED, SHARED_VALIDATE, PRIVATE:
    print(flags, map_file(flags, READ), map_file(flags, READ | WRITE),
          map_file(flags, READ, READ | WRITE), sep=", ")

# Changes to a private mapping of a file should go, or madvise() should fail.
private = mmap.mmap(file, 4096, mmap.MAP_PRIVATE)
private[0] = ord("y")
try:
    private.madvise(mmap.MADV_DONTNEED)
    print("private", private[0:1])
except OSError as error:
    print("private", error.strerror)
print("msync", private.flush())
