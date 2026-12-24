/* Guest agent: a dumb syscall executor, and PID 1.
 *
 * The kernel runs the agent as /init from its initramfs. The host opens one
 * connection to the session port plus any number of lanes on the lane port.
 * A lane carries strictly serial request/reply exchanges served by a
 * dedicated thread created when the lane connects, so there is no request
 * queue, no reply multiplexing, and no shared write path: message sizes are
 * fully determined by the request, and the kernel does all the scheduling.
 *
 * The session connection carries readiness events to the host. Its closure
 * cannot be stuck behind a blocked syscall. Each session runs in
 * its own process, so EOF tears down its threads and descriptors atomically;
 * that process's parent, a per-session keeper, then kills and reaps the
 * remaining descendants before PID 1 accepts the next session.
 *
 * The agent knows no filesystems and tracks no processes. The host mounts
 * everything and waits for its children with ordinary syscalls (signalfd,
 * waitid, pidfd_open); the agent only spawns them.
 *
 * See packages/lowland/agent/protocol.md for the private wire format.
 */

#define _GNU_SOURCE

#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <mntent.h>
#include <net/if.h>
#include <poll.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <spawn.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/ioctl.h>
#include <sys/mount.h>
#include <sys/prctl.h>
#include <sys/reboot.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <linux/vm_sockets.h>
#include <unistd.h>

enum {
	session_port = 1024,
	lane_port = 1025,
	event_batch = 64,
	event_size = 12,
	lane_backlog = 64,
	max_blob = 128 * 1024,
	max_spawn_payload = 4 * 1024 * 1024,
	max_file_actions = 64,
	max_string = 4096,
	max_arguments = 256,
	max_environment = 256,
	shutdown_grace_ms = 3000,
};

enum request_kind {
	req_syscall = 1,
	req_spawn = 2,
};

/* A spawn's flags: POSIX_SPAWN_SETSID, and POSIX_SPAWN_SETSIGDEF for every
 * signal. */
enum spawn_flag {
	spawn_setsid = 1,
	spawn_default_signals = 2,
};

enum file_action {
	action_dup2 = 1,
	action_open = 2,
	action_close = 3,
};

enum arg_kind {
	arg_scalar = 0,
	arg_in_blob = 1,
	arg_out_full = 2,
	arg_out_ret = 3,
};

/* PID 1's signal mask from before it blocked the signals it handles. */
static sigset_t original_mask;

static uint32_t load_u32(const uint8_t *p)
{
	return (uint32_t)p[0] | (uint32_t)p[1] << 8 |
	       (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

static uint64_t load_u64(const uint8_t *p)
{
	return (uint64_t)load_u32(p) | (uint64_t)load_u32(p + 4) << 32;
}

static void store_u32(uint8_t *p, uint32_t value)
{
	p[0] = value;
	p[1] = value >> 8;
	p[2] = value >> 16;
	p[3] = value >> 24;
}

static void store_u64(uint8_t *p, uint64_t value)
{
	store_u32(p, value);
	store_u32(p + 4, value >> 32);
}

static int read_all(int fd, void *buffer, size_t length)
{
	uint8_t *p = buffer;

	while (length) {
		ssize_t n = read(fd, p, length);
		if (n == 0) {
			errno = ECONNRESET;
			return -1;
		}
		if (n < 0) {
			if (errno == EINTR)
				continue;
			return -1;
		}
		p += n;
		length -= n;
	}
	return 0;
}

static int write_all(int fd, const void *buffer, size_t length)
{
	const uint8_t *p = buffer;

	while (length) {
		ssize_t n = write(fd, p, length);
		if (n < 0) {
			if (errno == EINTR)
				continue;
			return -1;
		}
		p += n;
		length -= n;
	}
	return 0;
}

/* { ret i64, errno u32 }: the uniform reply head for every request. */
static int write_reply(int fd, int64_t ret, uint32_t err)
{
	uint8_t head[12];

	store_u64(head, (uint64_t)ret);
	store_u32(head + 8, err);
	return write_all(fd, head, sizeof(head));
}

/* Reads a { len u32 } prefixed payload of at most `max` bytes. Returns NULL
 * when the lane can no longer be trusted. */
static uint8_t *read_payload(int fd, uint32_t max, uint32_t *length)
{
	uint8_t len_bytes[4];
	uint8_t *payload;

	if (read_all(fd, len_bytes, sizeof(len_bytes)))
		return NULL;
	*length = load_u32(len_bytes);
	if (*length > max)
		return NULL;
	payload = malloc(*length ? *length : 1);
	if (payload && read_all(fd, payload, *length)) {
		free(payload);
		return NULL;
	}
	return payload;
}

struct cursor {
	const uint8_t *data;
	size_t length;
	size_t offset;
};

static bool cursor_u32(struct cursor *cursor, uint32_t *out)
{
	if (cursor->length - cursor->offset < 4)
		return false;
	*out = load_u32(cursor->data + cursor->offset);
	cursor->offset += 4;
	return true;
}

static char *cursor_string(struct cursor *cursor)
{
	uint32_t length;
	char *string;

	if (!cursor_u32(cursor, &length) || length > max_string ||
	    length > cursor->length - cursor->offset)
		return NULL;
	if (memchr(cursor->data + cursor->offset, 0, length))
		return NULL;
	string = malloc((size_t)length + 1);
	if (!string)
		return NULL;
	memcpy(string, cursor->data + cursor->offset, length);
	string[length] = 0;
	cursor->offset += length;
	return string;
}

/* A command to start: the head of a spawn payload. */
struct command {
	uint32_t argc, envc;
	char **argv;
	char *cwd;
	char **envp;
};

static void free_command(struct command *command)
{
	uint32_t i;

	if (command->argv)
		for (i = 0; i < command->argc; i++)
			free(command->argv[i]);
	if (command->envp)
		for (i = 0; i < command->envc; i++)
			free(command->envp[i]);
	free(command->argv);
	free(command->envp);
	free(command->cwd);
	*command = (struct command){ 0 };
}

/* Parses { argc u32 } argc x string, string cwd, { envc u32 } envc x string.
 * False means the payload is invalid; free the command either way. */
static bool parse_command(struct cursor *cur, struct command *command)
{
	uint32_t i;

	*command = (struct command){ 0 };
	if (!cursor_u32(cur, &command->argc) || command->argc < 1 ||
	    command->argc > max_arguments)
		return false;
	command->argv = calloc((size_t)command->argc + 1, sizeof(char *));
	if (!command->argv)
		return false;
	for (i = 0; i < command->argc; i++) {
		command->argv[i] = cursor_string(cur);
		if (!command->argv[i])
			return false;
	}
	command->cwd = cursor_string(cur);
	if (!command->cwd || !cursor_u32(cur, &command->envc) ||
	    command->envc > max_environment)
		return false;
	command->envp = calloc((size_t)command->envc + 1, sizeof(char *));
	if (!command->envp)
		return false;
	for (i = 0; i < command->envc; i++) {
		command->envp[i] = cursor_string(cur);
		if (!command->envp[i] || !strchr(command->envp[i], '='))
			return false;
	}
	return true;
}

/* Syscall request body: { nr u32, arg_kinds u8[6], arg_values u64[6] } then
 * in-blob bytes in argument order. Returns -1 to end the lane: an in-blob
 * length beyond the cap means the stream itself cannot be trusted (semantic
 * problems get errno replies; the host validates nothing). */
static int serve_syscall(int fd)
{
	uint8_t hdr[58];
	unsigned long args[6] = { 0 };
	uint8_t *blobs[6] = { 0 };
	uint8_t *outs[6] = { 0 };
	uint32_t out_cap[6] = { 0 };
	uint8_t kinds[6];
	long nr, ret;
	uint32_t err;
	int i, rc = -1;

	if (read_all(fd, hdr, sizeof(hdr)))
		return -1;
	nr = (long)load_u32(hdr);
	for (i = 0; i < 6; i++) {
		uint64_t value = load_u64(hdr + 10 + 8 * i);

		kinds[i] = hdr[4 + i];
		switch (kinds[i]) {
		case arg_scalar:
			args[i] = (unsigned long)value;
			break;
		case arg_in_blob:
			if (value > max_blob)
				goto out;
			blobs[i] = malloc(value ? value : 1);
			if (!blobs[i])
				goto out;
			if (read_all(fd, blobs[i], value))
				goto out;
			args[i] = (unsigned long)(uintptr_t)blobs[i];
			break;
		case arg_out_full:
		case arg_out_ret:
			if (value > max_blob)
				goto out;
			outs[i] = calloc(value ? value : 1, 1);
			if (!outs[i])
				goto out;
			out_cap[i] = (uint32_t)value;
			args[i] = (unsigned long)(uintptr_t)outs[i];
			break;
		default:
			goto out;
		}
	}

	ret = (long)syscall(nr, args[0], args[1], args[2], args[3], args[4],
			    args[5]);
	err = ret == -1 ? (uint32_t)errno : 0;

	if (write_reply(fd, ret, err))
		goto out;
	if (ret != -1) {
		for (i = 0; i < 6; i++) {
			uint32_t take = 0;

			if (kinds[i] == arg_out_full)
				take = out_cap[i];
			else if (kinds[i] == arg_out_ret && ret >= 0)
				take = (uint64_t)ret < out_cap[i] ?
					       (uint32_t)ret : out_cap[i];
			if (take && write_all(fd, outs[i], take))
				goto out;
		}
	}
	rc = 0;
out:
	for (i = 0; i < 6; i++) {
		free(blobs[i]);
		free(outs[i]);
	}
	return rc;
}

static const char *environment_path(char *const envp[])
{
	uint32_t i;

	for (i = 0; envp[i]; i++)
		if (!strncmp(envp[i], "PATH=", 5))
			return envp[i] + 5;
	return "/usr/local/bin:/bin:/usr/bin";
}

/* execvpe(3), searching the PATH in envp where musl's reads the agent's own
 * environment. It runs in posix_spawn's child once the file actions have,
 * on the small stack musl gives that child, so it is musl's __execvpe but
 * for the PATH it reads. ENOENT and ENOTDIR move on to the next entry and
 * EACCES is remembered, so a script whose interpreter is missing does not
 * end the search; finding nothing is EACCES if any entry was, else ENOENT.
 * Returns only on failure, with errno set. */
static int exec_with_path(const char *file, char *const argv[],
			  char *const envp[])
{
	const char *path = environment_path(envp);
	const char *entry, *end;
	size_t file_length, path_length;
	bool seen_eacces = false;

	errno = ENOENT;
	if (!*file)
		return -1;
	if (strchr(file, '/'))
		return execve(file, argv, envp);
	file_length = strnlen(file, NAME_MAX + 1);
	if (file_length > NAME_MAX) {
		errno = ENAMETOOLONG;
		return -1;
	}
	path_length = strnlen(path, PATH_MAX - 1) + 1;
	for (entry = path;; entry = end + 1) {
		char candidate[path_length + file_length + 1];
		size_t length;

		end = strchrnul(entry, ':');
		length = (size_t)(end - entry);
		if (length < path_length) {
			memcpy(candidate, entry, length);
			candidate[length] = '/';
			memcpy(candidate + length + (length != 0), file,
			       file_length + 1);
			execve(candidate, argv, envp);
			if (errno == EACCES)
				seen_eacces = true;
			else if (errno != ENOENT && errno != ENOTDIR)
				return -1;
		}
		if (!*end)
			break;
	}
	errno = seen_eacces ? EACCES : ENOENT;
	return -1;
}

/* posix_spawnp with exec_with_path's search. musl's posix_spawn calls
 * attr->__fn in place of execve once the child has run the file actions,
 * which is how its own posix_spawnp passes __execvpe, so the actions run
 * once whichever PATH entry the program is found in. __fn is internal to
 * the pinned musl (tombl/musl 38da5853f, src/process/posix_spawn.c): a musl
 * without it fails the assertion, and one that stops calling it fails the
 * guest package's PATH tests. */
_Static_assert(sizeof(((posix_spawnattr_t *)0)->__fn) == sizeof(void *),
	       "posix_spawnattr_t has musl's exec hook, __fn");

static int spawn_command(pid_t *pid, const posix_spawn_file_actions_t *actions,
			 posix_spawnattr_t *attributes,
			 const struct command *command)
{
	attributes->__fn = (void *)exec_with_path;
	return posix_spawn(pid, command->argv[0], actions, attributes,
			   command->argv, command->envp);
}

/* Adds a spawn's file actions: { count u32 } then, per action, { op u32 }
 * and its operands. Returns -1 when the list is malformed anywhere, else the
 * first errno an action could not be added with (EBADF for a negative
 * descriptor), else 0. */
static int add_file_actions(struct cursor *cur,
			    posix_spawn_file_actions_t *actions)
{
	uint32_t count, i;
	int error = 0;

	if (!cursor_u32(cur, &count) || count > max_file_actions)
		return -1;
	for (i = 0; i < count; i++) {
		uint32_t op, fd, newfd, oflag, mode;
		char *path;
		int added;

		if (!cursor_u32(cur, &op))
			return -1;
		switch (op) {
		case action_dup2:
			if (!cursor_u32(cur, &fd) || !cursor_u32(cur, &newfd))
				return -1;
			added = posix_spawn_file_actions_adddup2(actions, (int)fd,
								 (int)newfd);
			break;
		case action_open:
			if (!cursor_u32(cur, &newfd) || !cursor_u32(cur, &oflag) ||
			    !cursor_u32(cur, &mode) || !(path = cursor_string(cur)))
				return -1;
			added = posix_spawn_file_actions_addopen(
				actions, (int)newfd, path, (int)oflag, (mode_t)mode);
			free(path);
			break;
		case action_close:
			if (!cursor_u32(cur, &fd))
				return -1;
			added = posix_spawn_file_actions_addclose(actions, (int)fd);
			break;
		default:
			return -1;
		}
		if (!error)
			error = added;
	}
	return error;
}

/* Spawn request body: { len u32 } then the command, { flags u32 }, and the
 * file actions. The child changes to cwd, then runs the file actions in order
 * on descriptors the host made. The length prefix exists so a payload that
 * fails to parse is already consumed and can get an EINVAL reply without
 * desyncing the lane. */
static int serve_spawn(int fd)
{
	uint8_t *payload;
	struct cursor cur;
	uint32_t len, flags;
	struct command command = { 0 };
	posix_spawn_file_actions_t actions;
	posix_spawnattr_t attributes;
	sigset_t all, none;
	bool have_actions = false, have_attributes = false;
	int spawn_errno, error;
	pid_t pid;
	uint8_t body[4];
	int rc = -1;

	payload = read_payload(fd, max_spawn_payload, &len);
	if (!payload)
		return -1;
	cur = (struct cursor){ payload, len, 0 };

	if (!parse_command(&cur, &command) || !cursor_u32(&cur, &flags) ||
	    flags & ~(spawn_setsid | spawn_default_signals))
		goto invalid;
	spawn_errno = posix_spawn_file_actions_init(&actions);
	if (spawn_errno)
		goto spawn_failed;
	have_actions = true;
	/* chdir first, so relative paths in the file actions name the files a
	 * shell's redirections would. A malformed list is EINVAL wherever it
	 * goes wrong; an action that cannot be added fails the spawn with its
	 * errno, which wins over trailing bytes, because the length prefix has
	 * consumed the whole payload either way. */
	spawn_errno = posix_spawn_file_actions_addchdir_np(&actions, command.cwd);
	error = add_file_actions(&cur, &actions);
	if (error == -1 || (!error && cur.offset != cur.length))
		goto invalid;
	if (spawn_errno || (spawn_errno = error))
		goto spawn_failed;
	spawn_errno = posix_spawnattr_init(&attributes);
	if (spawn_errno)
		goto spawn_failed;
	have_attributes = true;
	/* The agent ignores SIGPIPE so a vanished host cannot kill it; with
	 * default signals a command does not inherit that, or every pipeline in
	 * a shell would report EPIPE. The session blocks SIGCHLD so the host can
	 * read it from a signalfd; a command starts with nothing blocked. */
	sigfillset(&all);
	sigemptyset(&none);
	if ((spawn_errno = posix_spawnattr_setsigdefault(&attributes, &all)) ||
	    (spawn_errno = posix_spawnattr_setsigmask(&attributes, &none)) ||
	    (spawn_errno = posix_spawnattr_setflags(
		     &attributes,
		     POSIX_SPAWN_SETSIGMASK |
			     (flags & spawn_setsid ? POSIX_SPAWN_SETSID : 0) |
			     (flags & spawn_default_signals ? POSIX_SPAWN_SETSIGDEF :
							      0))) ||
	    (spawn_errno = spawn_command(&pid, &actions, &attributes, &command)))
		goto spawn_failed;
	store_u32(body, (uint32_t)pid);
	rc = write_reply(fd, 0, 0) || write_all(fd, body, sizeof(body)) ? -1 : 0;
	goto out;

spawn_failed:
	/* A spawn errno alone does not identify whether the executable or working
	 * directory is incompatible with the mounted system root. Keep this narrow
	 * diagnostic on the guest console so an embedder can repair its image. */
	fprintf(stderr, "linux-guest-agent: spawning %s in %s: %s\n",
		command.argv[0], command.cwd, strerror(spawn_errno));
	rc = write_reply(fd, -1, spawn_errno > 0 ? (uint32_t)spawn_errno : EIO);
	goto out;

invalid:
	rc = write_reply(fd, -1, EINVAL);
out:
	if (have_actions)
		posix_spawn_file_actions_destroy(&actions);
	if (have_attributes)
		posix_spawnattr_destroy(&attributes);
	free_command(&command);
	free(payload);
	return rc;
}

/* Identify the peer and acknowledge that the worker is ready. */
static int handshake(int fd)
{
	static const char hello[] = "lowland\n";
	char buf[sizeof(hello) - 1];

	if (read_all(fd, buf, sizeof(buf)) || memcmp(buf, hello, sizeof(buf)))
		return -1;
	return write_all(fd, buf, sizeof(buf));
}

static void serve_lane(int fd)
{
	if (handshake(fd))
		return;
	for (;;) {
		uint8_t kind;

		if (read_all(fd, &kind, 1))
			return;
		switch (kind) {
		case req_syscall:
			if (serve_syscall(fd))
				return;
			break;
		case req_spawn:
			if (serve_spawn(fd))
				return;
			break;
		default:
			return;
		}
	}
}

static void *worker(void *fd_arg)
{
	int fd = (int)(intptr_t)fd_arg;

	serve_lane(fd);
	close(fd);
	return NULL;
}

/* Held open so that a lane can be accepted, and so refused, when the host has
 * opened as many descriptors as one process may have. */
static int spare_fd = -1;

/* A lane without a descriptor or a thread is closed before its handshake, and
 * the host may retry it later: running out is not the session's end. */
static int accept_lane(int listener, const pthread_attr_t *worker_attr)
{
	pthread_t thread;
	int fd, rc;

	fd = accept4(listener, NULL, NULL, SOCK_CLOEXEC);
	if (fd == -1 && (errno == EMFILE || errno == ENFILE)) {
		/* The lane stays queued until it is accepted. */
		close(spare_fd);
		close(accept4(listener, NULL, NULL, SOCK_CLOEXEC));
		spare_fd = fcntl(listener, F_DUPFD_CLOEXEC, 0);
		return 0;
	}
	if (fd == -1)
		return errno == EINTR || errno == ECONNABORTED ? 0 : -1;
	rc = pthread_create(&thread, worker_attr, worker, (void *)(intptr_t)fd);
	if (rc) {
		fprintf(stderr, "linux-guest-agent: lane thread: %s\n",
			strerror(rc));
		close(fd);
	}
	return 0;
}

/* One thread waits for the host to disconnect, lanes to arrive and guest
 * fds to become ready. Keep at most one batch pending. Even a host that
 * stops reading events must be able to open lanes or tear down the session. */
static int serve_session(int fd, int lane_listener, int epoll,
			 const pthread_attr_t *worker_attr)
{
	struct epoll_event events[event_batch];
	uint8_t batch[event_batch * event_size];
	size_t sent = 0, length = 0;
	struct pollfd fds[] = {
		{ .fd = fd },
		{ .fd = lane_listener, .events = POLLIN },
		{ .events = POLLIN },
	};

	for (;;) {
		fds[0].events = POLLIN | (length ? POLLOUT : 0);
		fds[2].fd = length ? -1 : epoll;
		if (poll(fds, 3, -1) == -1) {
			if (errno == EINTR)
				continue;
			return -1;
		}
		if (fds[0].revents & (POLLIN | POLLHUP | POLLERR | POLLNVAL))
			return 0;
		if (fds[1].revents & POLLIN) {
			if (accept_lane(lane_listener, worker_attr))
				return -1;
		} else if (fds[1].revents) {
			return -1;
		}
		if (fds[2].revents) {
			int n = epoll_wait(epoll, events, event_batch, 0);

			if (n == -1) {
				if (errno == EINTR)
					continue;
				return -1;
			}
			for (int i = 0; i < n; i++) {
				uint8_t *record = batch + i * event_size;

				store_u32(record, events[i].events);
				store_u64(record + 4, events[i].data.u64);
			}
			sent = 0;
			length = n * event_size;
		}
		if (length && (!sent || (fds[0].revents & POLLOUT))) {
			ssize_t n = send(fd, batch + sent, length - sent, MSG_DONTWAIT);

			if (n < 0 && (errno == EINTR || errno == EAGAIN))
				continue;
			if (n <= 0)
				return 0;
			sent += n;
			if (sent == length)
				length = 0;
		}
	}
}

static int listener(unsigned port, int backlog)
{
	struct sockaddr_vm address = {
		.svm_family = AF_VSOCK,
		.svm_cid = VMADDR_CID_ANY,
		.svm_port = port,
	};
	int fd = socket(AF_VSOCK, SOCK_STREAM | SOCK_CLOEXEC, 0);

	if (fd == -1 ||
	    bind(fd, (struct sockaddr *)&address, sizeof(address)) == -1 ||
	    listen(fd, backlog) == -1)
		return -1;
	return fd;
}

enum { session_stack_size = 64 * 1024 };
static _Alignas(16) char keeper_stack[session_stack_size];
static _Alignas(16) char session_stack[session_stack_size];

struct session_worker_args {
	int fd;
	int session_listener;
};

static int session_worker(void *opaque)
{
	struct session_worker_args *args = opaque;
	pthread_attr_t worker_attr;
	sigset_t child;
	int lane_listener, epoll;
	uint8_t descriptor[4];

	/* Every thread inherits this mask, so SIGCHLD stays pending for the
	 * host's signalfd rather than being discarded by its default action. */
	sigemptyset(&child);
	sigaddset(&child, SIGCHLD);
	if (sigprocmask(SIG_BLOCK, &child, NULL) == -1)
		_exit(1);
	/* Adopt descendants orphaned by commands so the host can wait for them
	 * while the session is still alive. */
	if (prctl(PR_SET_CHILD_SUBREAPER, 1) == -1)
		_exit(1);
	lane_listener = listener(lane_port, lane_backlog);
	if (lane_listener == -1 || pthread_attr_init(&worker_attr) ||
	    pthread_attr_setdetachstate(&worker_attr, PTHREAD_CREATE_DETACHED))
		_exit(1);
	epoll = epoll_create1(EPOLL_CLOEXEC);
	if (epoll == -1)
		_exit(1);
	spare_fd = fcntl(lane_listener, F_DUPFD_CLOEXEC, 0);
	store_u32(descriptor, epoll);
	if (handshake(args->fd) || write_all(args->fd, descriptor, sizeof(descriptor)))
		_exit(0);
	_exit(serve_session(args->fd, lane_listener, epoll, &worker_attr) ? 1 : 0);
}

/* SIGKILLs every process until this subreaper has no children left. Only one
 * session runs at a time, so every process but PID 1 and this keeper
 * descends from it, whatever sessions and process groups commands created;
 * a killed process's own children are adopted here in turn. */
static int kill_descendants(void)
{
	for (;;) {
		pid_t waited;

		kill(-1, SIGKILL);
		do
			waited = waitpid(-1, NULL, 0);
		while (waited == -1 && errno == EINTR);
		if (waited == -1)
			return errno == ECHILD ? 0 : -1;
		while (waitpid(-1, NULL, WNOHANG) > 0)
			;
	}
}

/* Each session runs under a keeper: a subreaper parent that outlives the
 * session worker. Commands may leave the session's process group, and a
 * terminal command leads its own session, so neither can identify them once
 * the worker is gone; instead its exit hands every surviving descendant to
 * the keeper, which kills them before PID 1 accepts another session. */
static int session_keeper(void *opaque)
{
	struct session_worker_args *args = opaque;
	pid_t worker, waited;
	int status;

	/* PID 1's signal handling is its own: a session dies of SIGTERM like
	 * any other process. */
	signal(SIGCHLD, SIG_DFL);
	signal(SIGTERM, SIG_DFL);
	signal(SIGUSR1, SIG_DFL);
	signal(SIGUSR2, SIG_DFL);
	sigprocmask(SIG_SETMASK, &original_mask, NULL);
	/* Keep the session out of PID 1's process group, so no signal aimed at
	 * /init's group reaches it. */
	if (setpgid(0, 0) == -1 || prctl(PR_SET_CHILD_SUBREAPER, 1) == -1)
		_exit(1);
	close(args->session_listener);
	worker = clone(session_worker, session_stack + session_stack_size,
		       SIGCHLD, args);
	if (worker == -1)
		_exit(1);
	close(args->fd);
	do
		waited = waitpid(worker, &status, 0);
	while (waited == -1 && errno == EINTR);
	if (waited == -1 || kill_descendants())
		_exit(1);
	_exit(WIFEXITED(status) ? WEXITSTATUS(status) : 1);
}

/* Without a console the kernel starts PID 1 with no standard descriptors.
 * Hold them open on /dev/null so later descriptors never take their place: a
 * spawned child's stdio pipes allocated there would be clobbered by its own
 * dup2 and close file actions. */
static int reserve_standard_fds(void)
{
	int fd;

	for (;;) {
		fd = open("/dev/null", O_RDWR);
		if (fd == -1)
			return -1;
		if (fd > 2)
			return close(fd);
	}
}

/* The only mount in C: every other mount is the host's. */
static int mount_dev(void)
{
	if ((mkdir("/dev", 0755) == -1 && errno != EEXIST) ||
	    (mount("devtmpfs", "/dev", "devtmpfs", 0, NULL) == -1 &&
	     errno != EBUSY))
		return -1;
	return reserve_standard_fds();
}

/* The kernel brings up lo as part of ip= autoconfiguration. A guest
 * without a network card still needs it for local clients and servers. */
static int init_loopback(void)
{
	struct ifreq req = { .ifr_name = "lo" };
	int fd = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
	int rc, saved;

	if (fd == -1)
		return errno == EAFNOSUPPORT ? 0 : -1;
	rc = ioctl(fd, SIOCGIFFLAGS, &req);
	if (!rc && !(req.ifr_flags & IFF_UP)) {
		req.ifr_flags |= IFF_UP;
		rc = ioctl(fd, SIOCSIFFLAGS, &req);
	}
	saved = errno;
	close(fd);
	errno = saved;
	return rc;
}

static int64_t monotonic_ms(void)
{
	struct timespec now;

	clock_gettime(CLOCK_MONOTONIC, &now);
	return (int64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

/* Unmounts the mount table in reverse order, remounting read-only whatever
 * stays busy and always the root: umount -a -r. Every entry counts: the table
 * is read whole before anything is unmounted, however long it is. */
static void unmount_all(void)
{
	char **targets = NULL;
	size_t count = 0, capacity = 0;
	struct mntent *entry;
	FILE *mounts = setmntent("/proc/self/mounts", "re");

	if (!mounts) {
		perror("linux-guest-agent: reading mounts");
		return;
	}
	/* getmntent undoes the octal escapes, such as \040 for a space. */
	while ((entry = getmntent(mounts))) {
		if (count == capacity) {
			size_t grown = capacity ? capacity * 2 : 64;
			char **resized = realloc(targets, grown * sizeof(*targets));

			if (!resized)
				break;
			targets = resized;
			capacity = grown;
		}
		targets[count] = strdup(entry->mnt_dir);
		if (targets[count])
			count++;
	}
	endmntent(mounts);
	while (count--) {
		char *target = targets[count];

		if (strcmp(target, "/") && !umount2(target, 0)) {
			free(target);
			continue;
		}
		if (mount(NULL, target, NULL, MS_REMOUNT | MS_RDONLY, NULL) == -1 &&
		    errno != EINVAL && errno != EACCES)
			fprintf(stderr,
				"linux-guest-agent: remounting %s read-only: %s\n",
				target, strerror(errno));
		free(target);
	}
	free(targets);
}

/* BusyBox init's shutdown sequence: SIGTERM to everything, a grace period,
 * SIGKILL, then the filesystems, then the kernel. Every process descends
 * from PID 1, so once it has no children left nothing else is running. */
static void __attribute__((noreturn)) shut_down(int command)
{
	int64_t deadline = monotonic_ms() + shutdown_grace_ms;
	sigset_t child;

	fprintf(stderr, "linux-guest-agent: %s\n",
		command == RB_AUTOBOOT ? "rebooting" : "powering off");
	sigemptyset(&child);
	sigaddset(&child, SIGCHLD);
	kill(-1, SIGTERM);
	for (;;) {
		struct timespec timeout;
		int64_t left;
		pid_t pid;

		while ((pid = waitpid(-1, NULL, WNOHANG)) > 0)
			;
		left = deadline - monotonic_ms();
		if ((pid == -1 && errno == ECHILD) || left <= 0)
			break;
		timeout.tv_sec = left / 1000;
		timeout.tv_nsec = left % 1000 * 1000000;
		sigtimedwait(&child, NULL, &timeout);
	}
	kill(-1, SIGKILL);
	while (waitpid(-1, NULL, 0) > 0)
		;
	sync();
	unmount_all();
	sync();
	reboot(command);
	perror("linux-guest-agent: reboot");
	abort();
}

static volatile sig_atomic_t power_request;

/* BusyBox init's power signals, which its poweroff, reboot and halt
 * commands send to PID 1. Halt powers off: there is no console to halt on. */
static void power_signal(int signal)
{
	power_request = signal == SIGTERM ? RB_AUTOBOOT : RB_POWER_OFF;
}

static void child_exited(int signal)
{
	(void)signal;
}

/* Collects PID 1's exited children. Returns the keeper's status once it has
 * exited, or -1 while it runs. */
static int reap(pid_t keeper)
{
	int keeper_status = -1;

	for (;;) {
		int status;
		pid_t pid = waitpid(-1, &status, WNOHANG);

		if (pid <= 0)
			return keeper_status;
		if (pid == keeper)
			keeper_status = status;
	}
}

int main(void)
{
	struct sigaction child_action = { .sa_handler = child_exited };
	struct sigaction power_action = { .sa_handler = power_signal };
	sigset_t handled;
	int session_listener;
	pid_t keeper = 0;

	/* A supervisor pthread would share PID 1's address space. The wasm
	 * kernel refuses to snapshot an address space with another user, so that
	 * would make every later clone of a session keeper fail with EOPNOTSUPP.
	 * Keep PID 1 single-threaded: it blocks the signals it handles and waits
	 * for them only in ppoll, so none can arrive between a check and a
	 * blocking call. PID 1 receives only signals it has a handler for. */
	signal(SIGPIPE, SIG_IGN);
	sigemptyset(&handled);
	sigaddset(&handled, SIGCHLD);
	sigaddset(&handled, SIGTERM);
	sigaddset(&handled, SIGUSR1);
	sigaddset(&handled, SIGUSR2);
	sigprocmask(SIG_BLOCK, &handled, &original_mask);
	sigemptyset(&child_action.sa_mask);
	sigemptyset(&power_action.sa_mask);
	if (sigaction(SIGCHLD, &child_action, NULL) == -1 ||
	    sigaction(SIGTERM, &power_action, NULL) == -1 ||
	    sigaction(SIGUSR1, &power_action, NULL) == -1 ||
	    sigaction(SIGUSR2, &power_action, NULL) == -1) {
		perror("linux-guest-agent: installing signal handlers");
		return 1;
	}
	if (mount_dev()) {
		perror("linux-guest-agent: mounting /dev");
		return 1;
	}
	if (init_loopback()) {
		perror("linux-guest-agent: bringing up loopback");
		return 1;
	}
	session_listener = listener(session_port, 1);
	if (session_listener == -1) {
		perror("vsock listener");
		return 1;
	}
	printf("linux-guest-agent: ready on vsock port %d\n", session_port);
	fflush(stdout);
	for (;;) {
		struct pollfd accepting = { .fd = session_listener, .events = POLLIN };
		struct session_worker_args args;
		int status, fd;

		status = reap(keeper);
		if (status != -1) {
			keeper = 0;
			if (WIFSIGNALED(status)) {
				/* Such as a kill(-1, SIGTERM) sent over a lane. */
				fprintf(stderr, "linux-guest-agent: session killed by signal %d\n",
					WTERMSIG(status));
			} else if (WEXITSTATUS(status)) {
				fprintf(stderr, "session worker failed\n");
				return 1;
			}
		}
		if (power_request)
			shut_down(power_request);
		/* One session at a time: while the keeper runs, only wait for
		 * signals. */
		if (ppoll(keeper ? NULL : &accepting, keeper ? 0 : 1, NULL,
			  &original_mask) == -1 && errno != EINTR) {
			perror("linux-guest-agent: waiting");
			return 1;
		}
		if (keeper || !(accepting.revents & POLLIN))
			continue;
		fd = accept4(session_listener, NULL, NULL, SOCK_CLOEXEC);
		if (fd == -1) {
			if (errno != EINTR && errno != EAGAIN)
				perror("accept session");
			continue;
		}
		args = (struct session_worker_args){
			.fd = fd,
			.session_listener = session_listener,
		};
		/* The keeper's exit means the session's worker and every one of
		 * its descendants are gone, so the next session starts clean. */
		keeper = clone(session_keeper, keeper_stack + session_stack_size,
			       SIGCHLD, &args);
		close(fd);
		if (keeper == -1) {
			perror("clone session");
			return 1;
		}
	}
}
