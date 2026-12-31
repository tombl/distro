// Exercise the syscall port through an ordinary module compiled in the guest.
package main

import (
	"os"
	"os/exec"
	"os/signal"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

func check(err error) {
	if err != nil {
		panic(err)
	}
}

func main() {
	if len(os.Args) > 1 {
		group, err := unix.Getpgid(0)
		check(err)
		if group != os.Getpid() {
			panic("child did not start a new session")
		}
		return
	}
	child := exec.Command("/usr/bin/porttest", "child")
	child.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	check(child.Run())

	// With no signal list, Notify and Reset visit even the signal numbers
	// the kernel reserves. After Reset, Go still handles SIGUSR1.
	signals := make(chan os.Signal, 1)
	signal.Notify(signals)
	check(unix.Kill(os.Getpid(), unix.SIGUSR1))
	select {
	case sig := <-signals:
		if sig != unix.SIGUSR1 {
			panic(sig)
		}
	case <-time.After(5 * time.Second):
		panic("no SIGUSR1")
	}
	signal.Reset()
	check(unix.Kill(os.Getpid(), unix.SIGUSR1))

	// Both fields need more than 32 bits even though a word is 32 bits.
	f, err := os.Create("file")
	check(err)
	defer f.Close()
	check(unix.Ftruncate(int(f.Fd()), 1<<32+1))
	at := []unix.Timespec{{Sec: 1 << 33}, {Sec: 1 << 33, Nsec: 7}}
	check(unix.UtimesNanoAt(unix.AT_FDCWD, "file", at, 0))
	var st unix.Stat_t
	check(unix.Stat("file", &st))
	if st.Size != 1<<32+1 || st.Mtim.Sec != 1<<33 || st.Mtim.Nsec != 7 {
		panic("stat truncated a size or timestamp")
	}
}
