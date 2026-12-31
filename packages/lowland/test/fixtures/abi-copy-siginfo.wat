;; Imports a kernel function with the wrong type.
(module
  (import "env" "memory" (memory 1 1 shared))
  (import "env" "__indirect_function_table" (table 4 funcref))
  (import "linux" "copy_siginfo" (func (param i64) (result i32)))
  (func $entry)
  (elem (i32.const 3) $entry))
