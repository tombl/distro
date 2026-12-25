;; Built for a kernel whose words are 64 bits.
(module
  (import "env" "memory" (memory 1 1 shared))
  (import "env" "__indirect_function_table" (table 4 funcref))
  (import "linux" "syscall"
    (func (param i64 i64 i64 i64 i64 i64 i64) (result i64)))
  (func $entry)
  (elem (i32.const 3) $entry))
