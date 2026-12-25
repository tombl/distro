;; Imports a function that the kernel does not have.
(module
  (import "env" "memory" (memory 1 1 shared))
  (import "linux" "unknown"
    (func (param i32 i32 i32 i32 i32 i32 i32) (result i32)))
  (func (export "_start")))
