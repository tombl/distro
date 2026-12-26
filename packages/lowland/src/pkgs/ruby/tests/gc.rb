# Runs ordinary code while every allocation collects garbage, and then while the
# collector also moves every object it may. A live object that the collector
# doesn't see on the stack gets freed or moved, and a check or Ruby itself fails.
%w[bigdecimal digest json open3 ripper stringio strscan zlib].each { require _1 }

CHECKS = {
  "strings" => -> { [3.times.map { |i| "a#{i}" + "-" + "b#{i}" }.join(","), "a0-b0,a1-b1,a2-b2"] },
  "format" => -> { [format("%03d %.2f %s", 7, 1.5, "a" + "bc"), "007 1.50 abc"] },
  "sort_by" => -> { [%w[ccc a bb].map(&:dup).sort_by { |s| [s.size, s] }, %w[a bb ccc]] },
  "hashes" => -> { h = {}; 2.times { |i| h["k#{i}"] = ["v#{i}"] }; [h.merge({}), { "k0" => ["v0"], "k1" => ["v1"] }] },
  "integers" => -> { [(10**30).divmod(7), [10**30 / 7, 10**30 % 7]] },
  "rationals" => -> { [Rational(1, 2) + Rational(1, 3), Rational(5, 6)] },
  "complex numbers" => -> { [Complex(3, 4)**2, Complex(-7, 24)] },
  "decimals" => -> { [(BigDecimal("1.1") * 3).to_s, "0.33e1"] },
  "regexps" => -> { ["on 2026-12-25".match(/(\d+)-(\d+)/).captures, %w[2026 12]] },
  "gsub" => -> { ["ab".gsub(/./) { |c| "<#{c}>" }, "<a><b>"] },
  "encodings" => -> { ["日本".encode("UTF-16LE").encode("UTF-8"), "日本"] },
  # time.c keeps an object in a 64-bit integer.
  "far times" => -> { [3.times.map { Time.at(2**40).utc.to_s }.uniq, ["36812-02-20 00:36:16 UTC"]] },
  "ranges" => -> { [(2**70..2**70 + 1).to_a, [2**70, 2**70 + 1]] },
  "exceptions" => -> { [begin; begin; raise "x#{1}"; ensure; "y" * 9; end; rescue => e; e.message; end, "x1"] },
  "raising through C" => -> { [begin; [2, 1].sort_by { |x| raise "in #{x}" if x == 1; x }; rescue => e; e.message; end, "in 1"] },
  "throw" => -> { [catch(:t) { begin; [1].each { throw :t, "v" + "1" }; ensure; "z" * 9; end }, "v1"] },
  "eval" => -> { [eval("x = #{40}; x + 2"), 42] },
  "enumerators" => -> { a = [1, 2].each; b = %w[a b].each; [2.times.map { [a.next, b.next] }, [[1, "a"], [2, "b"]]] },
  "lazy enumerators" => -> { [(0..).lazy.select(&:even?).map { |x| x * x }.first(3), [0, 4, 16]] },
  "fibers" => -> { fs = %w[a b].map { |n| Fiber.new { 2.times { |i| Fiber.yield "#{n}#{i}" } } }; [2.times.flat_map { fs.map(&:resume) }, %w[a0 b0 a1 b1]] },
  "threads" => -> { [3.times.map { |i| Thread.new { Thread.pass; "t" + i.to_s } }.map(&:value), %w[t0 t1 t2]] },
  "queues" => -> { q = Queue.new; t = Thread.new { 3.times { |i| q << "q#{i}" } }; r = 3.times.map { q.pop }; t.join; [r, %w[q0 q1 q2]] },
  "ractors" => -> { r = Ractor.new { "r" + receive }; r.send("1"); [r.value, "r1"] },
  "marshal" => -> { [Marshal.load(Marshal.dump({ a: [1, "two", 3.0, nil] })), { a: [1, "two", 3.0, nil] }] },
  "weak references" => -> { w = ObjectSpace::WeakMap.new; k = "k" + ""; v = "v" + ""; w[k] = v; [w[k], "v"] },
  "json" => -> { [JSON.parse(JSON.generate({ "a" => [1, "é", nil, 1.5] })), { "a" => [1, "é", nil, 1.5] }] },
  "strscan" => -> { s = StringScanner.new(StringIO.new("ab12").read); [[s.scan(/[a-z]+/), s.scan(/\d+/)], %w[ab 12]] },
  "digests" => -> { [Digest::MD5.hexdigest("ab" + "c"), "900150983cd24fb0d6963f7d28e17f72"] },
  "zlib" => -> { [Zlib::Inflate.inflate(Zlib::Deflate.deflate("hello" * 50)), "hello" * 50] },
  "ripper" => -> { [Ripper.sexp("a + b { |x| x }")[1][0][0], :binary] },
  "processes" => -> { o, s = Open3.capture2("tr a-z A-Z", stdin_data: "ab"); [[o, s.exitstatus], ["AB", 0]] },
}

def check(name, block)
  got, want = yield(block)
  abort "#{name}: #{got.inspect}, not #{want.inspect}" unless got == want
end

CHECKS.each do |name, block|
  check("#{name} under stress", block) { |b| GC.stress = true; b.call.tap { GC.stress = false } }
  check("#{name} while moving", block) { |b| GC.auto_compact = GC.stress = true; b.call.tap { GC.auto_compact = GC.stress = false } }
end

kept = (0...30_000).map { |i| "s#{i}" }.select.with_index { |_, i| i % 3 == 0 }
moved = GC.compact[:moved].values.sum
abort "only #{moved} objects moved" if moved < 1000
GC.verify_compaction_references(toward: :empty, expand_heap: true)
abort "compaction lost strings" unless kept.each_with_index.all? { |s, i| s == "s#{i * 3}" }
puts "ok"
