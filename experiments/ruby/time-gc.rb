# Crashes if time.c keeps a VALUE in a 64-bit integer, where --spill-pointers misses it.
300.times { Time.local(2**40, 7, 3, 4, 5, 6) }
puts "ok"
