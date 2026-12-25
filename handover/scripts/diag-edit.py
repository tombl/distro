p='.amp/in/orb-backup/diag-patch.py'; s=open(p).read()
a=s.index('  const probe = '); b=s.index("'''+s[b:]")
s=s[:a]+r'''  await sh("echo 1 > /proc/sys/kernel/sysrq; echo 8 > /proc/sys/kernel/printk");
  const probe = "for p in /proc/[0-9]*; do n=; st=; while read -r k v; do case $k in Name:) n=$v;; State:) st=$v;; esac; done < $p/status; case $st in S*|I*) ;; *) read -r w < $p/wchan; echo $p $n $st $w;; esac; done; while read -r l; do echo $l; done < /tmp/apk.log; while read -r k v; do case $k in Dirty:|Writeback:) echo $k $v;; esac; done < /proc/meminfo; while read -r k a b c d r; do case $k in cpu*) echo $k $a $c $d $r;; esac; done < /proc/stat";
  for (let i = 0; i < 5; i++) { await sleep(6000); let r; try { r = await sh(probe, 12_000); log(`probe ${i}: ${r.out.replaceAll("\\n", " | ")}`); } catch { log(`probe ${i} STUCK`); } await state("host"); if (!r) break; }
  for (const k of ["w", "l"]) { await type(`echo ${k} > /proc/sysrq-trigger`); await sleep(3000); }
  log("terminal:", (await text()).slice(-9000)); process.exit(0);
'''+s[b:]
open(p,'w').write(s)
