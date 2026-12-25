# bench.rb [NAME]: times ordinary work, or one kind of it. Prints the best of five, in seconds.
$stdout.sync=true
require "json"
def time(name) = ARGV[0] && name != ARGV[0] ? nil : printf("%-10s %.3f\n", name, 5.times.map { t = Process.clock_gettime(Process::CLOCK_MONOTONIC); yield; Process.clock_gettime(Process::CLOCK_MONOTONIC) - t }.min)
def fib(n) = n < 2 ? n : fib(n - 1) + fib(n - 2)
time("fib") { fib(27) }
time("loop") { i = 0; i += 1 while i < 10_000_000 }
time("blocks") { (1..1_000_000).each { |x| x * 2 } }
time("strings") { 200_000.times { |i| "a#{i}".upcase.sub("A", "b") } }
time("arrays") { 20.times { (1..50_000).map { |x| x * 7 % 1000 }.sort.uniq.size } }
time("hashes") { h = {}; 300_000.times { |i| h["k#{i % 5000}"] = i } }
time("objects") { 1_000_000.times { Object.new } }
time("regexps") { s = "the quick brown fox " * 2000; 10.times { s.scan(/\b\w+o\w*\b/).size } }
time("floats") { x = 0.0; 2_000_000.times { |i| x += Math.sqrt(i) } }
time("json") { d = (1..5000).map { |i| { "id" => i, "n" => "x#{i}", "l" => [1, 2, 3] } }; 5.times { JSON.parse(JSON.generate(d)) } }
time("gc") { keep = Array.new(200_000) { |i| [i] }; 10.times { GC.start } }
time("exceptions") { 50_000.times { begin; raise "x"; rescue; end } }
