# Every way perl starts a process. Prints one line per result.
use strict;
use warnings;
$| = 1;

# Scalar context: a failed match in a list would leave the name as the result.
sub ok($$) { my ($ok, $what) = @_; print $ok ? "ok" : "NOT OK", " $what\n"; }
sub status { my ($pid) = @_; waitpid($pid, 0) == $pid or return "wait: $!"; $? >> 8 }

# system(), backticks and exec, with and without a shell
ok(system("true; exit 3") >> 8 == 3, "system through a shell");
ok(system("/bin/sh", "-c", "exit 4") >> 8 == 4, "system with a list");
ok(system({ "/bin/true" } "false") >> 8 == 1, "system with another argv[0]");
{ no warnings "exec"; ok(system("/no/such/program") == -1 && $!{ENOENT}, "system reports a failed exec"); }
my $out = `echo one; echo two`;
ok($out eq "one\ntwo\n" && $? == 0, "backticks");
my @lines = `echo one; echo two; exit 5`;
ok(@lines == 2 && $? >> 8 == 5, "backticks in list context keep the status");

# Pipes to and from commands
open(my $in, "-|", "/bin/echo", "a b", "c") or die $!;
ok(<$in> eq "a b c\n" && close $in, "pipe from a list");
open($in, "echo piped; exit 6 |") or die $!;
ok(<$in> eq "piped\n" && !close($in) && $? >> 8 == 6, "pipe from a shell command");
open(my $to, "|-", "read x; test \"\$x\" = hello") or die $!;
print $to "hello\n";
ok(close $to, "pipe to a command");
{ no warnings "exec"; ok(!open($in, "-|", "/no/such/program", "x") && $!{ENOENT}, "a pipe reports a failed exec"); }

# fork: both sides keep their variables and call stack
my $shared = "parent";
sub deep {
    my ($n, @kept) = @_;
    return deep($n - 1, @kept, $n) if $n;
    my $pid = fork // die "fork: $!";
    return ($pid, @kept) if $pid;
    $shared = "child";
    return (0, @kept);
}
my ($pid, @kept) = deep(20);
if (!$pid) { exit(@kept == 20 && $kept[0] == 20 && $shared eq "child" ? 7 : 1) }
ok(status($pid) == 7 && $shared eq "parent" && @kept == 20, "fork inside nested subs");

$pid = 0;
for my $i (1 .. 3) {
    my $local = $i * 2;
    $pid = fork // die;
    next if $pid;
    my $sum = eval { die { value => $local } if $local; 0 } // $@->{value};
    exit $sum;
}
my %codes;
while ((my $p = wait) > 0) { $codes{ $? >> 8 }++ }
ok(join(",", sort keys %codes) eq "2,4,6", "fork in a loop, with eval and die in the child");

if (!($pid = eval { fork // die })) { eval { die "x\n" }; exit($@ eq "x\n" ? 8 : 1) }
ok(status($pid) == 8, "fork inside eval");

if (!($pid = fork)) { my $inner = fork; exit 9 if !$inner; exit(status($inner) == 9 ? 10 : 1) }
ok(status($pid) == 10, "a child can fork again");

if (!($pid = fork)) { open STDERR, ">", "/dev/null"; die "uncaught\n" }
ok(status($pid) != 0, "an uncaught die ends the child");

if (!($pid = fork)) { exec "/bin/sh", "-c", "exit 11"; exit 1 }
ok(status($pid) == 11, "fork and exec");

$pid = open(my $kid, "-|") // die "fork: $!";
if (!$pid) { print "from the child, $_\n" for 1 .. 2; exit 12 }
my @said = <$kid>;
close $kid;
ok(@said == 2 && $said[1] eq "from the child, 2\n" && $? >> 8 == 12, 'open "-|" forks');

$pid = open($kid, "|-") // die "fork: $!";
if (!$pid) { my $line = <STDIN>; exit($line eq "to the child\n" ? 13 : 1) }
print $kid "to the child\n";
close $kid;
ok($? >> 8 == 13, 'open "|-" forks');

# END blocks and destructors run once in each process
my $log = "/tmp/end-log";
{
    package Scoped;
    sub new { bless [] }
    sub DESTROY { main::note("destroy") }
}
sub note { open my $f, ">>", $log or die; print $f shift, "\n"; close $f }
END { note("end") if defined $log }
if (!($pid = fork)) { my $object = Scoped->new; exit 0 }
status($pid);
open(my $f, "<", $log) or die "no log: $!";
ok(join("", sort <$f>) eq "destroy\nend\n", "END and DESTROY run in the child");
undef $log;

# Signals between the two
pipe(my $r, my $w) or die;
if (!($pid = fork)) {
    $SIG{USR1} = sub { exit 14 };
    syswrite $w, "x";
    sleep 1 while 1;
}
sysread $r, my $ready, 1;
kill USR1 => $pid;
ok(status($pid) == 14, "a child handles signals");

# Modules built on fork
require IPC::Open3;
my $child = IPC::Open3::open3(my $cin, my $cout, undef, "/bin/sh", "-c", "read x; echo got \$x; exit 15");
print $cin "input\n";
close $cin;
my $got = <$cout>;
ok($got eq "got input\n" && status($child) == 15, "IPC::Open3");

# Code perl calls from C can fork if the child execs, exits or dies out of it
my @sorted = sort { if (!($pid = fork)) { exit 16 } waitpid($pid, 0); $? >> 8 == 16 ? $a <=> $b : 0 } 2, 1;
ok("@sorted" eq "1 2", "a child of a sort block can exit");
if (!($pid = fork)) {
    my $caught = eval { my @x = sort { if (!fork) { die "out\n" } wait; exit($? >> 8) } 2, 1; 1 };
    exit($@ eq "out\n" ? 17 : 1);
}
ok(status($pid) == 17, "a child of a sort block can die into an outer eval");
if (!($pid = fork)) {
    open STDERR, ">", "/tmp/returned";
    my @x = sort { if (!fork) { return 0 } wait; exit($? >> 8) } 2, 1;
}
ok(status($pid) == 255 && -s "/tmp/returned", "a child returning from a sort block is an error");
print "done\n";
