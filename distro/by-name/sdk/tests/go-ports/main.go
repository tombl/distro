package main

import (
	"database/sql"
	"fmt"
	"runtime/debug"
	"strings"

	_ "github.com/mattn/go-sqlite3"
	"golang.org/x/net/ipv4"
	"golang.org/x/net/ipv6"
	"golang.org/x/sys/unix"
)

func main() {
	var file unix.Stat_t
	if err := unix.Stat("/bin/busybox", &file); err != nil || file.Size == 0 {
		panic(fmt.Sprintf("stat: %v, size %d", err, file.Size))
	}
	if len(ipv4.NewControlMessage(ipv4.FlagDst)) == 0 || len(ipv6.NewControlMessage(ipv6.FlagDst)) == 0 {
		panic("missing packet control messages")
	}

	// Exercise cgo through an ordinary module dependency with no extra tags.
	db, err := sql.Open("sqlite3", ":memory:")
	if err != nil {
		panic(err)
	}
	defer db.Close()
	var value string
	if err := db.QueryRow("select upper(?)", "lowland").Scan(&value); err != nil || value != "LOWLAND" {
		panic(fmt.Sprintf("sqlite: %v, value %q", err, value))
	}
	info, ok := debug.ReadBuildInfo()
	if !ok {
		panic("missing Go build info")
	}
	var ports string
	for _, setting := range info.Settings {
		if setting.Key == "wasmports" {
			ports = setting.Value
		}
	}
	for _, path := range []string{"golang.org/x/sys", "golang.org/x/net", "github.com/mattn/go-sqlite3"} {
		found := false
		for _, dep := range info.Deps {
			if dep.Path == path {
				found = strings.HasPrefix(dep.Sum, "h1:") && strings.Contains(ports, path+"@"+dep.Version+"=h1:")
				break
			}
		}
		if !found {
			panic("missing module provenance for " + path)
		}
	}
	fmt.Println("Go module ports checked")
}
