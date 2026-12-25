local function sieve(n)
  local p, c = {}, 0
  for i = 2, n do p[i] = true end
  for i = 2, n do
    if p[i] then c = c + 1; for j = i*i, n, i do p[j] = false end end
  end
  return c
end
local t=os.clock(); local r; for i=1,6 do r=sieve(1000000) end print("sieve", r, os.clock()-t)
