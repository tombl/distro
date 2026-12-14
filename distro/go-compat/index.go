// Write one entry in cmd/go's module source index. Hash the upstream zip and
// the prepared tree using the same path prefix and function as go.sum.
package main

import (
	"fmt"
	"log"
	"os"

	"golang.org/x/mod/sumdb/dirhash"
)

func main() {
	module, version, zip, dir := os.Args[1], os.Args[2], os.Args[3], os.Args[4]
	upstream, err := dirhash.HashZip(zip, dirhash.Hash1)
	if err != nil {
		log.Fatal(err)
	}
	port, err := dirhash.HashDir(dir, module+"@"+version, dirhash.Hash1)
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(module, version, upstream, port)
}
