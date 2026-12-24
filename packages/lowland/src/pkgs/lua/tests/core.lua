assert(package.path:find("/usr/share/lua/5.4/?.lua", 1, true), "default Lua module path")
assert(package.cpath:find("/usr/lib/lua/5.4/?.so", 1, true), "default C module path")
assert(require("guest_test").answer == 42, "require from /usr/share/lua/5.4")

assert(2 ^ 10 == 1024, "pow")
assert(7 // 2 == 3, "floordiv")
assert(7 % 3 == 1, "mod")
assert(math.floor(math.sqrt(144)) == 12, "sqrt")

assert(("hello"):upper() == "HELLO", "upper")
assert(string.format("%d-%s-%0.2f", 42, "x", 1.5) == "42-x-1.50", "format")
assert(#"abcde" == 5, "len")
assert(("a,b,c"):gsub(",", ";") == "a;b;c", "gsub")
assert(("  trim  "):match("^%s*(.-)%s*$") == "trim", "match")

local t = {}
for i = 1, 5 do t[i] = i * i end
assert(#t == 5 and t[5] == 25, "table build")
local sum = 0
for _, v in ipairs(t) do sum = sum + v end
assert(sum == 55, "ipairs sum")
table.sort(t, function(a, b) return a > b end)
assert(t[1] == 25 and t[5] == 1, "sort")
local keys = 0
for _ in pairs({ a = 1, b = 2, c = 3 }) do keys = keys + 1 end
assert(keys == 3, "pairs")

local path = "/tmp/lua-io.txt"
local w = assert(io.open(path, "w"))
w:write("line1\n")
w:write("line2\n")
w:close()
local r = assert(io.open(path, "r"))
assert(r:read("l") == "line1", "read line")
assert(r:read("a") == "line2\n", "read rest")
r:close()

print("ok")
