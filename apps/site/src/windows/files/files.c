// SPDX-License-Identifier: MIT
#define _GNU_SOURCE
#include "http.h"
#include <dirent.h>
#include <err.h>
#include <errno.h>
#include <fcntl.h>
#include <ftw.h>
#include <linux/openat2.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <limits.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#include <lowland/view.h>

static const char *inherited;

// Percent-encoded path components keep tab, newline and non-UTF8 names
// unambiguous. The browser returns the original component, not its label.
static void component(FILE *out, const char *name)
{
	for (const unsigned char *p = (const unsigned char *)name; *p; p++) {
		if (*p < 32 || *p > 126 || *p == '%') fprintf(out, "%%%02X", *p);
		else fputc(*p, out);
	}
}

static int decode(char *name)
{
	char *out = name;
	while (*name) {
		if (*name == '%') {
			if (strspn(name + 1, "0123456789ABCDEFabcdef") < 2) return -1;
			char hex[] = {name[1], name[2], 0};
			*out = strtol(hex, NULL, 16);
			if (!*out) return -1;
			name += 3;
		} else *out = *name++;
		out++;
	}
	*out = 0;
	return 0;
}

static void list(int fd, const char *path)
{
	DIR *dir = opendir(path);
	if (!dir) {
		http_text(fd, "404 Not Found", strerror(errno));
		return;
	}
	char *text = NULL;
	size_t length = 0;
	FILE *out = open_memstream(&text, &length);
	if (!out) err(1, "listing");
	char cwd[PATH_MAX];
	if (fchdir(dirfd(dir)) || !getcwd(cwd, sizeof(cwd))) {
		http_text(fd, "400 Bad Request", strerror(errno));
	} else {
		component(out, cwd);
		fputc('\n', out);
		struct dirent *entry;
		while ((entry = readdir(dir))) {
			const char *name = entry->d_name;
			if (!strcmp(name, ".") || !strcmp(name, "..")) continue;
			// List the link itself, but decide what can open from its target.
			struct stat st, target;
			char dest[PATH_MAX];
			dest[0] = 0;
			char kind = '-';
			if (!lstat(name, &st)) {
				int link = S_ISLNK(st.st_mode);
				if (link) {
					ssize_t n = readlink(name, dest, sizeof(dest) - 1);
					if (n >= 0) dest[n] = 0;
				}
				target = st;
				if (!link || !stat(name, &target)) {
					if (S_ISDIR(target.st_mode)) kind = 'd';
					if (S_ISREG(target.st_mode)) kind = link || st.st_nlink > 1 ? 'r' : 'f';
				}
				fprintf(out, "%c\t%lld\t%u:%u\t%lld\t%llu:%llu\t", kind, (long long)st.st_size,
				        (unsigned)st.st_uid, (unsigned)st.st_gid, (long long)st.st_mtime,
				        (unsigned long long)st.st_dev, (unsigned long long)st.st_ino);
			} else fputs("-\t0\t\t\t\t", out);
			component(out, dest);
			fputc('\t', out);
			component(out, name);
			fputc('\n', out);
		}
		if (fflush(out) || ferror(out)) http_text(fd, "500 Internal Server Error", "Listing too large");
		else http_reply(fd, "200 OK", "text/plain; charset=utf-8", text, length);
	}
	fclose(out);
	free(text);
	closedir(dir);
}

// Commands inherit this browser's working directory. The address decides
// whether Preview belongs inside Files or in the enclosing workspace.
static void run(int fd, const char *command, char *body)
{
	char *name = strchr(body, '\n');
	if (!name) goto invalid;
	*name++ = 0;
	const char *address = *body ? body : inherited;
	union view_address parsed;
	if (!view_address(address, &parsed)) goto invalid;
	char path[NAME_MAX + 3];
	char *args[] = { (char *)command, NULL, NULL };
	if (strcmp(command, "terminal")) {
		if (decode(name) || !*name || strchr(name, '/') || strlen(name) > NAME_MAX) goto invalid;
		struct stat st;
		int allow_directory = !strcmp(command, "xdg-open");
		if (stat(name, &st) || (!S_ISREG(st.st_mode) && !(allow_directory && S_ISDIR(st.st_mode))) ||
		    access(name, R_OK)) {
			http_text(fd, "404 Not Found", "Cannot read this file");
			return;
		}
		// A filename such as "-" must never turn into an option or stdin.
		snprintf(path, sizeof(path), "./%s", name);
		args[1] = path;
	}
	if (setenv("LOWLAND_DISPLAY", address, 1)) err(1, "display");
	pid_t pid;
	int error = posix_spawnp(&pid, command, NULL, NULL, args, environ);
	if (error) http_text(fd, "500 Internal Server Error", strerror(error));
	else http_text(fd, "200 OK", "Started");
	return;
invalid:
	http_text(fd, "400 Bad Request", "Invalid destination or path");
}

// A Files process owns one drop at a time. Publish each top-level item in
// one rename where the filesystem allows it. Never merge or replace.
static char staging[PATH_MAX], destination[PATH_MAX];
static int output = -1;

static int remove_entry(const char *path, const struct stat *st, int type, struct FTW *walk)
{
	return remove(path);
}

static void discard(void)
{
	if (output >= 0) close(output);
	output = -1;
	if (*staging) nftw(staging, remove_entry, 16, FTW_DEPTH | FTW_PHYS);
	*staging = 0;
}

static int valid_name(const char *name)
{
	return *name && !strchr(name, '/') && strcmp(name, ".") && strcmp(name, "..");
}

static int format_path(char *path, const char *dir, const char *name)
{
	if (snprintf(path, PATH_MAX, "%s/%s", dir, name) < PATH_MAX) return 0;
	errno = ENAMETOOLONG;
	return -1;
}

static int publish(const char *from, const char *to)
{
	return syscall(SYS_renameat2, AT_FDCWD, from, AT_FDCWD, to, RENAME_NOREPLACE);
}

static int run_tool(char *const argv[])
{
	struct sigaction old, waitable = { .sa_handler = SIG_DFL };
	if (sigaction(SIGCHLD, &waitable, &old)) return -1;
	pid_t pid;
	int status, error = posix_spawnp(&pid, argv[0], NULL, NULL, argv, environ);
	if (!error) {
		while (waitpid(pid, &status, 0) < 0) {
			if (errno == EINTR) continue;
			error = errno;
			break;
		}
		if (!error && (!WIFEXITED(status) || WEXITSTATUS(status))) error = EIO;
	}
	sigaction(SIGCHLD, &old, NULL);
	if (!error) return 0;
	errno = error;
	return -1;
}

// Copy with BusyBox. Nothing may exist at the new path yet.
static int copy_entry(const char *from, const char *to)
{
	struct stat st;
	if (lstat(from, &st)) return -1;
	char src[PATH_MAX];
	int folder = S_ISDIR(st.st_mode);
	if (folder) {
		char root[PATH_MAX], parent[PATH_MAX];
		strcpy(parent, to);
		*strrchr(parent, '/') = 0;
		if (!realpath(from, root) || !realpath(*parent ? parent : "/", src)) return -1;
		size_t n = strlen(root);
		if (!strncmp(root, src, n) && (!src[n] || src[n] == '/')) {
			errno = EINVAL;
			return -1;
		}
		if (format_path(src, root, ".")) return -1;
		// Only ever fill a directory that we created.
		if (mkdir(to, 0700)) return -1;
	} else if (format_path(src, ".", from)) return -1;
	char *argv[] = { "cp", "-a", src, (char *)to, NULL };
	return run_tool(argv);
}

// Move the finished item from staging to its destination.
static int finish(void)
{
	char item[PATH_MAX];
	struct stat st;
	if (format_path(item, staging, "item")) return -1;
	if (!publish(item, destination)) return 0;
	if (errno != EXDEV || lstat(item, &st)) return -1;
	errno = EXDEV;
	// Some filesystems, such as browser storage, can't rename a directory.
	if (!S_ISDIR(st.st_mode)) return -1;
	if (!copy_entry(item, destination)) return 0;
	int error = errno;
	rmdir(destination); // Never recursively remove a visible directory.
	errno = error;
	return -1;
}

static int transfer(struct request *req)
{
	char *body = req->body;
	const char *op = req->path + strlen("/drop/");
	if (!strcmp(op, "cancel")) return 0;
	if (!strcmp(op, "write")) {
		if (output < 0) goto invalid;
		return http_write(output, body, req->size);
	}
	if (memchr(body, 0, req->size)) goto invalid;
	if (output >= 0) {
		int rc = close(output);
		output = -1;
		if (rc) return -1;
	}
	char path[PATH_MAX];
	int move = !strcmp(op, "move"), copy = !strcmp(op, "copy");
	if (!strcmp(op, "begin") || move || copy) {
		// A move is requested from the source process, so the only item
		// it can move is a single entry in its own current directory.
		char *name = strchr(body, '\n');
		if (!name) goto invalid;
		*name++ = 0;
		if (decode(name) || !valid_name(name) || decode(body) || body[0] != '/') goto invalid;
		if (format_path(path, body, name)) return -1;
		if (move) {
			if (!publish(name, path)) return 0;
			if (errno != EXDEV) return -1;
		}
		discard();
		struct stat st;
		if (!lstat(path, &st)) { errno = EEXIST; return -1; }
		if (errno != ENOENT) return -1;
		strcpy(destination, path);
		if (format_path(path, body, ".files-XXXXXX") || !mkdtemp(path)) return -1;
		strcpy(staging, path);
		if (!move && !copy) return 0;
		// Across mounts, a move leaves the source in place.
		if (format_path(path, staging, "item") || copy_entry(name, path) || finish()) return -1;
		return 1;
	}
	if (!*staging) goto invalid;
	if (!strcmp(op, "finish")) return finish();
	// Names below the new, private staging directory are components,
	// never absolute paths. No uploaded entry can create a symlink.
	if (decode(body)) goto invalid;
	char *part = body, *end;
	while ((end = strchr(part, '/'))) {
		*end = 0;
		if (!valid_name(part)) goto invalid;
		*end = '/';
		part = end + 1;
	}
	if (!valid_name(part) || strncmp(body, "item", 4) || (body[4] && body[4] != '/')) goto invalid;
	if (format_path(path, staging, body)) return -1;
	if (!strcmp(op, "directory")) return mkdir(path, 0755);
	if (!strcmp(op, "file")) {
		output = open(path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0644);
		return output < 0 ? -1 : 0;
	}
invalid:
	errno = EINVAL;
	return -1;
}

// Destructive requests include the device and inode from the listing.
// An editor or another pane may have replaced the file since selection.
static int matches(const char *name, const char *identity, struct stat *st)
{
	char actual[64];
	if (lstat(name, st)) return 0;
	snprintf(actual, sizeof(actual), "%llu:%llu", (unsigned long long)st->st_dev,
	         (unsigned long long)st->st_ino);
	return !strcmp(actual, identity);
}

// OverlayFS can report a different st_dev for a file and its parent.
// Check actual mount crossings, including bind mounts, at each descent.
static int remove_tree(int parent, const char *name)
{
	struct open_how how = {
		.flags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC,
		.resolve = RESOLVE_NO_XDEV,
	};
	int fd = syscall(SYS_openat2, parent, name, &how, sizeof(how));
	if (fd < 0) return -1;
	DIR *dir = fdopendir(fd);
	if (!dir) {
		int error = errno;
		close(fd);
		errno = error;
		return -1;
	}

	struct dirent *entry;
	while ((errno = 0, entry = readdir(dir))) {
		const char *child = entry->d_name;
		if (!valid_name(child)) continue;
		// unlinkat never follows a symlink. Only descend on a directory.
		if (!unlinkat(fd, child, 0)) continue;
		if (errno != EISDIR || remove_tree(fd, child)) break;
	}
	int error = errno;
	closedir(dir);
	if (error) {
		errno = error;
		return -1;
	}
	return unlinkat(parent, name, AT_REMOVEDIR);
}

static void change(int fd, char *op, char *body)
{
	char *name = strsep(&body, "\n");
	if (decode(name) || !valid_name(name)) goto invalid;
	int result;
	if (!strcmp(op, "/mkdir") && !body) result = mkdir(name, 0755);
	else if (!strcmp(op, "/create") && !body) {
		int file = open(name, O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC, 0644);
		result = file < 0 ? -1 : close(file);
	} else {
		if (!body) goto invalid;
		char *identity = strsep(&body, "\n");
		struct stat st;
		if (!matches(name, identity, &st)) {
			http_text(fd, "409 Conflict", "Item changed. Refresh and try again.");
			return;
		}
		if (!strcmp(op, "/rename") && body && !decode(body) && valid_name(body))
			result = publish(name, body);
		else if (!strcmp(op, "/delete") && !body) {
			result = S_ISDIR(st.st_mode) ? remove_tree(AT_FDCWD, name) : unlink(name);
			if (result && (errno == EXDEV || errno == EBUSY)) {
				http_text(fd, "409 Conflict", "Cannot delete a mount point");
				return;
			}
		} else goto invalid;
	}
	if (!result) http_text(fd, "200 OK", "Done");
	else if (errno == EEXIST) http_text(fd, "409 Conflict", "Name already exists");
	else if (errno == EXDEV) http_text(fd, "409 Conflict", "This filesystem cannot rename that item");
	else http_text(fd, "400 Bad Request", strerror(errno));
	return;
invalid:
	http_text(fd, "400 Bad Request", "Enter a single name without slashes");
}

// Let BusyBox preserve directory structure, symlinks and permissions. Wait
// for tar to finish before responding so a failed export isn't a download.
static void archive(int fd, int view, char *body)
{
	size_t count = 1;
	for (char *p = body; *p; p++) if (*p == '\n') count++;
	char path[] = "/tmp/files-XXXXXX";
	char **argv = calloc(count + 4, sizeof(*argv));
	if (!argv) err(1, "archive");
	argv[0] = "tar";
	argv[1] = "-cf";
	argv[2] = path;
	for (size_t i = 0; i < count; i++) {
		char *item = strsep(&body, "\n");
		if (decode(item) || !valid_name(item) || asprintf(&argv[i+3], "./%s", item) < 0) {
			http_text(fd, "400 Bad Request", "Invalid item");
			goto done;
		}
	}
	int tmp = mkstemp(path);
	if (tmp < 0) http_text(fd, "500 Internal Server Error", strerror(errno));
	else {
		close(tmp);
		if (run_tool(argv)) http_text(fd, "500 Internal Server Error", "Could not create archive");
		else http_file(fd, view, path, "application/x-tar");
		unlink(path);
	}
done:
	for (size_t i = 3; argv[i]; i++) free(argv[i]);
	free(argv);
}

static void handle(int fd, int view, struct request *req)
{
	if (!strcmp(req->method, "GET")) {
		if (!strcmp(req->path, "/"))
			http_file(fd, view, APP_SHARE "/files/index.html", "text/html; charset=utf-8");
		else if (!strcmp(req->path, "/list")) list(fd, ".");
		else http_text(fd, "404 Not Found", "Unknown resource");
	} else if (!strcmp(req->method, "POST") && !strncmp(req->path, "/drop/", 6)) {
		int result = transfer(req);
		int reason = errno;
		if (result || !strcmp(req->path, "/drop/finish") || !strcmp(req->path, "/drop/cancel"))
			discard();
		if (result >= 0) http_text(fd, "200 OK", result ? "Copied" : "Done");
		else if (reason == EEXIST) http_text(fd, "409 Conflict", "Name already exists");
		else http_text(fd, "400 Bad Request", strerror(reason));
	} else if (strcmp(req->method, "POST") || memchr(req->body, 0, req->size))
		http_text(fd, "400 Bad Request", "Invalid request");
	else if (!strcmp(req->path, "/cd") && !decode(req->body)) list(fd, req->body);
	else if (!strcmp(req->path, "/mkdir") || !strcmp(req->path, "/create") ||
	         !strcmp(req->path, "/rename") || !strcmp(req->path, "/delete"))
		change(fd, req->path, req->body);
	else if (!strcmp(req->path, "/archive")) archive(fd, view, req->body);
	else if (!strcmp(req->path, "/download")) {
		struct stat st;
		if (decode(req->body) || !valid_name(req->body) || stat(req->body, &st) || !S_ISREG(st.st_mode))
			http_text(fd, "404 Not Found", "File unavailable");
		else http_file(fd, view, req->body, "application/octet-stream");
	} else if (!strcmp(req->path, "/open")) run(fd, "xdg-open", req->body);
	else if (!strcmp(req->path, "/preview")) run(fd, "preview", req->body);
	else if (!strcmp(req->path, "/edit")) run(fd, "edit", req->body);
	else if (!strcmp(req->path, "/shell")) run(fd, "terminal", req->body);
	else http_text(fd, "404 Not Found", "Unknown resource");
}

int main(int argc, char **argv)
{
	if (argc > 1 && !strcmp(argv[1], "--")) { argc--; argv++; }
	if (argc > 2) {
		fprintf(stderr, "usage: files [directory]\n");
		return 2;
	}
	if (argc == 2 && chdir(argv[1])) err(1, "%s", argv[1]);
	inherited = getenv("LOWLAND_DISPLAY");
	if (inherited) inherited = strdup(inherited);
	struct sigaction action = { .sa_handler = SIG_DFL, .sa_flags = SA_NOCLDWAIT };
	if (sigaction(SIGCHLD, &action, NULL)) err(1, "SIGCHLD");

	atexit(discard);
	struct listener server = http_listen();
	int view = http_present(server, "", "");
	int fd;
	while ((fd = http_accept(server, view)) >= 0) {
		struct request req;
		if (!http_request(fd, &req, 1024 * 1024)) {
			handle(fd, view, &req);
			free(req.body);
		}
		close(fd);
	}
	return 0;
}
