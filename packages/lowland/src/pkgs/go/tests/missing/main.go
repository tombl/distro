// Missing calls what a kernel without an MMU lacks, so it must not compile.
package main

import (
	"syscall"

	"golang.org/x/sys/unix"
)

func main() {
	b, _ := syscall.Mmap(-1, 0, 1, unix.PROT_READ, unix.MAP_ANON|unix.MAP_PRIVATE)
	unix.Mmap(-1, 0, 1, unix.PROT_READ, unix.MAP_ANON|unix.MAP_PRIVATE)
	unix.Madvise(b, unix.MADV_DONTNEED)
	unix.Mprotect(b, unix.PROT_NONE)
	unix.Msync(b, unix.MS_SYNC)
	unix.Mlock(b)
	unix.Munlock(b)
	unix.Mlockall(unix.MCL_CURRENT)
	unix.Munlockall()
}
