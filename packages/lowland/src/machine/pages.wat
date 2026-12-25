(module
  (import "user" "memory" (memory 0 65536 shared))
  ;; The first 4 KiB page from $page, and below $end, that holds a non-zero
  ;; byte, or with $zero set, that holds none. $end if there is none.
  (func (export "find") (param $page i32) (param $end i32) (param $zero i32) (result i32)
    (local $p i32) (local $stop i32) (local $any v128)
    (block $done
      (loop $next
        (br_if $done (i32.ge_u (local.get $page) (local.get $end)))
        (local.set $p (i32.shl (local.get $page) (i32.const 12)))
        (local.set $stop (i32.add (local.get $p) (i32.const 4032)))
        (loop $scan
          (local.set $any
            (v128.or
              (v128.or (v128.load (local.get $p)) (v128.load offset=16 (local.get $p)))
              (v128.or (v128.load offset=32 (local.get $p)) (v128.load offset=48 (local.get $p)))))
          (if (i32.eqz (v128.any_true (local.get $any)))
            (then
              (if (i32.ne (local.get $p) (local.get $stop))
                (then
                  (local.set $p (i32.add (local.get $p) (i32.const 64)))
                  (br $scan))))))
        (br_if $done (i32.ne (v128.any_true (local.get $any)) (local.get $zero)))
        (local.set $page (i32.add (local.get $page) (i32.const 1)))
        (br $next)))
    (local.get $page)))
