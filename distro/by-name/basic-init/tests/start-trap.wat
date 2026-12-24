;; Its start function traps past the point of no return, which kills the task.
(module
  (import "env" "memory" (memory 1 2 shared))
  (import "env" "__indirect_function_table" (table 4 funcref))
  (func $start unreachable)
  (start $start)
  (func $entry unreachable)
  (elem (i32.const 3) $entry))
