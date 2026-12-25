local function mandel(n)
  local s = 0
  for y = 0, n-1 do
    local ci = 2.0*y/n - 1.0
    for x = 0, n-1 do
      local cr, zr, zi, i = 2.0*x/n - 1.5, 0.0, 0.0, 0
      while i < 50 and zr*zr + zi*zi < 4.0 do
        zr, zi, i = zr*zr - zi*zi + cr, 2.0*zr*zi + ci, i + 1
      end
      s = s + i
    end
  end
  return s
end
local t=os.clock(); local r=mandel(500); print("mandel", r, os.clock()-t)
