;; The loader runs start in the committed image. getpid must succeed and
;; a previous signal handler's siginfo must no longer be available.
(module
  (import "env" "memory" (memory 1 2 shared))
  (import "linux" "syscall"
    (func $syscall (param i32 i32 i32 i32 i32 i32 i32) (result i32)))
  (import "linux" "copy_siginfo" (func $copy_siginfo (param i32) (result i32)))
  (global $start_ok (mut i32) (i32.const 0))
  (func $start
    ;; getpid > 0, copy_siginfo == -EINVAL
    (if (i32.and
          (i32.gt_s (call $syscall (i32.const 172) (i32.const 0) (i32.const 0)
                    (i32.const 0) (i32.const 0) (i32.const 0) (i32.const 0))
                  (i32.const 0))
          (i32.eq (call $copy_siginfo (i32.const 0)) (i32.const -22)))
      (then (global.set $start_ok (i32.const 1)))))
  (start $start)
  (func (export "_start")
    ;; exit_group(start_ok ? 5 : 6)
    (drop (call $syscall (i32.const 94)
            (select (i32.const 5) (i32.const 6) (global.get $start_ok))
            (i32.const 0) (i32.const 0) (i32.const 0) (i32.const 0) (i32.const 0)))
    unreachable))
