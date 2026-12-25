;; Exports _start, where a program must put its entry in the table.
(module
  (import "env" "memory" (memory 1 2 shared))
  (func (export "_start")))
