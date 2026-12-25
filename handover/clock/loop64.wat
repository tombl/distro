(module (import "k" "now" (func $now (result i64)))
 (func (export "run") (param $n i32) (result i64) (local $s i64)
  (loop $l (local.set $s (i64.add (local.get $s) (call $now)))
   (br_if $l (local.tee $n (i32.sub (local.get $n) (i32.const 1))))) (local.get $s)))
