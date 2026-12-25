(module (import "k" "now" (func $now (result f64)))
 (func (export "run") (param $n i32) (result i64) (local $s i64)
  (loop $l (local.set $s (i64.add (local.get $s) (i64.mul (i64.trunc_sat_f64_u (call $now)) (i64.const 1000))))
   (br_if $l (local.tee $n (i32.sub (local.get $n) (i32.const 1))))) (local.get $s)))
