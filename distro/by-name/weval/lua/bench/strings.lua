local t=os.clock(); local n=0
for i=1,200000 do local s=tostring(i)..":"..(i*2); n=n+#s; if s:find("99") then n=n+1 end end
print("strings", n, os.clock()-t)
