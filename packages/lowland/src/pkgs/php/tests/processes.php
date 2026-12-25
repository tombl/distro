<?php
// Every way PHP starts a program, and signals. Prints one line per result.
function ok(string $what, callable $test, mixed $want = true): void {
    try { $got = $test(); } catch (Throwable $e) { $got = get_class($e) . ": " . $e->getMessage(); }
    echo $got === $want ? "ok $what\n" : "NOT OK $what: " . json_encode($got) . "\n";
}

ok("exec", function () { $last = exec("echo one; echo two; exit 3", $lines, $status); return [$last, $lines, $status]; }, ["two", ["one", "two"], 3]);
ok("shell_exec", fn() => shell_exec("echo hi"), "hi\n");
ok("system", function () { ob_start(); system("echo shown", $status); return [ob_get_clean(), $status]; }, ["shown\n", 0]);
ok("popen to read", function () { $p = popen("echo piped", "r"); $s = fgets($p); return [$s, pclose($p)]; }, ["piped\n", 0]);
ok("popen to write", function () { $p = popen("cat > /tmp/popen", "w"); fwrite($p, "written"); pclose($p); return file_get_contents("/tmp/popen"); }, "written");
ok("proc_open with three pipes", function () {
    $p = proc_open(["sh", "-c", 'read x; echo "out $x $VAR"; echo err >&2; pwd; exit 5'], [["pipe", "r"], ["pipe", "w"], ["pipe", "w"]],
        $pipes, "/usr", ["VAR" => "env", "PATH" => "/usr/bin:/bin"]);
    fwrite($pipes[0], "in\n");
    fclose($pipes[0]);
    $out = [stream_get_contents($pipes[1]), stream_get_contents($pipes[2])];
    return [...$out, proc_close($p)];
}, ["out in env\n/usr\n", "err\n", 5]);
ok("proc_open to files", function () {
    $p = proc_open(["echo", "to a file"], [1 => ["file", "/tmp/out", "w"]], $pipes);
    proc_close($p);
    return file_get_contents("/tmp/out");
}, "to a file\n");
ok("proc_open of a missing program", fn() => @proc_open(["/no/such/program"], [], $pipes), false);
ok("proc_terminate and its status", function () {
    $p = proc_open(["sleep", "60"], [], $pipes);
    proc_terminate($p);
    while (($s = proc_get_status($p))["running"]) usleep(10000);
    return [$s["signaled"], $s["termsig"]];
}, [true, 15]);
ok("a signal handler", function () {
    pcntl_async_signals(true);
    $got = 0;
    pcntl_signal(SIGUSR1, function ($n) use (&$got) { $got = $n; });
    posix_kill(getmypid(), SIGUSR1);
    usleep(1000);
    return $got;
}, 10);
ok("pcntl_fork", function () { $pid = pcntl_fork(); if (!$pid) exit(7); pcntl_waitpid($pid, $status); return pcntl_wexitstatus($status); }, 7);
ok("streams between sockets", function () {
    $server = stream_socket_server("tcp://127.0.0.1:0");
    $client = stream_socket_client("tcp://" . stream_socket_get_name($server, false));
    $peer = stream_socket_accept($server);
    fwrite($client, "over tcp\n");
    return fgets($peer);
}, "over tcp\n");
echo "done\n";
