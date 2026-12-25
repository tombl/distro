;; Built for a kernel whose words are 64 bits.
(module
  (import "env" "memory" (memory 1 1 shared))
  (import "linux" "syscall"
    (func (param i64 i64 i64 i64 i64 i64 i64) (result i64)))
  (func (export "_start")))
