;; Like start-trap, but with a maximum no process's memory exceeds, so that a
;; COPY clone's exec instantiates it in place, past the point of no return,
;; where its start function's trap kills the task.
(module
  (import "env" "memory" (memory 1 65536 shared))
  (import "linux" "copy_siginfo" (func $copy_siginfo (param i32) (result i32)))
  (func $start
    (drop (call $copy_siginfo (i32.const 0)))
    unreachable)
  (start $start)
  (func (export "_start") unreachable))
