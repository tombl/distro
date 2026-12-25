// Uses each ported module, and what this platform does its own way.
package main

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/creack/pty"
	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/host"
	"github.com/shirou/gopsutil/v4/process"
	"github.com/tklauser/go-sysconf"
	bolt "go.etcd.io/bbolt"
	"golang.org/x/net/ipv4"
	"golang.org/x/net/ipv6"
	"golang.org/x/sys/unix"
)

func check(err error) {
	if err != nil {
		panic(err)
	}
}

func expect(ok bool, format string, args ...any) {
	if !ok {
		panic(fmt.Sprintf(format, args...))
	}
}

type point struct{ x int }

var tests = []struct {
	name string
	run  func()
}{
	{"unix: files", func() {
		path := filepath.Join(os.TempDir(), "file")
		check(os.WriteFile(path, []byte("0123456789"), 0o640))
		at := []unix.Timespec{{Sec: 1 << 33, Nsec: 5}, {Sec: 1 << 33, Nsec: 7}}
		check(unix.UtimesNanoAt(unix.AT_FDCWD, path, at, 0))
		var st unix.Stat_t
		check(unix.Stat(path, &st))
		expect(st.Size == 10 && st.Mode == unix.S_IFREG|0o640, "stat: %+v", st)
		expect(syscall.Timespec(st.Mtim).Sec == st.Mtim.Sec, "converted: %+v", st.Mtim)
		info, err := os.Stat(path)
		check(err)
		expect(info.ModTime().Unix() == st.Mtim.Sec && st.Mtim.Nsec%2 == 1, "times: %v %+v", info.ModTime(), st.Mtim)
		var fs unix.Statfs_t
		check(unix.Statfs(path, &fs))
		expect(fs.Bsize > 0 && fs.Namelen == 255, "statfs: %+v", fs)
		fd, err := unix.Open(path, unix.O_RDWR, 0)
		check(err)
		defer unix.Close(fd)
		check(unix.Ftruncate(fd, 1<<32+1))
		end, err := unix.Seek(fd, 0, io.SeekEnd)
		check(err)
		expect(end == 1<<32+1, "seek: %d", end)
		b := make([]byte, 2)
		n, err := unix.Preadv(fd, [][]byte{b[:1], b[1:]}, 3)
		check(err)
		expect(n == 2 && string(b) == "34", "preadv: %d %q", n, b)
	}},
	{"unix: time and usage", func() {
		var ts unix.Timespec
		check(unix.ClockGettime(unix.CLOCK_REALTIME, &ts))
		expect(time.Since(time.Unix(ts.Unix())).Abs() < time.Minute, "clock: %+v", ts)
		start := time.Now()
		check(unix.Nanosleep(&unix.Timespec{Nsec: 2e7}, nil))
		expect(time.Since(start) >= 2e7, "nanosleep: %v", time.Since(start))
		var usage unix.Rusage
		check(unix.Getrusage(unix.RUSAGE_SELF, &usage))
		expect(usage.Utime.Nano()+usage.Stime.Nano() > 0, "getrusage: %+v", usage)
	}},
	{"unix: poll", func() {
		var p [2]int
		check(unix.Pipe2(p[:], unix.O_CLOEXEC))
		fds := []unix.PollFd{{Fd: int32(p[0]), Events: unix.POLLIN}}
		n, err := unix.Poll(fds, 10)
		check(err)
		expect(n == 0, "poll of an empty pipe: %d", n)
		_, err = unix.Write(p[1], []byte("x"))
		check(err)
		n, err = unix.Poll(fds, -1)
		check(err)
		expect(n == 1 && fds[0].Revents == unix.POLLIN, "poll: %d %+v", n, fds)
	}},
	{"unix: no mmap", func() {
		_, err := unix.Mmap(-1, 0, 4096, unix.PROT_READ, unix.MAP_PRIVATE|unix.MAP_ANON)
		expect(err != nil, "mmap works")
	}},
	{"net: messages", func() {
		for _, network := range []string{"udp4", "udp6"} {
			address := map[string]string{"udp4": "127.0.0.1:0", "udp6": "[::1]:0"}[network]
			conn, err := net.ListenPacket(network, address)
			if network == "udp6" && err != nil {
				continue // Not every kernel has IPv6.
			}
			check(err)
			check(conn.SetDeadline(time.Now().Add(10 * time.Second)))
			// ipv4.Message and ipv6.Message are one type.
			out := []ipv4.Message{
				{Buffers: [][]byte{[]byte("one "), []byte("two")}, Addr: conn.LocalAddr()},
				{Buffers: [][]byte{[]byte("three")}, Addr: conn.LocalAddr()},
			}
			in := []ipv4.Message{{Buffers: [][]byte{make([]byte, 16)}}, {Buffers: [][]byte{make([]byte, 16)}}}
			for i := range in {
				in[i].OOB = make([]byte, 128)
			}
			var write, read func([]ipv4.Message, int) (int, error)
			if network == "udp4" {
				p := ipv4.NewPacketConn(conn)
				check(p.SetControlMessage(ipv4.FlagDst|ipv4.FlagInterface, true))
				write, read = p.WriteBatch, p.ReadBatch
			} else {
				p := ipv6.NewPacketConn(conn)
				check(p.SetControlMessage(ipv6.FlagDst|ipv6.FlagInterface, true))
				write, read = p.WriteBatch, p.ReadBatch
			}
			n, err := write(out, 0)
			check(err)
			expect(n == 2, "wrote %d", n)
			for got := 0; got < 2; {
				n, err := read(in[got:], 0)
				check(err)
				got += n
			}
			expect(string(in[0].Buffers[0][:in[0].N]) == "one two" && in[1].N == 5, "read %+v", in)
			expect(in[0].Addr.String() == conn.LocalAddr().String(), "from %v", in[0].Addr)
			if network == "udp4" {
				var control ipv4.ControlMessage
				check(control.Parse(in[0].OOB[:in[0].NN]))
				expect(control.Dst.IsLoopback() && control.IfIndex > 0, "control %+v", control)
			}
		}
	}},
	{"net: http", func() {
		server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			fmt.Fprint(w, strings.Repeat(r.URL.Path, 1000))
		}))
		// The client can open a connection that it then doesn't need.
		server.Config.ErrorLog = log.New(io.Discard, "", 0)
		server.StartTLS()
		defer server.Close()
		var group sync.WaitGroup
		for range 8 {
			group.Go(func() {
				response, err := server.Client().Get(server.URL + "/path")
				check(err)
				body, err := io.ReadAll(response.Body)
				check(err)
				expect(len(body) == 5000, "body of %d", len(body))
			})
		}
		group.Wait()
	}},
	{"pty", func() {
		terminal, err := pty.StartWithSize(exec.Command("sh", "-c", "stty size; read line; echo got $line"), &pty.Winsize{Rows: 7, Cols: 30})
		check(err)
		_, err = terminal.WriteString("it\n")
		check(err)
		output, err := io.ReadAll(terminal)
		expect(err == nil || errors.Is(err, unix.EIO), "read: %v", err)
		expect(strings.Contains(string(output), "7 30\r\n") && strings.Contains(string(output), "got it"), "output %q", output)
	}},
	{"bbolt: refuses to open", func() {
		_, err := bolt.Open(filepath.Join(os.TempDir(), "db"), 0o600, nil)
		expect(err != nil, "opened without mmap")
	}},
	{"sysconf", func() {
		for name, want := range map[int]int64{
			sysconf.SC_CLK_TCK:          100,
			sysconf.SC_PAGESIZE:         int64(os.Getpagesize()),
			sysconf.SC_NPROCESSORS_ONLN: int64(runtime.NumCPU()),
		} {
			value, err := sysconf.Sysconf(name)
			check(err)
			expect(value == want, "sysconf(%d) is %d, not %d", name, value, want)
		}
	}},
	{"gopsutil: processes and cpus", func() {
		command := exec.Command("sleep", "100")
		command.Dir = "/proc"
		check(command.Start())
		p, err := process.NewProcess(int32(command.Process.Pid))
		check(err)
		args, err := p.CmdlineSlice()
		check(err)
		dir, err := p.Cwd()
		check(err)
		parent, err := p.Ppid()
		check(err)
		expect(strings.Join(args, " ") == "sleep 100" && dir == "/proc" && int(parent) == os.Getpid(), "%q in %s of %d", args, dir, parent)
		created, err := p.CreateTime()
		check(err)
		expect(time.Since(time.UnixMilli(created)).Abs() < 10*time.Second, "created %d", created)
		check(p.Kill())
		command.Wait()
		alive, err := process.PidExists(p.Pid)
		check(err)
		expect(!alive, "survived")
		count, err := cpu.Counts(true)
		check(err)
		expect(count == runtime.NumCPU(), "%d cpus", count)
	}},
	{"gopsutil: users", func() {
		// A struct utmpx, as the guest's utmpx.h lays it out: 400 bytes.
		record := make([]byte, 400)
		binary.LittleEndian.PutUint16(record, 7) // USER_PROCESS
		copy(record[8:], "pts/3")
		copy(record[44:], "alice")
		copy(record[76:], "example.com")
		binary.LittleEndian.PutUint64(record[344:], 1<<30)
		dir := os.TempDir()
		check(os.MkdirAll(filepath.Join(dir, "run"), 0o755))
		check(os.WriteFile(filepath.Join(dir, "run/utmp"), append(record, record...), 0o644))
		check(os.Setenv("HOST_VAR", dir))
		users, err := host.Users()
		check(err)
		want := host.UserStat{User: "alice", Terminal: "pts/3", Host: "example.com", Started: 1 << 30}
		expect(len(users) == 2 && users[0] == want && users[1] == want, "users %+v", users)
	}},
	{"processes", func() {
		command := exec.Command("sh", "-c", "tr a-z A-Z; echo $WHO in $PWD; exit 3")
		command.Env = append(os.Environ(), "WHO=child")
		command.Dir = "/proc"
		command.Stdin = strings.NewReader("hello\n")
		output, err := command.Output()
		var exit *exec.ExitError
		expect(errors.As(err, &exit) && exit.ExitCode() == 3, "status %v", err)
		expect(string(output) == "HELLO\nchild in /proc\n", "output %q", output)

		// A process group of its own, so that a signal reaches all of it.
		group := exec.Command("sh", "-c", "sleep 100 & wait")
		group.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
		check(group.Start())
		id, err := unix.Getpgid(group.Process.Pid)
		check(err)
		expect(id == group.Process.Pid, "process group %d", id)
		check(unix.Kill(-id, unix.SIGKILL))
		expect(group.Wait() != nil, "survived")
	}},
	{"signals", func() {
		signals := make(chan os.Signal, 1)
		signal.Notify(signals, unix.SIGUSR1)
		check(unix.Kill(os.Getpid(), unix.SIGUSR1))
		expect(<-signals == unix.SIGUSR1, "signal")
	}},
	{"goroutines", func() {
		sums := make(chan int)
		var deep func(int) int
		deep = func(n int) int {
			if n == 0 {
				return 0
			}
			return deep(n-1) + 1
		}
		for range 100 {
			go func() { runtime.Gosched(); sums <- deep(10000) }()
		}
		total := 0
		for range 100 {
			total += <-sums
		}
		runtime.GC()
		expect(total == 1000000, "total %d", total)
	}},
	{"panics: division", func() {
		defer func() {
			err, _ := recover().(runtime.Error)
			expect(err != nil && strings.Contains(err.Error(), "divide by zero"), "recovered %v", err)
		}()
		zero := len(os.Args) - len(os.Args)
		fmt.Fprintln(io.Discard, 1/zero)
	}},
	{"panics: nil pointer", func() {
		defer func() {
			err, _ := recover().(runtime.Error)
			expect(err != nil && strings.Contains(err.Error(), "nil pointer"), "recovered %v", err)
		}()
		var p *point
		if len(os.Args) > 1000 {
			p = new(point)
		}
		fmt.Fprintln(io.Discard, p.x)
	}},
}

// Runs the test named by its argument, or lists them.
func main() {
	log.SetFlags(0)
	for _, test := range tests {
		if len(os.Args) == 1 {
			fmt.Println(test.name)
		} else if test.name == os.Args[1] {
			test.run()
			return
		}
	}
	if len(os.Args) > 1 {
		log.Fatalf("no test %q", os.Args[1])
	}
}
