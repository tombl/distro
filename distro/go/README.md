# Go inside Lowland (experimental)

This package installs the Go compiler in a Linux guest. Use a 1 GiB ext4
disk for the experiment so there is room for the standard library build
cache. The default low.land install is 256 MiB and can run out of space.

On a system using this branch's package repository, try the following.

```sh
apk add go
mkdir hello && cd hello
go mod init example.org/hello
cat >main.go <<'GO'
package main
import "fmt"
func main() { fmt.Println("hello from the guest") }
GO
gofmt -w main.go
go build
./hello
```

The first build compiles the imported standard library packages. Subsequent
builds reuse the cache. Run `go clean -cache` to recover that disk space.

The package supports pure Go for Linux on Wasm. The offline check also
exercises `go test` and `go vet`. It ships the standard library sources and
a local toolchain, without cgo or the SDK's external module ports. Use the
host SDK for cgo or projects that need those ports.
