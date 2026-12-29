# The modules build scripts lean on, and the ones linked into the program.
use strict;
use warnings;
use Config;
$| = 1;

# The prototype gives both arguments scalar context: a failed match or eval in a
# list would vanish and leave the name as the result.
sub ok($$) { my ($ok, $what) = @_; print $ok ? "ok" : "NOT OK", " $what\n"; }

# Every compiled module loads. Config lists threads, which this perl lacks.
for my $module (split ' ', $Config{static_ext}) {
    (my $name = $module) =~ s|/|::|g;
    next if $name eq "attributes" || $name eq "threads";
    ok(eval "require $name; 1", "load $name") or print $@;
}

(my $text = "The quick brown fox") =~ s/(\w+) (\w+)/$2 $1/;
ok($text eq "quick The brown fox", "substitution");
ok("a1b22c333" =~ /^(?:[a-z]\d+){3}$/ && "aXbX" =~ s/x/-/gir eq "a-b-", "regular expressions");
ok(join(",", sort { $b <=> $a } 3, 10, 2) eq "10,3,2", "sort with a block");
ok(sprintf("%.15g %d %s", 0.1 + 0.2, 2**31, 9007199254740993) eq "0.3 2147483648 9007199254740993",
    "64-bit integers and floating point");
{ use utf8; ok(lc("ÀÉ") eq "àé" && length("日本") == 2, "Unicode") }
ok(eval { local $SIG{ALRM} = sub { die "alarm\n" }; alarm 1; select undef, undef, undef, 10; 1 } ? 0
    : $@ eq "alarm\n", "alarm interrupts a wait");

require Digest::SHA;
ok(Digest::SHA::sha256_hex("abc") =~ /^ba7816bf8f01cfea/, "Digest::SHA");
require List::Util;
ok(List::Util::sum(1 .. 10) == 55 && List::Util::first(sub { $_ > 3 }, 1 .. 9) == 4, "List::Util");
require Data::Dumper;
{ no warnings 'once'; local $Data::Dumper::Terse = 1; local $Data::Dumper::Indent = 0;
  ok(Data::Dumper::Dumper({ a => [1, "b"] }) eq "{'a' => [1,'b']}", "Data::Dumper") }
require Storable;
ok(Storable::thaw(Storable::freeze([1, { x => 2 }]))->[1]{x} == 2, "Storable");
require POSIX;
ok(POSIX::floor(-1.5) == -2 && POSIX::strftime("%Y-%m-%d", gmtime 0) eq "1970-01-01", "POSIX");
require File::Temp; require File::Find; require File::Copy; require File::Path;
my $dir = File::Temp::tempdir(CLEANUP => 1);
File::Path::make_path("$dir/a/b");
open(my $f, ">", "$dir/a/b/file") or die; print $f "x" x 10; close $f;
File::Copy::copy("$dir/a/b/file", "$dir/a/copy");
my @found; File::Find::find(sub { push @found, $_ if -f }, $dir);
ok("@{[sort @found]}" eq "copy file" && -s "$dir/a/copy" == 10, "File::Temp, Path, Copy and Find");
ok(!eval { require threads; 1 } && $@ =~ /not built to support threads/, "no threads");
my @globbed = map { s|.*/||r } glob("$dir/a/*");
ok("@globbed" eq "b copy", "glob");
require IO::Socket::INET;
if (my $server = IO::Socket::INET->new(Listen => 1, LocalAddr => "127.0.0.1")) {
    if (!(my $pid = fork)) {
        my $client = IO::Socket::INET->new(PeerAddr => "127.0.0.1", PeerPort => $server->sockport) or exit 1;
        print $client "over tcp\n"; exit 0;
    }
    my $peer = $server->accept;
    ok(<$peer> eq "over tcp\n", "IO::Socket::INET");
}
require Compress::Zlib;
ok(Compress::Zlib::memGunzip(Compress::Zlib::memGzip("data" x 100)) eq "data" x 100, "Compress::Zlib");
require JSON::PP; require Time::HiRes; require Encode; require Math::BigInt;
ok(JSON::PP::decode_json('{"a":[1,2]}')->{a}[1] == 2, "JSON::PP");
ok(Encode::decode("shift_jis", "\x93\xfa") eq "\x{65e5}", "Encode");
ok(Math::BigInt->new(2)->bpow(100) eq "1267650600228229401496703205376", "Math::BigInt");
print "done\n";
