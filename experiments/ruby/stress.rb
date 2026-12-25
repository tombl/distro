# Ordinary programs under GC.stress: every allocation collects. Prints one line per result.
def ok(name, want)
  GC.stress = true
  got = begin; yield; rescue Exception => e; "#{e.class}: #{e.message}"[0, 200]; end
  GC.stress = false
  puts got == want ? "ok #{name}" : "NOT OK #{name}: #{got.inspect[0, 200]}"
  $stdout.flush
end
S = Struct.new(:a, :b)
ok("strings", "a0-b0,a1-b1,a2-b2") { 3.times.map { |i| "a#{i}" + "-" + "b#{i}" }.join(",") }
ok("format", "007 1.50 abc") { format("%03d %.2f %s", 7, 1.5, "a" + "bc") }
ok("arrays", [[0, "0"], [1, "1"], [2, "2"]]) { (0..2).to_a.zip((0..2).map(&:to_s)) }
ok("sort_by", %w[a bb ccc]) { %w[ccc a bb].map(&:dup).sort_by { |s| [s.size, s] } }
ok("hashes", { "k0" => ["v0"], "k1" => ["v1"] }) { h = {}; 2.times { |i| h["k#{i}"] = ["v#{i}"] }; h.merge({}) }
ok("symbols", %i[dyn_0 dyn_1]) { 2.times.map { |i| "dyn_#{i}".to_sym } }
ok("bignums", 2432902008176640000 * 21 * 22) { (1..22).inject(:*) }
ok("bignum division", [10**30 / 7, 10**30 % 7]) { (10**30).divmod(7) }
ok("rationals", Rational(5, 6)) { Rational(1, 2) + Rational(1, 3) }
ok("regexps", ["2026", "12"]) { "on 2026-12-25".match(/(\d+)-(\d+)/).captures }
ok("gsub", "<a><b>") { "ab".gsub(/./) { |c| "<#{c}>" } }
ok("scan and tr", [["k", "v"], ["x", "y"]]) { "k=v;x=y".scan(/(\w)=(\w)/) }
ok("split and unpack", [["a", "b"], [1, 2]]) { ["a,b".split(","), [1, 2].pack("NN").unpack("NN")] }
ok("structs", S.new("x1", [2])) { S.new("x" + "1", [1 + 1]) }
ok("exceptions", "RuntimeError boom 1 / ensure") { begin; begin; raise "boom #{1}"; ensure; $e = "ens" + "ure"; end; rescue => e; "#{e.class} #{e.message} / #{$e}"; end }
ok("catch and throw", "v1") { catch(:t) { 3.times { |i| throw :t, "v#{i}" if i == 1 } } }
ok("closures", [1, 3, 6]) { t = 0; add = ->(x) { t += x }; [1, 2, 3].map(&add) }
ok("method_missing and define_method", ["foo[1]", "bar"]) { c = Class.new { def method_missing(n, *a) = "#{n}#{a}"; define_method(:bar) { "b" + "ar" } }; [c.new.foo(1), c.new.bar] }
ok("eval", 42) { eval("x = #{40}; x + 2") }
ok("fibers", ["a0", "b0", "a1", "b1"]) { fs = %w[a b].map { |n| Fiber.new { 2.times { |i| Fiber.yield "#{n}#{i}" } } }; 2.times.flat_map { fs.map(&:resume) } }
ok("enumerators", [[1, "a"], [2, "b"]]) { a = [1, 2].each; b = %w[a b].each; [[a.next, b.next], [a.next, b.next]] }
ok("threads", ["t0", "t1", "t2"]) { 3.times.map { |i| Thread.new { Thread.pass; "t" + i.to_s } }.map(&:value) }
ok("queues", [0, 1, 2]) { q = Queue.new; t = Thread.new { 3.times { |i| q << i } }; r = 3.times.map { q.pop }; t.join; r }
ok("marshal", { a: [1, "two", 3.0, nil] }) { Marshal.load(Marshal.dump({ a: [1, "two", 3.0, nil] })) }
ok("encodings", "日本".encode("EUC-JP").bytes) { "日本".encode("UTF-16LE").encode("EUC-JP").bytes }
ok("time", "2023-11-14 22:13:20 UTC") { Time.at(1_700_000_000).utc.to_s }
ok("a process", "from sh\n") { `echo from sh` }
ok("pattern matching", ["Ann", [2, 3]]) { case({ name: "An" + "n", list: [1, 2, 3] }); in { name: String => n, list: [1, *rest] } then [n, rest] end }
ok("deep recursion", 300) { f = ->(n) { n == 0 ? 0 : [f.(n - 1), "x" * 3][0] + 1 }; f.(300) }
puts "done"
