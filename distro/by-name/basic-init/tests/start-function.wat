;; Its start function would run in every thread that loads it.
(module
  (import "env" "memory" (memory 1 2 shared))
  (import "env" "__indirect_function_table" (table 4 funcref))
  (func $entry)
  (start $entry)
  (elem (i32.const 3) $entry))
