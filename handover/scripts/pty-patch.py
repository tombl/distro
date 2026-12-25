import sys
p=sys.argv[1]; s=open(p).read()
s=s.replace('''#if defined(__linux__)
#include <pty.h>
''','''#if defined(__linux__)
#include <pty.h>
#include <spawn.h>
''',1)
a=s.index('  sigset_t newmask, oldmask;\n'); b=s.index('#endif\n\n  Napi::Object obj = Napi::Object::New(napiEnv);')
s=s[:a]+'''  // There is no fork() here. The child opens the terminal itself, once it leads
  // a session of its own, which makes it the controlling terminal.
  if (uid != -1 || gid != -1) {
    throw Napi::Error::New(napiEnv, "uid and gid are not supported.");
  }
  int slave;
  if (openpty(&master, &slave, nullptr, term, &winp) == -1) {
    throw Napi::Error::New(napiEnv, "openpty(3) failed.");
  }
  std::string tty = ptsname(master);
  pty_close_inherited_fds();

  posix_spawn_file_actions_t acts;
  posix_spawn_file_actions_init(&acts);
  posix_spawn_file_actions_addopen(&acts, 0, tty.c_str(), O_RDWR, 0);
  posix_spawn_file_actions_adddup2(&acts, 0, 1);
  posix_spawn_file_actions_adddup2(&acts, 0, 2);
  if (!cwd_.empty()) {
    posix_spawn_file_actions_addchdir_np(&acts, cwd_.c_str());
  }

  sigset_t signals;
  posix_spawnattr_t attrs;
  posix_spawnattr_init(&attrs);
  posix_spawnattr_setflags(&attrs, POSIX_SPAWN_SETSID | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK);
  sigfillset(&signals);
  posix_spawnattr_setsigdefault(&attrs, &signals);
  sigemptyset(&signals);
  posix_spawnattr_setsigmask(&attrs, &signals);

  int spawn_err = posix_spawnp(&pid, argv[0], &acts, &attrs, argv, env);
  posix_spawn_file_actions_destroy(&acts);
  posix_spawnattr_destroy(&attrs);
  close(slave);
  if (spawn_err != 0) {
    close(master);
    throw Napi::Error::New(napiEnv, std::string("posix_spawn failed: ") + strerror(spawn_err));
  }
  if (pty_nonblock(master) == -1) {
    throw Napi::Error::New(napiEnv, "Could not set master fd to nonblocking.");
  }
'''+s[b:]
open(p,'w').write(s)
