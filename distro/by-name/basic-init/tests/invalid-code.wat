;; Only the host's compiler finds that its function leaves a value behind.
(module
  (import "env" "memory" (memory 1 2 shared))
  (import "env" "__indirect_function_table" (table 4 funcref))
  (func $entry (i32.const 0))
  (elem (i32.const 3) $entry))
