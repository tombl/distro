;; Uses the stack of the thread that calls it, which only a dynamic program shares.
(module
  (import "env" "__stack_pointer" (global (mut i32))))
