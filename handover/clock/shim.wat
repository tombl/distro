(module (import "k" "usec" (func $usec (result f64)))
 (func (export "now") (result i64) (i64.mul (i64.trunc_sat_f64_u (call $usec)) (i64.const 1000))))
