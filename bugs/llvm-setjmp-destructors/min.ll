; The longjmp must be tested before the cleanup runs. See README.md.
; clang --target=wasm32 -O1 -fwasm-exceptions -mllvm -wasm-enable-sjlj \
;   -mllvm -wasm-use-legacy-eh=false -S min.ll -o -
target triple = "wasm32-unknown-unknown"
@buf = external global [156 x i8]
define void @f() #1 personality ptr @__gxx_wasm_personality_v0 {
entry:
  %r = call i32 @setjmp(ptr @buf) #0
  %z = icmp eq i32 %r, 0
  br i1 %z, label %first, label %done
first:
  invoke void @jump()
          to label %done unwind label %ehcleanup
done:
  call void @destroy()
  ret void
ehcleanup:
  %pad = cleanuppad within none []
  call void @destroy() [ "funclet"(token %pad) ]
  cleanupret from %pad unwind to caller
}
declare void @jump()
declare void @destroy()
declare i32 @setjmp(ptr) #0
declare i32 @__gxx_wasm_personality_v0(...)
attributes #0 = { returns_twice }
attributes #1 = { "target-features"="+exception-handling" }
