;; Imports a function that the host writes in JavaScript with the wrong type.
;; JavaScript would link it, and fail when the program calls it.
(module
  (import "env" "memory" (memory 1 1 shared))
  (import "linux" "copy_siginfo" (func (param i64) (result i32)))
  (func (export "_start")))
