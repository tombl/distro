package main

// const char *greet(void) { return "hello from C via Go"; }
import "C"

import "fmt"

func main() {
	fmt.Println(C.GoString(C.greet()))
}
