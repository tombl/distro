# What programs and gems rely on: gems, libraries in C, processes, threads and fibers.
%w[bigdecimal/util etc io/console open3 openssl pty rbconfig socket tempfile timeout yaml].each { require _1 }

def check(name, got, want) = got == want || abort("#{name}: #{got.inspect}, not #{want.inspect}")
def error(type) = begin; yield; nil; rescue type; type; end

# What can't work here is missing, rather than failing when called.
[[Process, :fork], [Process, :daemon], [IO::Buffer, :map]].each { |o, m| check("#{o}.#{m}", o.respond_to?(m), false) }
check("continuation", error(LoadError) { require "continuation" }, LoadError)
check("popen of a fork", error(NotImplementedError) { IO.popen("-") }, NotImplementedError)

check("a gem in C", [Gem.loaded_specs.key?("bigdecimal"), "0.1".to_d + "0.2".to_d == "0.3".to_d], [gem("bigdecimal") || true, true])
check("YAML", YAML.load(YAML.dump({ "a" => [1, "é", nil] })), { "a" => [1, "é", nil] })
check("a digest from OpenSSL", OpenSSL::Digest::SHA256.hexdigest("abc")[0, 8], "ba7816bf")
key = OpenSSL::PKey::EC.generate("prime256v1")
check("a signature", key.verify("SHA256", key.sign("SHA256", "text"), "text"), true)

check("backticks", `echo $((6 * 7))`, "42\n")
check("no such program", error(Errno::ENOENT) { spawn("/missing") }, Errno::ENOENT)
check("system", [system("exit 3"), $?.exitstatus], [false, 3])
check("capture3", Open3.capture3({ "V" => "v" }, "cat; echo $V >&2; pwd", stdin_data: "in\n", chdir: "/usr").first(2), ["in\n/usr\n", "v\n"])
check("a pipe both ways", IO.popen(%w[tr a-z A-Z], "r+") { |io| io << "up"; io.close_write; io.read }, "UP")
Tempfile.create do |file|
  Process.wait(spawn("echo out; echo err >&2", out: file, err: %i[child out], pgroup: true, umask: 0o77))
  check("redirections", File.read(file.path), "out\nerr\n")
end
sleeper = spawn("sleep 100")
Process.kill(:TERM, sleeper)
check("a signal", Process.wait2(sleeper).last.termsig, Signal.list["TERM"])
out, _, pid = PTY.spawn("tty")
check("a terminal", out.gets[%r{\A/dev/pts/}], "/dev/pts/")
Process.wait(pid)
trap(:USR1) { $caught = true }
Process.kill(:USR1, $$)
sleep 0.01 until $caught

server = TCPServer.new("127.0.0.1", 0)
echo = Thread.new { s = server.accept; s << s.gets.upcase; s.close }
check("sockets and threads", TCPSocket.open("127.0.0.1", server.addr[1]) { |s| s.puts("hi"); s.read }, "HI\n")
echo.join
counter = 0
lock = Mutex.new
4.times.map { Thread.new { 1000.times { lock.synchronize { counter += 1 } } } }.each(&:join)
check("a mutex", counter, 4000)
check("a timeout in a loop", error(Timeout::Error) { Timeout.timeout(0.2) { loop {} } }, Timeout::Error)
primes = Enumerator.new { |y| (2..).each { |n| y << n if (2..n / 2).none? { |d| (n % d).zero? } } }
check("a fiber's generator", 5.times.map { primes.next }, [2, 3, 5, 7, 11])
check("ractors", 3.times.map { |i| Ractor.new(i) { |n| n * n } }.map(&:value), [0, 1, 4])

# Recursion ends in an exception, on a thread's and a fiber's smaller stacks too.
def each_again = [1].each { each_again }
def again = again + 1
%i[again each_again].each do |name|
  check(name, error(SystemStackError) { send(name) }, SystemStackError)
  check("#{name} on a thread", Thread.new { error(SystemStackError) { send(name) } }.value, SystemStackError)
  check("#{name} in a fiber", Fiber.new { error(SystemStackError) { send(name) } }.resume, SystemStackError)
end
puts "ok"
