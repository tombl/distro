;; Imports a function that the kernel does not have.
(module
  (import "env" "memory" (memory 1 1 shared))
  (import "env" "__indirect_function_table" (table 4 funcref))
  (import "linux" "unknown"
    (func (param i32 i32 i32 i32 i32 i32 i32) (result i32)))
  (func $entry)
  (elem (i32.const 3) $entry))
