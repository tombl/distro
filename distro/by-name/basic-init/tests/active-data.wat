;; Every thread that loads it would write its data again.
(module
  (import "env" "memory" (memory 1 2 shared))
  (import "env" "__indirect_function_table" (table 4 funcref))
  (func $entry)
  (elem (i32.const 3) $entry)
  (data (i32.const 0) "data"))
