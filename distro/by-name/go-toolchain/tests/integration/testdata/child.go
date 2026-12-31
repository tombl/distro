// Copyright 2026 The Go Authors. All rights reserved.
// Use of this source code is governed by a BSD-style
// license that can be found in the LICENSE file.

package main

import (
	"errors"
	"fmt"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "broken-pipe" {
		r, w, err := os.Pipe()
		if err != nil {
			panic(err)
		}
		if err := r.Close(); err != nil {
			panic(err)
		}
		defer w.Close()
		write := func() {
			if _, err := w.Write([]byte("x")); !errors.Is(err, syscall.EPIPE) {
				panic(fmt.Sprintf("write: got %v, want EPIPE", err))
			}
		}
		write()
		ch := make(chan os.Signal, 1)
		signal.Notify(ch, syscall.SIGPIPE)
		write()
		select {
		case <-ch:
		case <-time.After(5 * time.Second):
			panic("missing SIGPIPE")
		}
		signal.Stop(ch)
		write()
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "exec" {
		if err := syscall.Exec("/grandchild", []string{"grandchild"}, os.Environ()); err != nil {
			panic(err)
		}
	}
	dir, err := os.Getwd()
	if err != nil {
		panic(err)
	}
	fmt.Printf("child:%s cwd=%s\n", os.Getenv("GO_WASM_CHILD"), dir)
}
