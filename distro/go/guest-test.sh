#!/bin/busybox sh
fail() {
  echo "::vm-test::fail"
  while :; do :; done
}
export PATH=/bin:/sbin:/usr/bin:/usr/sbin HOME=/root TMPDIR=/tmp
trap fail EXIT
set -ex
mount -t devtmpfs devtmpfs /dev
mount -t proc proc /proc
/vm-test-setup-dev-fd

# This test-only repository is local and unsigned. Exercise real installation.
test ! -e /bin/go
apk --no-network --allow-untrusted --repositories-file /dev/null \
  --repository /repo/wasm32/Packages.adb add go
go version
test "$(go env CGO_ENABLED)" = 0
test "$(go env GOTOOLCHAIN)" = local
test "$(go env GOROOT)" = /usr/lib/go
mkdir -p /root/project
cd /root/project
go mod init example.org/hello
cat >main.go <<'GO'
package main
import "fmt"
func main(){fmt.Println("hello from the guest")}
GO
gofmt -w main.go
go build
test "$(./hello)" = "hello from the guest"
go build
sed -i 's/hello from/edited in/' main.go
go build
test "$(./hello)" = "edited in the guest"
cat >main_test.go <<'GO'
package main
import "testing"
func TestArith(t *testing.T){if plus(2,3)!=5 {t.Error("sum")}}
GO
echo 'func plus(x,y int) int {return x+y}' >>main.go
gofmt -w ./*.go
go test -v ./...
go vet ./...
go test -v ./... >cached.log
grep -F '(cached)' cached.log
df -k /
sync
echo "::vm-test::pass"
while :; do :; done
