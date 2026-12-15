#define _GNU_SOURCE

#include "test.h"

#include <pthread.h>
#include <spawn.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <unistd.h>

enum {
	iterations = 256,
	growth_bytes = 16 * 1024 * 1024,
	environment_count = 32,
	environment_value_bytes = 2048,
};

struct spawn_strings {
	char path[sizeof("/init")];
	char echo[sizeof("/init")];
	char cwd[sizeof("/")];
	char environment[environment_count][environment_value_bytes];
	unsigned char sentinel;
};

struct spawn_context {
	char *environment[environment_count + 1];
	struct spawn_strings *strings;
	pthread_barrier_t handoff;
};

static void handoff(struct spawn_context *context)
{
	int error = pthread_barrier_wait(&context->handoff);

	if (error && error != PTHREAD_BARRIER_SERIAL_THREAD)
		test_fail("wait for spawn handoff");
}

static void *spawn_stress(void *argument)
{
	struct spawn_context *context = argument;
	size_t old_end = __builtin_wasm_memory_size(0) * 65536;
	int fds[2];

	/* Touch the kernel from this worker before the other worker grows memory.
	 * The subsequent syscalls must copy in both directions above our old end. */
	if (pipe(fds))
		test_perror("create handoff pipe");
	handoff(context);
	handoff(context);
	struct spawn_strings *strings = context->strings;
	if ((uintptr_t)strings < old_end)
		test_fail("spawn arguments fit in the original memory");
	if (write(fds[1], strings->path, sizeof("/init")) != sizeof("/init") ||
	    read(fds[0], strings->echo, sizeof("/init")) != sizeof("/init"))
		test_perror("copy through grown user memory");
	if (memcmp(strings->echo, "/init", sizeof("/init")))
		test_fail("handoff pipe changed spawn path");
	close(fds[0]);
	close(fds[1]);

	for (int i = 0; i < iterations; i++) {
		char *argv[] = { strings->path, "--child", NULL };
		posix_spawn_file_actions_t actions;
		pid_t pid;
		int error;
		int actions_initialized;
		int status;

		error = posix_spawn_file_actions_init(&actions);
		actions_initialized = !error;
		if (!error)
			error = posix_spawn_file_actions_addchdir_np(&actions,
							       strings->cwd);
		if (!error)
			error = posix_spawn(&pid, strings->path, &actions, NULL,
					    argv, context->environment);
		if (actions_initialized)
			posix_spawn_file_actions_destroy(&actions);
		if (error) {
			errno = error;
			printf("posix-spawn-stress iteration=%d pages=%zu path=%p cwd=%p argv=%p envp=%p\n",
			       i, (size_t)__builtin_wasm_memory_size(0),
			       strings->path, strings->cwd, argv,
			       context->environment);
			test_perror("posix_spawn high-memory child");
		}
		if (waitpid(pid, &status, 0) == -1)
			test_perror("waitpid spawn child");
		if (!WIFEXITED(status) || WEXITSTATUS(status) != 0)
			test_fail("spawn child did not exit successfully");
	}

	/* Keep the forced growth observable to the optimizer through the soak. */
	if (strings->sentinel != 0x5a)
		test_fail("growth buffer changed");
	return NULL;
}

int main(int argc, char **argv)
{
	pthread_t thread;
	struct spawn_context context = { 0 };
	void *result;

	if (argc == 2 && !strcmp(argv[1], "--child"))
		return 0;
	if (pthread_barrier_init(&context.handoff, NULL, 2))
		test_fail("initialize spawn handoff");
	if (pthread_create(&thread, NULL, spawn_stress, &context) != 0)
		test_fail("create spawn stress thread");

	/* Wait for the worker to start. Put the strings at the end of a single
	 * large allocation so the allocator cannot reuse low addresses for them. */
	handoff(&context);
	char *growth = malloc(growth_bytes);
	if (!growth)
		test_perror("allocate growth buffer");
	memset(growth, 0x5a, growth_bytes);
	struct spawn_strings *strings = (void *)(growth + growth_bytes - sizeof(*strings));
	context.strings = strings;
	strcpy(strings->cwd, "/");
	strcpy(strings->path, "/init");
	for (int i = 0; i < environment_count; i++) {
		context.environment[i] = strings->environment[i];
		int prefix = snprintf(context.environment[i], environment_value_bytes,
				      "STRESS_%d=", i);
		memset(context.environment[i] + prefix, 'a' + i % 26,
		       environment_value_bytes - prefix - 1);
		context.environment[i][environment_value_bytes - 1] = 0;
	}
	handoff(&context);
	if (pthread_join(thread, &result) != 0 || result)
		test_fail("join spawn stress thread");
	if (pthread_barrier_destroy(&context.handoff))
		test_fail("destroy spawn handoff");
	free(growth);
	test_pass();
}
