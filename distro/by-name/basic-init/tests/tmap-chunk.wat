;; What tests/tmap.c maps. It fills three slots, and keeps its data where the
;; caller of tmap() says.
(module
  (import "env" "memory" (memory 1 65536 shared))
  (import "env" "__indirect_function_table" (table 0 funcref))
  (import "env" "__memory_base" (global $data i32))
  (import "env" "__table_base" (global $slots i32))
  (type $value (func (result i32)))
  ;; int value(void) { return data[0]; }
  (func $value (type $value) (i32.load (global.get $data)))
  ;; int value_through_table(void), which calls value() by its slot
  (func $value_through_table (type $value)
    (call_indirect (type $value) (global.get $slots)))
  ;; void handler(int signal) { data[1] = signal; }
  (func $handler (param i32)
    (i32.atomic.store offset=4 (global.get $data) (local.get 0)))
  (elem (global.get $slots) $value $value_through_table $handler))
