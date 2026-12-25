local function sort(a, lo, hi)
  while lo < hi do
    local p, i, j = a[(lo+hi)//2], lo, hi
    repeat
      while a[i] < p do i = i + 1 end
      while p < a[j] do j = j - 1 end
      if i <= j then a[i], a[j] = a[j], a[i]; i = i + 1; j = j - 1 end
    until i > j
    if j - lo < hi - i then sort(a, lo, j); lo = i else sort(a, i, hi); hi = j end
  end
end
local t=os.clock(); local seed, a = 42, {}
for i = 1, 500000 do seed = (seed * 1103515245 + 12345) % 2147483648; a[i] = seed end
sort(a, 1, #a); for i = 2, #a do assert(a[i-1] <= a[i]) end
print("sort", a[1], os.clock()-t)
