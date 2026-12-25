p='arch/wasm/kernel/irq.c'; s=open(p).read()
a=s.index('<<<<<<< '); b=s.index('>>>>>>> '); e=s.index('\n',b)+1
s=s[:a]+'''	u64 summary;

	/* Every irq enable comes here, and a read costs far less than an xchg. */
	if (!atomic64_read(&p->summary))
		return;
	summary = atomic64_xchg(&p->summary, 0);
'''+s[e:]
s=s.replace('''	if (atomic64_read(&irq_unclaimed.summary))
		run_pending(&irq_unclaimed);
''','''	run_pending(&irq_unclaimed);
''')
open(p,'w').write(s)
