;; The transformer must reject active data outside the initial mapping.
(module
  (import "env" "memory" (memory 1 2 shared))
  (data (i32.const 0x20000) "past the end")
  (func (export "_start")))
