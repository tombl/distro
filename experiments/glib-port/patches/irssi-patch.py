import sys,re
def sub(p,*prs):
    s=open(p).read()
    for a,b in prs:
        assert s.count(a)==1,(p,a,s.count(a)); s=s.replace(a,b)
    open(p,'w').write(s)
sub('src/core/signals.c',('#include <irssi/src/core/signals.h>\n','#include <irssi/src/core/signals.h>\n#include <irssi/src/core/misc.h>\n'),('''		hook->func(arglist[0], arglist[1], arglist[2], arglist[3],
			   arglist[4], arglist[5]);
''','''		call_function((GFunc) hook->func, arglist[0], arglist[1], arglist[2],
			      arglist[3], arglist[4], arglist[5]);
'''))
sub('src/core/misc.h',('char *my_asctime(time_t t);','''char *my_asctime(time_t t);

/* fork(), and call a function in the child, which exits with its result */
int fork_call(int (*child)(void *), void *data);

/* Call a function that may take fewer arguments */
void call_function(GFunc func, const void *a, const void *b, const void *c, const void *d,
                   const void *e, const void *f);'''))
s=open('src/core/misc.c').read()
s=s.replace('#include "module.h"\n','#ifdef __wasm__\n#define _GNU_SOURCE /* for clone() */\n#endif\n#include "module.h"\n',1)
s=s.replace('#include <irssi/src/core/commands.h>\n','''#include <irssi/src/core/commands.h>
#ifdef __wasm__
#include <sched.h>
#include <signal.h>
#endif
''',1)
x='''		rec->function(rec->data, source, icond);
'''
assert s.count(x)==1
s=s.replace(x,'''		call_function((GFunc) rec->function, rec->data, source,
		              GINT_TO_POINTER(icond), NULL, NULL, NULL);
''')
s=s+'''
void call_function(GFunc func, const void *a, const void *b, const void *c, const void *d,
                   const void *e, const void *f)
{
#define P const void *
#ifdef __wasm__
	/* A WebAssembly program can only call a function as its exact type */
#define TRY(types, values) \\
	if (__builtin_wasm_test_function_pointer_signature((void(*) types) func)) { \\
		((void(*) types) func) values; \\
		return; \\
	} \\
	if (__builtin_wasm_test_function_pointer_signature((int(*) types) func)) { \\
		((int(*) types) func) values; \\
		return; \\
	}
	TRY((void), ())
	TRY((P), (a))
	TRY((P, P), (a, b))
	TRY((P, P, P), (a, b, c))
	TRY((P, P, P, P), (a, b, c, d))
	TRY((P, P, P, P, P), (a, b, c, d, e))
#undef TRY
#endif
	((void(*)(P, P, P, P, P, P)) func)(a, b, c, d, e, f);
#undef P
}

int fork_call(int (*child)(void *), void *data)
{
	int pid;
#ifdef __wasm__
	/* WebAssembly can't copy its call stack for fork(), but can start a
	   function in a copy of its memory */
	const size_t size = 256 * 1024;
	char *stack = g_malloc(size);

	pid = clone(child, stack + size, SIGCHLD, data);
	g_free(stack);
#else
	pid = fork();
	if (pid == 0)
		_exit(child(data));
#endif
	return pid;
}
'''
open('src/core/misc.c','w').write(s)
sub('src/core/net-nonblock.c',('#include <irssi/src/core/pidwait.h>\n','#include <irssi/src/core/misc.h>\n#include <irssi/src/core/pidwait.h>\n'),
('''/* nonblocking gethostbyname(), ip (IPADDR)''','''typedef struct {
	const char *addr;
	GIOChannel *pipe;
} RESOLVE_REC;

static int net_resolve(void *data)
{
	RESOLVE_REC *resolve = data;
	RESOLVED_IP_REC rec;
	const char *errorstr;

	srand(time(NULL));

	memset(&rec, 0, sizeof(rec));
	rec.error = net_gethostbyname(resolve->addr, &rec.ip4, &rec.ip6);
	if (rec.error == 0) {
		errorstr = NULL;
	} else {
		errorstr = net_gethosterror(rec.error);
		rec.errlen = errorstr == NULL ? 0 : strlen(errorstr)+1;
	}

	i_io_channel_write_block(resolve->pipe, &rec, sizeof(rec));
	if (rec.errlen != 0)
		i_io_channel_write_block(resolve->pipe, (void *) errorstr, rec.errlen);

	return 99;
}

/* nonblocking gethostbyname(), ip (IPADDR)'''),
('''	RESOLVED_IP_REC rec;
	const char *errorstr;
	int pid;

	(void) reverse''','''	RESOLVE_REC resolve = { addr, pipe };
	int pid;

	(void) reverse'''),('	pid = fork();','	pid = fork_call(net_resolve, &resolve);'))
s=open('src/core/net-nonblock.c').read()
a=s.index('	if (pid != 0) {\n		/* failed! */'); b=s.index('	/* we used blocking lookup */')
s=s[:a]+'''	/* failed! */
	g_warning("net_connect_thread(): fork() failed! "
		  "Using blocking resolving");
	net_resolve(&resolve);

'''+s[b:]
open('src/core/net-nonblock.c','w').write(s)
p='src/fe-common/core/fe-exec.c'; s=open(p).read()
a=s.index('static void process_exec(PROCESS_REC'); 
c0=s.index('	/* child process, try to clean up everything */\n	setsid();'); c1=s.index('	_exit(-1);\n}\n',c0)
child=s[c0:c1]
s=s[:c0].rstrip()+'\n}\n'+s[c1+len('	_exit(-1);\n}\n'):]
child=child.replace('	/* child process, try to clean up everything */\n','	/* try to clean up everything */\n')
child=child.replace('dup2(in[0]','dup2(args->in').replace('dup2(out[1]','dup2(args->out')
child=child.replace('cmd','args->cmd').replace('rec->shell','args->rec->shell').replace('args = g_strsplit','argv = g_strsplit').replace('execvp(args[0], args)','execvp(argv[0], argv)').replace('args[0], g_strerror','argv[0], g_strerror')
new='''typedef struct {
	PROCESS_REC *rec;
	const char *cmd;
	int in, out;
} EXEC_REC;

static int process_exec_child(void *data)
{
	EXEC_REC *args = data;
	const char *shell_args[4] = { FHS_PREFIX "/bin/sh", "-c", args->cmd, NULL };
	char **argv;
	int n;

'''+child+'''	return -1;
}

'''
s=s[:a]+new+s[a:]
for x,y in [('''	const char *shell_args[4] = { FHS_PREFIX "/bin/sh", "-c", NULL, NULL };
	char **args;
	int in[2], out[2];
        int n;
''','''	int in[2], out[2];
'''),('''	shell_args[2] = cmd;
	rec->pid = fork();
''','''	rec->pid = fork_call(process_exec_child, &(EXEC_REC){ rec, cmd, in[0], out[1] });
'''),]:
    assert s.count(x)==1,x; s=s.replace(x,y)
open(p,'w').write(s)
