// SPDX-License-Identifier: GPL-3.0-or-later
// Changes to ccache 3.7.12, copyright (C) 2002 Andrew Tridgell and (C) 2009-2020 Joel Rosdahl.

// The platform has no fork(): start the compiler with posix_spawn(). Count
// sizes in bytes, not disk blocks: a host file system can report no blocks for
// a new file, and the size limit would never apply.
export default String.raw`--- a/src/execute.c
+++ b/src/execute.c
@@ -18,4 +18,6 @@
 #include "ccache.h"
 
+#include <spawn.h>
+
 extern struct conf *conf;
 
@@ -244,19 +246,28 @@
 	cc_log_argv("Executing ", argv);
 
-	block_signals();
-	*pid = fork();
-	unblock_signals();
+	posix_spawn_file_actions_t actions;
+	posix_spawn_file_actions_init(&actions);
+	posix_spawn_file_actions_adddup2(&actions, fd_out, 1);
+	posix_spawn_file_actions_addclose(&actions, fd_out);
+	posix_spawn_file_actions_adddup2(&actions, fd_err, 2);
+	posix_spawn_file_actions_addclose(&actions, fd_err);
+	// The compiler must not inherit the signals blocked while *pid is set.
+	sigset_t mask;
+	sigemptyset(&mask);
+	posix_spawnattr_t attr;
+	posix_spawnattr_init(&attr);
+	posix_spawnattr_setsigmask(&attr, &mask);
+	posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETSIGMASK);
 
-	if (*pid == -1) {
-		fatal("Failed to fork: %s", strerror(errno));
+	block_signals();
+	int err = posix_spawn(pid, argv[0], &actions, &attr, argv, environ);
+	if (err != 0) {
+		*pid = 0;
 	}
-
-	if (*pid == 0) {
-		// Child.
-		dup2(fd_out, 1);
-		close(fd_out);
-		dup2(fd_err, 2);
-		close(fd_err);
-		x_exit(execv(argv[0], argv));
+	unblock_signals();
+	posix_spawnattr_destroy(&attr);
+	posix_spawn_file_actions_destroy(&actions);
+	if (err != 0) {
+		fatal("Failed to spawn %s: %s", argv[0], strerror(err));
 	}
 
--- a/src/hashutil.c
+++ b/src/hashutil.c
@@ -20,4 +20,6 @@
 #include "murmurhashneutral2.h"
 
+#include <spawn.h>
+
 unsigned
 hash_from_string(void *str)
@@ -257,17 +259,16 @@
 	}
 
-	pid_t pid = fork();
-	if (pid == -1) {
-		fatal("fork failed");
-	}
-
-	if (pid == 0) {
-		// Child.
-		close(pipefd[0]);
-		close(0);
-		dup2(pipefd[1], 1);
-		dup2(pipefd[1], 2);
-		_exit(execvp(args->argv[0], args->argv));
-		return false; // Never reached.
+	posix_spawn_file_actions_t actions;
+	posix_spawn_file_actions_init(&actions);
+	posix_spawn_file_actions_addclose(&actions, pipefd[0]);
+	posix_spawn_file_actions_addclose(&actions, 0);
+	posix_spawn_file_actions_adddup2(&actions, pipefd[1], 1);
+	posix_spawn_file_actions_adddup2(&actions, pipefd[1], 2);
+	posix_spawn_file_actions_addclose(&actions, pipefd[1]);
+	pid_t pid;
+	int err = posix_spawnp(&pid, args->argv[0], &actions, NULL, args->argv, environ);
+	posix_spawn_file_actions_destroy(&actions);
+	if (err != 0) {
+		fatal("Failed to spawn %s: %s", args->argv[0], strerror(err));
 	} else {
 		// Parent.
--- a/src/util.c
+++ b/src/util.c
@@ -1000,9 +1000,5 @@
 file_size(struct stat *st)
 {
-#ifdef _WIN32
 	return (st->st_size + 1023) & ~1023;
-#else
-	return st->st_blocks * 512;
-#endif
 }
 
`;
