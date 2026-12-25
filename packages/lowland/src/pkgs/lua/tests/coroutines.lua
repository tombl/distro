-- Coroutines and errors unwind with longjmp().
local co = coroutine.create(function(a)
  local b = coroutine.yield(a + 1)
  return b * 2
end)
local ok1, v1 = coroutine.resume(co, 10)
assert(ok1 and v1 == 11, "yield value")
local ok2, v2 = coroutine.resume(co, 5)
assert(ok2 and v2 == 10, "resume value")
assert(coroutine.status(co) == "dead", "status")

local ok, err = pcall(function() error("boom") end)
assert(not ok and err:match("boom"), "pcall catches error")
ok, err = pcall(function() error({ code = 7 }) end)
assert(not ok and err.code == 7, "pcall table error")

print("ok")
