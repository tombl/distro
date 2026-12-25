# Every way Tcl starts a program. Prints one line per result.
proc ok {what script want} {
    if {[catch {uplevel #0 $script} got]} { puts "NOT OK $what: error: $got"; return }
    puts [expr {$got eq $want ? "ok $what" : "NOT OK $what: $got"}]
}

ok "exec" {exec echo "a b" c} "a b c"
ok "a pipeline" {exec printf "b\\na\\nc\\n" | sort | tr abc xyz} "x\ny\nz"
ok "input from a value" {exec cat << "typed in"} "typed in"
ok "redirections" {
    exec echo first > /tmp/out; exec echo second >> /tmp/out; exec cat < /tmp/out
} "first\nsecond"
ok "standard error with the output" {exec sh -c "echo out; echo err >&2" 2>@1} "out\nerr"
ok "standard error to a file" {exec sh -c "echo err >&2" 2> /tmp/err; exec cat /tmp/err} err
ok "both through a pipe" {exec sh -c "echo err >&2" |& tr a-z A-Z} ERR
ok "output to a channel" {set f [open /tmp/chan w]; exec echo chan >@ $f; close $f; exec cat /tmp/chan} chan
ok "exit statuses" {catch {exec sh -c "exit 3"} m o; lrange [dict get $o -errorcode] 0 0} CHILDSTATUS
ok "the number" {lindex [dict get $o -errorcode] 2} 3
ok "signals" {catch {exec sh -c {kill -TERM $$}} m o; lindex [dict get $o -errorcode] 2} SIGTERM
ok "errors on stderr" {catch {exec sh -c "echo bad >&2"} m; set m} bad
ok "a missing program" {catch {exec /no/such/program} m o; list $m [lrange [dict get $o -errorcode] 0 1]} \
    {{couldn't execute "/no/such/program": no such file or directory} {POSIX ENOENT}}
ok "a missing program in a pipeline" {catch {exec echo x | no-such-program}} 1
ok "in the background" {
    set pid [exec sh -c "sleep 0.1; echo background > /tmp/bg" &]
    while {![file exists /tmp/bg] || ![file size /tmp/bg]} { after 20 }
    list [string is integer $pid] [exec cat /tmp/bg]
} "1 background"
ok "a pipe to read" {set p [open "|sh -c {echo 1; echo 2}"]; set r [read $p]; close $p; set r} "1\n2\n"
ok "a pipe both ways" {
    set p [open "|tr a-z A-Z" r+]; puts $p shout; close $p write; set r [gets $p]; close $p; set r
} SHOUT
ok "a pipe's exit status" {set p [open "|sh -c {exit 4}"]; read $p; catch {close $p} m o; lindex [dict get $o -errorcode] 2} 4
ok "a pipe with events" {
    set p [open "|sh -c {sleep 0.05; echo late}"]; fconfigure $p -blocking 0
    fileevent $p readable {if {[gets $p line] >= 0} {set got $line}}
    vwait got; close $p; set got
} late
ok "the environment" {set env(GREETING) hi; exec sh -c {echo $GREETING}} hi
ok "the directory" {cd /usr; exec pwd} /usr
ok "many in turn" {for {set i 0; set s 0} {$i < 30} {incr i} {incr s [exec echo $i]}; set s} 435
puts done
