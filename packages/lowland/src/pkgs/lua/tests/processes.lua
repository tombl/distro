local ok, how, code = os.execute("exit 3")
assert(ok == nil and how == "exit" and code == 3, "os.execute status")
local pipe = assert(io.popen("echo popen-output"), "popen open")
assert(pipe:read("a") == "popen-output\n", "popen output")
assert(pipe:close(), "popen close")

local loaded, message = package.loadlib("/nonexistent.so", "luaopen_x")
assert(not loaded and message, "loadlib fails without dynamic loading")

print("ok")
