;; Defines its memory, where a program must import it.
(module
  (import "env" "__indirect_function_table" (table 4 funcref))
  (memory 1)
  (func $entry)
  (elem (i32.const 3) $entry))
