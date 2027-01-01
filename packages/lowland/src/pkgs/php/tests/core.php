<?php
// The language and the extensions linked into it. Prints one line per result.
function ok(string $what, callable $test, mixed $want = true): void {
    try { $got = $test(); } catch (Throwable $e) { $got = get_class($e) . ": " . $e->getMessage(); }
    echo $got === $want ? "ok $what\n" : "NOT OK $what: " . json_encode($got) . "\n";
}

foreach (["bcmath", "ctype", "curl", "date", "dom", "fileinfo", "filter", "hash", "json", "mbstring", "openssl", "pcntl", "pcre",
    "PDO", "pdo_sqlite", "Phar", "posix", "random", "readline", "session", "SimpleXML", "sockets", "sqlite3", "tokenizer",
    "xml", "xmlreader", "xmlwriter", "Zend OPcache", "zlib"] as $extension)
    ok("$extension is there", fn() => extension_loaded($extension));

ok("integers and overflow", fn() => [PHP_INT_SIZE, PHP_INT_MAX + 1], [4, 2147483648.0]);
ok("floating point", fn() => 0.1 + 0.2, 0.30000000000000004);
ok("sorting with a callback", function () { $a = [3, 10, 2]; usort($a, fn($x, $y) => $y <=> $x); return $a; }, [10, 3, 2]);
ok("sorting by key", function () { $a = ["b" => 1, "a" => 2]; ksort($a); return array_keys($a); }, ["a", "b"]);
ok("regular expressions", fn() => preg_replace_callback('/(\w)(\d+)/', fn($m) => $m[2] . $m[1], "a1 b22"), "1a 22b");
ok("Unicode", fn() => mb_strtoupper("àé日本"), "ÀÉ日本");
ok("generators", fn() => iterator_to_array((function () { $x = yield 1; yield 2; yield from [5]; })(), false), [1, 2, 5]);
ok("exceptions and finally", function () {
    $log = [];
    try { try { throw new LogicException("x"); } finally { $log[] = "finally"; } } catch (Exception $e) { $log[] = $e->getMessage(); }
    return $log;
}, ["finally", "x"]);
enum Suit: string { case Hearts = "H"; case Spades = "S"; }
readonly class Point { public function __construct(public int $x) {} }
ok("enums, match and readonly classes", fn() => match (Suit::from("S")) { Suit::Spades => (new Point(4))->x, default => 0 }, 4);
class Tracked { public static int $freed = 0; public ?Tracked $other = null; public function __destruct() { self::$freed++; } }
ok("destructors and the cycle collector", function () {
    for ($i = 0; $i < 100; $i++) { $a = new Tracked; $b = new Tracked; $a->other = $b; $b->other = $a; }
    unset($a, $b);
    gc_collect_cycles();
    return Tracked::$freed;
}, 200);
ok("deep recursion", function () { $f = function ($n) use (&$f) { return $n ? $f($n - 1) + 1 : 0; }; return $f(20000); }, 20000);
ok("large arrays go back to the allocator", function () {
    $before = memory_get_usage(true);
    for ($i = 0; $i < 5; $i++) { $a = range(1, 500000); $a = null; }
    gc_mem_caches();
    return memory_get_usage(true) - $before < 8 << 20;
});
ok("the allocator's limit", function () {
    exec(PHP_BINARY . " -n -d memory_limit=8M -r 'str_repeat(\"x\", 1 << 24);' 2>&1", $out, $status);
    return [$status, str_contains(implode("\n", $out), "Allowed memory size of 8388608 bytes exhausted")];
}, [255, true]);

ok("fibers", function () {
    $log = [];
    $fibers = [];
    foreach (["a", "b"] as $name)
        $fibers[$name] = new Fiber(function ($x) use ($name, &$log) {
            $got = Fiber::suspend("$name$x");
            $log[] = "$name got $got";
            return strtoupper($name);
        });
    foreach ($fibers as $f) $log[] = $f->start(1);
    foreach ($fibers as $name => $f) { $f->resume("r$name"); $log[] = $f->getReturn(); }
    return implode(" ", $log);
}, "a1 b1 a got ra A b got rb B");
ok("an exception through a fiber", function () {
    $f = new Fiber(function () { try { Fiber::suspend(); } catch (Exception $e) { throw new RuntimeException($e->getMessage() . "!"); } });
    $f->start();
    try { $f->throw(new Exception("in")); } catch (RuntimeException $e) { return $e->getMessage(); }
}, "in!");
ok("a fiber that is never finished", function () {
    $done = "";
    (function () use (&$done) {
        $f = new Fiber(function () use (&$done) { try { Fiber::suspend(); } finally { $done = "unwound"; } });
        $f->start();
    })();
    gc_collect_cycles();
    return $done;
}, "unwound");
ok("two hundred fibers", function () {
    $all = [];
    for ($i = 0; $i < 200; $i++) { $all[$i] = new Fiber(fn() => Fiber::suspend($i) + 1); $all[$i]->start(); }
    $sum = 0;
    foreach ($all as $i => $f) { $f->resume($i); $sum += $f->getReturn(); }
    return $sum;
}, 20100);

ok("JSON", fn() => json_decode(json_encode(["a" => [1, 2.5, null, "é"]]), true), ["a" => [1, 2.5, null, "é"]]);
ok("XML", function () {
    $doc = new DOMDocument;
    $doc->loadXML("<shop><item price='3'>tea</item><item price='5'>milk &amp; honey</item></shop>");
    return [(new DOMXPath($doc))->evaluate("string(//item[@price > 4])"), (string) simplexml_import_dom($doc)->item[0]["price"]];
}, ["milk & honey", "3"]);
ok("HTML", fn() => Dom\HTMLDocument::createFromString("<!doctype html><p class=a>one<p class=b>two")->querySelector("p.b")->textContent, "two");
ok("zlib", fn() => gzdecode(gzencode(str_repeat("abc", 1000))) === str_repeat("abc", 1000));
ok("OpenSSL", fn() => openssl_decrypt(openssl_encrypt("text", "aes-256-gcm", str_repeat("k", 32), 0, str_repeat("i", 12), $tag),
    "aes-256-gcm", str_repeat("k", 32), 0, str_repeat("i", 12), $tag), "text");
ok("PDO and SQLite", function () {
    $db = new PDO("sqlite:/tmp/test.db");
    $db->exec("create table t (n integer, s text)");
    $q = $db->prepare("insert into t values (?, ?)");
    foreach ([[1, "one"], [2, "two"]] as $row) $q->execute($row);
    return $db->query("select s from t where n > 1")->fetchColumn();
}, "two");
ok("SQLite calls back into PHP", function () {
    $db = new SQLite3(":memory:");
    $db->createFunction("twice", fn($x) => $x * 2);
    return $db->querySingle("select twice(21)");
}, 42);
ok("dates", fn() => (new DateTimeImmutable("@1700000000"))->setTimezone(new DateTimeZone("Australia/Perth"))->format("Y-m-d H:i"),
    "2023-11-15 06:13");
ok("streams and filters", function () {
    file_put_contents("php://filter/write=string.rot13/resource=/tmp/rot13", "hello");
    return file_get_contents("/tmp/rot13");
}, "uryyb");
ok("no dynamic loading", fn() => !function_exists("dl"));
ok("no OPcache preloading", fn() => ini_get("opcache.preload") === false && ini_get("opcache.preload_user") === false);
ok("include", function () {
    file_put_contents("/tmp/inc.php", '<?php return __LINE__ + 41;');
    return include "/tmp/inc.php";
}, 42);
echo "done\n";
