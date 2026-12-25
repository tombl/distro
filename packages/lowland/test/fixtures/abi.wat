;; Exits with status 7. The type group makes the kernel read past GC types.
(module
  (rec (type (struct (field (mut i8)))) (type (func (param i64))))
  (import "env" "memory" (memory 1 1 shared))
  (import "linux" "syscall"
    (func $syscall (param i32 i32 i32 i32 i32 i32 i32) (result i32)))
  (func (export "_start")
    ;; exit_group(7)
    (drop (call $syscall (i32.const 94) (i32.const 7) (i32.const 0)
            (i32.const 0) (i32.const 0) (i32.const 0) (i32.const 0)))))
