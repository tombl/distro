// Old asks for releases of modules from before the ones that are ported.
package main

import (
	"encoding/binary"
	"os"
	"path/filepath"

	"github.com/shirou/gopsutil/v3/host"
	bolt "go.etcd.io/bbolt"
	"golang.org/x/sys/unix"
)

func check(err error) {
	if err != nil {
		panic(err)
	}
}

func main() {
	// A struct utmpx, as the guest's utmpx.h lays it out: 400 bytes.
	record := make([]byte, 400)
	binary.LittleEndian.PutUint16(record, 7) // USER_PROCESS
	copy(record[8:], "pts/3")
	copy(record[44:], "alice")
	binary.LittleEndian.PutUint64(record[344:], 1<<30)
	dir := os.TempDir()
	check(os.MkdirAll(filepath.Join(dir, "run"), 0o755))
	check(os.WriteFile(filepath.Join(dir, "run/utmp"), append(record, record...), 0o644))
	check(os.Setenv("HOST_VAR", dir))
	users, err := host.Users()
	check(err)
	want := host.UserStat{User: "alice", Terminal: "pts/3", Started: 1 << 30}
	if len(users) != 2 || users[0] != want || users[1] != want {
		panic(users)
	}

	var name unix.Utsname
	check(unix.Uname(&name))
	if unix.ByteSliceToString(name.Sysname[:]) != "Linux" {
		panic("not Linux")
	}
	db, err := bolt.Open(filepath.Join(dir, "db"), 0o600, nil)
	check(err)
	check(db.Update(func(tx *bolt.Tx) error {
		_, err := tx.CreateBucket([]byte("bucket"))
		return err
	}))
	check(db.Close())
}
