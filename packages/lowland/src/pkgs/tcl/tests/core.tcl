# The language and its library. Prints one line per result.
proc ok {what script want} {
    if {[catch {uplevel #0 $script} got]} { puts "NOT OK $what: error: $got"; return }
    puts [expr {$got eq $want ? "ok $what" : "NOT OK $what: $got"}]
}

ok "version" {info patchlevel} $env(TCL_WANT)
ok "library" {file isfile [file join $tcl_library init.tcl]} 1
ok "integers of any size" {expr {2 ** 100 + 1}} 1267650600228229401496703205377
ok "floating point" {expr {0.1 + 0.2}} 0.30000000000000004
ok "Unicode" {string toupper "àé日本"} "ÀÉ日本"
ok "encodings" {encoding convertto utf-8 "é"} "\u00c3\u00a9"
ok "regular expressions" {regsub -all {(\w)(\d+)} "a1 b22" {<\2\1>}} "<1a> <22b>"
ok "lists" {lsort -integer -decreasing [lmap x {3 10 2} {expr {$x * 2}}]} "20 6 4"
ok "dictionaries" {dict get [dict merge {a 1 b 2} {b 3}] b} 3
ok "dates" {clock format 86400 -gmt 1 -format "%Y-%m-%d %a"} "1970-01-02 Fri"
ok "time zones" {clock format 1700000000 -timezone :Australia/Perth -format %H:%M} "06:13"
ok "errors" {catch {error boom} message options; dict get $options -errorinfo} "boom\n    while executing\n\"error boom\""
ok "try and finally" {try {error x} on error m {set r $m} finally {append r y}; set r} xy
ok "coroutines" {
    proc count {} { yield; foreach i {1 2 3} { yield $i } }
    coroutine next count
    list [next] [next] [next]
} "1 2 3"
ok "deep recursion" {proc down n {expr {$n ? [down [expr {$n - 1}]] + 1 : 0}}; down 900} 900
ok "recursion limit" {proc forever {} forever; catch forever m; string match "too many nested*" $m} 1
ok "deep recursion in C" {
    interp recursionlimit {} 5000
    proc nest n { if {$n} { eval [list nest [incr n -1]] } else { return bottom } }
    nest 1000
} bottom
ok "objects" {
    oo::class create Counter { variable n; constructor {} {set n 0}; method up {} {incr n} }
    set c [Counter new]; $c up; $c up
} 2
ok "namespaces" {namespace eval a {variable v 7; proc get {} {variable v; set v}}; a::get} 7
ok "child interpreters" {set i [interp create -safe]; list [$i eval {expr 6 * 7}] [catch {$i eval {open /etc/passwd}}]} "42 1"
ok "compression" {zlib gunzip [zlib gzip [string repeat abc 1000]]} [string repeat abc 1000]
ok "binary data" {binary scan [binary format Iu 258] cucucucu a b c d; list $a $b $c $d} "0 0 1 2"
ok "files" {
    set f [open /tmp/file w]; puts $f "one\ntwo"; close $f
    set f [open /tmp/file]; set lines [split [read -nonewline $f] \n]; close $f; set lines
} "one two"
ok "globbing" {close [open /tmp/x.a w]; close [open /tmp/y.a w]; lsort [glob -tails -directory /tmp *.a]} "x.a y.a"
ok "events" {after 20 {set done timer}; vwait done; set done} timer
ok "sockets" {
    proc accept {channel host port} { puts $channel "hello [gets $channel]"; close $channel }
    set server [socket -server accept -myaddr 127.0.0.1 0]
    set client [socket 127.0.0.1 [lindex [fconfigure $server -sockname] 2]]
    puts $client tcl; flush $client
    fileevent $client readable {set reply [gets $client]}
    vwait reply; close $client; close $server; set reply
} "hello tcl"
ok "archives" {
    file mkdir /tmp/tree; set f [open /tmp/tree/inside w]; puts -nonewline $f packed; close $f
    zipfs mkzip /tmp/a.zip /tmp/tree /tmp/tree
    zipfs mount /tmp/a.zip archive
    set f [open [zipfs root]archive/inside]; set data [read $f]; close $f
    zipfs unmount archive; set data
} packed
ok "msgcat" {package require msgcat; msgcat::mcset en hi hello; msgcat::mclocale en; msgcat::mc hi} hello
ok "http is there" {package require http; info commands ::http::geturl} ::http::geturl
ok "load reports that it can't" {catch {load /tmp/none.so None}} 1
puts done
