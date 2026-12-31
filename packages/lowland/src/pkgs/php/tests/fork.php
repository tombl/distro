<?php
// pcntl_fork(), whose child goes on in the script. Prints one line per result.
function ok(string $what, mixed $got, mixed $want): void {
    echo $got === $want ? "ok $what\n" : "NOT OK $what: " . json_encode($got) . "\n";
}

function status(int $pid): int {
    pcntl_waitpid($pid, $status);
    return pcntl_wexitstatus($status);
}

[$ours, $theirs] = stream_socket_pair(STREAM_PF_UNIX, STREAM_SOCK_STREAM, 0);

$memory = "parent";
$data = range(1, 1000);
$pid = pcntl_fork();
if (!$pid) {
    $memory = "child";
    exit(array_sum($data) === 500500 ? 7 : 1);
}
ok("the child has the memory", status($pid), 7);
ok("the parent keeps its own", $memory, "parent");

class Nested {
    public int $finished = 0;

    function run(int $depth): string {
        foreach ([1, 2] as $i) {
            try {
                return $depth ? $this->run($depth - 1) . $i : (pcntl_fork() ? "parent" : "child");
            } finally {
                $this->finished++;
            }
        }
    }
}
$nested = new Nested;
$who = $nested->run(5);
if (str_starts_with($who, "child")) {
    fwrite($theirs, "$who $nested->finished\n");
    exit;
}
ok("the child returns to its callers", fgets($ours), "child11111 6\n");
ok("and so does the parent", $who, "parent11111");
ok("the child ends well", pcntl_wait($status) > 0 && $status === 0, true);

$children = [];
for ($i = 0; $i < 10; $i++) {
    $pid = pcntl_fork();
    if (!$pid) {
        usleep(1000);
        exit($i);
    }
    $children[] = $pid;
}
ok("ten children", array_map(status(...), $children), range(0, 9));

$pid = pcntl_fork();
if (!$pid) {
    $grandchild = pcntl_fork();
    exit($grandchild ? status($grandchild) + 1 : 3);
}
ok("a child of a child", status($pid), 4);

$pid = pcntl_fork();
if (!$pid) {
    ini_set("display_errors", 0);
    ini_set("log_errors", 0);
    throw new Exception("not caught");
}
ok("an exception that isn't caught", status($pid), 255);

$parent = getmypid();
register_shutdown_function(function () use ($parent, $theirs) {
    if (getmypid() !== $parent) fwrite($theirs, "shutdown ");
});
class Destroyed {
    function __construct(private int $parent, private $stream) {}
    function __destruct() {
        if (getmypid() !== $this->parent) fwrite($this->stream, "destructor");
    }
}
$object = new Destroyed($parent, $theirs);
$pid = pcntl_fork();
if (!$pid) exit;
status($pid);
ok("shutdown functions and destructors", fread($ours, 100), "shutdown destructor");
unset($object);

$pid = call_user_func("pcntl_fork");
if (!$pid) exit(5);
ok("through call_user_func()", status($pid), 5);

function refused(callable $test): bool {
    try {
        $test();
    } catch (Error $e) {
        return str_contains($e->getMessage(), "can't be called");
    }
    return false;
}
ok("refused in a callback from C", refused(fn() => array_map(fn() => pcntl_fork(), [1])), true);
ok("refused in a generator", refused(fn() => (function () { yield pcntl_fork(); })()->current()), true);
ok("refused in a fiber", refused(fn() => (new Fiber(fn() => pcntl_fork()))->start()), true);
$fiber = new Fiber(fn() => Fiber::suspend());
$fiber->start();
ok("refused beside a fiber", refused(fn() => pcntl_fork()), true);
$fiber->resume();
unset($fiber);
$pid = pcntl_fork();
if (!$pid) exit(6);
ok("fine after the fiber", status($pid), 6);
echo "done\n";
