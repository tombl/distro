;; Throws or catches C++ exceptions, whose tag only a dynamic program shares.
(module
  (import "env" "__cpp_exception" (tag (param i32))))
