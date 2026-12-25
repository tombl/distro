import re
def edit(path, pairs):
    s = open(path).read()
    for a, b in pairs:
        assert s.count(a) == 1, (path, a, s.count(a)); s = s.replace(a, b)
    open(path, "w").write(s)
R = "/home/user/workspace/src/"
edit(R + "havoc/main.c", [
("#include <sys/mman.h>\n#include <sys/ioctl.h>\n#include <fcntl.h>\n#include <unistd.h>\n#include \"ptyutil.h\"\n", "#include <sys/mman.h>\n#include <sys/ioctl.h>\n#include <fcntl.h>\n#include <spawn.h>\n#include <unistd.h>\n"),
("\t\tvoid *data;\n\t\tint size;\n\t\tbool busy;", "\t\tvoid *data;\t/* written to fd before each commit */\n\t\tint fd;\n\t\tint size;\n\t\tbool busy;"),
("""	buf->data = mmap(NULL, buf->size, PROT_READ | PROT_WRITE, MAP_SHARED,
			 fd, 0);

	if (buf->data == MAP_FAILED) {
		error("mmap failed");
""", """	buf->fd = fd;
	buf->data = calloc(1, buf->size);
	if (buf->data == NULL) {
		error("calloc failed");
"""),
("	wl_shm_pool_destroy(pool);\n	close(fd);\n", "	wl_shm_pool_destroy(pool);\n"),
("		munmap(buf->data, buf->size);\n", "		free(buf->data);\n		close(buf->fd);\n"),
("""	wl_surface_damage(term.surf, 0, 0, term.width, term.height);

""", """	if (term.resize && term.cfg.margin)
		draw_margin(buffer);
	if (pwrite(buffer->fd, buffer->data, buffer->size, 0) != buffer->size)
		error("pwrite failed");
	wl_surface_damage(term.surf, 0, 0, term.width, term.height);

"""),
("""	if (term.resize) {
		--term.resize;

		if (term.cfg.margin)
			draw_margin(buffer);
	}
}""", """	if (term.resize)
		--term.resize;
}"""),
("""	map = mmap(NULL, size, PROT_READ, MAP_PRIVATE, fd, 0);
	if (map == MAP_FAILED) {
""", """	map = malloc(size);
	if (map == NULL || pread(fd, map, size, 0) != size) {
		free(map);
"""),
("	munmap(map, size);\n", "	free(map);\n"),
])
s = open(R + "havoc/main.c").read()
i = s.index("static void setup_pty"); j = s.index("static void action_reset")
s = s[:i] + '''static void setup_pty(char *argv[])
{
	char *shell[] = { term.cfg.shell, NULL };
	posix_spawn_file_actions_t actions;
	posix_spawnattr_t attr;
	sigset_t none;
	char *slave;
	pid_t pid;
	int err;

	term.master_fd = posix_openpt(O_RDWR | O_NOCTTY | O_CLOEXEC);
	if (term.master_fd < 0 || grantpt(term.master_fd) < 0 ||
	    unlockpt(term.master_fd) < 0 ||
	    (slave = ptsname(term.master_fd)) == NULL) {
		error("could not open a pty");
		exit(EXIT_FAILURE);
	}

	setenv("TERM", "xterm-256color", 1);
	if (!*argv)
		argv = shell;

	/* The first tty that a session leader opens becomes its terminal. */
	sigemptyset(&none);
	posix_spawnattr_init(&attr);
	posix_spawnattr_setsigmask(&attr, &none);
	posix_spawnattr_setflags(&attr,
				 POSIX_SPAWN_SETSID | POSIX_SPAWN_SETSIGMASK);
	posix_spawn_file_actions_init(&actions);
	posix_spawn_file_actions_addopen(&actions, 0, slave, O_RDWR, 0);
	posix_spawn_file_actions_adddup2(&actions, 0, 1);
	posix_spawn_file_actions_adddup2(&actions, 0, 2);
	err = posix_spawnp(&pid, *argv, &actions, &attr, argv, environ);
	posix_spawn_file_actions_destroy(&actions);
	posix_spawnattr_destroy(&attr);
	if (err) {
		fprintf(stderr, "could not execute %s: %s\\n", *argv,
			strerror(err));
		exit(EXIT_FAILURE);
	}
	fcntl(term.master_fd, F_SETFL, O_NONBLOCK);
}

''' + s[j:]
s = s.replace("#include <spawn.h>\n", "#include <signal.h>\n#include <spawn.h>\n")
open(R + "havoc/main.c", "w").write(s)
edit(R + "havoc/glyph.c", [
("	font.data = mmap(NULL, font.size, PROT_READ, MAP_PRIVATE, fd, 0);\n	close(fd);\n	if (font.data == MAP_FAILED) {\n		fprintf(stderr, \"could not mmap font file: %s\\n\",\n			strerror(errno));\n",
 "	font.data = malloc(font.size);\n	if (font.data == NULL ||\n	    read(fd, font.data, font.size) != (ssize_t)font.size) {\n		fprintf(stderr, \"could not read font file: %s\\n\",\n			strerror(errno));\n		free(font.data);\n		close(fd);\n"),
("	font.mmapped = true;\n	return;", "	close(fd);\n	font.allocated = true;\n	return;"),
("	font.mmapped = false;", "	font.allocated = false;"),
("	if (font.mmapped)\n		munmap(font.data, font.size);", "	if (font.allocated)\n		free(font.data);"),
("	bool mmapped;", "	bool allocated;"),
])
edit(R + "wayland/cursor/wayland-cursor.c", [
("#include <sys/mman.h>\n", ""), ("	char *data;\n};\n\nstatic struct shm_pool *", "};\n\nstatic struct shm_pool *"),
("""	pool->data = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_SHARED,
			  pool->fd, 0);

	if (pool->data == MAP_FAILED)
		goto err_close;

""", ""), ("		goto err_unmap;\n", "		goto err_close;\n"), ("err_unmap:\n	munmap(pool->data, size);\n", ""),
("""
	munmap(pool->data, pool->size);

	pool->data = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_SHARED,
			  pool->fd, 0);
	if (pool->data == MAP_FAILED)
		return 0;
""", ""), ("	munmap(pool->data, pool->size);\n	wl_shm_pool_destroy", "	wl_shm_pool_destroy"),
])
