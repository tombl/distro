# Adds the clone() child to a clean glib/gspawn-posix.c, after callsites.py.
p='glib/gspawn-posix.c'
s=open(p).read()
i=s.index('static gboolean\nfork_exec (')
new='''#ifdef __wasm__
/* A program can't fork() here, because it can't copy its call stack. Instead the
 * child calls a function on a stack of its own, in its parent's memory, and the
 * parent waits until it runs a program or exits, as with vfork(). So the child
 * must leave the parent's variables alone, and what child_setup changes in
 * memory stays changed. */
#define CHILD_STACK_SIZE (256 * 1024)

typedef struct
{
  sigset_t signals;
  char *stack;
  const gint *close_fds;
  gint pid_report_fd;  /* -1 without an intermediate child */
  gint err_report_fd, stdin_fd, stdout_fd, stderr_fd;
  gint *source_fds;
  const gint *target_fds;
  gsize n_fds;
  const gchar *working_directory;
  const gchar * const *argv;
  gchar **argv_buffer;
  gsize argv_buffer_len;
  const gchar * const *envp;
  gboolean close_descriptors;
  const gchar *search_path;
  gchar *search_path_buffer;
  gsize search_path_buffer_len;
  gboolean stdout_to_null, stderr_to_null, child_inherits_stdin, file_and_argv_zero;
  GSpawnChildSetupFunc child_setup;
  gpointer user_data;
} Child;

static int
child_exec (void *data)
{
  const Child *c = data;

  if (c->pid_report_fd >= 0)
    close (c->pid_report_fd);
  do_exec (c->err_report_fd, c->stdin_fd, c->stdout_fd, c->stderr_fd,
           c->source_fds, c->target_fds, c->n_fds, c->working_directory,
           c->argv, c->argv_buffer, c->argv_buffer_len, c->envp,
           c->close_descriptors, c->search_path, c->search_path_buffer,
           c->search_path_buffer_len, c->stdout_to_null, c->stderr_to_null,
           c->child_inherits_stdin, c->file_and_argv_zero, c->child_setup,
           c->user_data);
  return 1;
}

static int
child_main (void *data)
{
  Child *c = data;
  GPid pid;

  /* The parent blocked all signals, whose handlers must not run here. */
  for (int i = 1; i < NSIG; i++)
    {
      struct sigaction action;

      if (sigaction (i, NULL, &action) == 0 && action.sa_handler != SIG_IGN)
        signal (i, SIG_DFL);
    }
  signal (SIGCHLD, SIG_DFL);
  signal (SIGINT, SIG_DFL);
  signal (SIGTERM, SIG_DFL);
  signal (SIGHUP, SIG_DFL);
  signal (SIGPIPE, SIG_DFL);
  pthread_sigmask (SIG_SETMASK, &c->signals, NULL);

  for (int i = 0; c->close_fds[i] != -1; i++)
    close (c->close_fds[i]);

  if (c->pid_report_fd < 0)
    return child_exec (c);

  pid = clone (child_exec, c->stack + CHILD_STACK_SIZE, CLONE_VM | CLONE_VFORK | SIGCHLD, c);
  write_all (c->pid_report_fd, &pid, sizeof (pid));
  if (pid < 0)
    write_err_and_exit (c->err_report_fd, CHILD_FORK_FAILED);
  _exit (0);
}

static GPid
clone_child (Child *c)
{
  sigset_t all;
  GPid pid;
  int errsv;

  /* The second half is for the intermediate child. */
  c->stack = g_malloc (2 * CHILD_STACK_SIZE);
  sigfillset (&all);
  pthread_sigmask (SIG_BLOCK, &all, &c->signals);
  pid = clone (child_main, c->stack + 2 * CHILD_STACK_SIZE, CLONE_VM | CLONE_VFORK | SIGCHLD, c);
  errsv = errno;
  pthread_sigmask (SIG_SETMASK, &c->signals, NULL);
  g_free (c->stack);
  errno = errsv;
  return pid;
}
#endif

'''
s=s[:i]+new+s[i:]
a='''  pid = fork ();

  if (pid < 0)
'''
assert s.count(a)==1
fields='''close_fds = child_close_fds
pid_report_fd = g_unix_pipe_get (&child_pid_report_pipe, G_UNIX_PIPE_END_WRITE)
err_report_fd = g_unix_pipe_get (&child_err_report_pipe, G_UNIX_PIPE_END_WRITE)
stdin_fd = stdin_fd
stdout_fd = stdout_fd
stderr_fd = stderr_fd
source_fds = source_fds_copy
target_fds = target_fds
n_fds = n_fds
working_directory = working_directory
argv = argv
argv_buffer = argv_buffer
argv_buffer_len = argv_buffer_len
envp = envp
close_descriptors = close_descriptors
search_path = chosen_search_path
search_path_buffer = search_path_buffer
search_path_buffer_len = search_path_buffer_len
stdout_to_null = stdout_to_null
stderr_to_null = stderr_to_null
child_inherits_stdin = child_inherits_stdin
file_and_argv_zero = file_and_argv_zero
child_setup = child_setup
user_data = user_data'''.split('\n')
s=s.replace(a,'#ifdef __wasm__\n  pid = clone_child (&(Child) {\n'+''.join(f'    .{f},\n' for f in fields)+'  });\n#else\n  pid = fork ();\n#endif\n\n  if (pid < 0)\n')
a='#include <signal.h>\n'
assert s.count(a)==1
s=s.replace(a,'#include <sched.h>\n'+a)
open(p,'w').write(s)
