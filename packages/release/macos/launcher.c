// Kefir.app's program (packages/release/package.mjs builds it on a Mac): runs the command it is given (kefird: node and
// kefird.js) as its child and waits for it, so the Mac sees Kefir as what records:
//   Kefir.app/Contents/MacOS/Kefir <program> [arguments...]
// macOS asks for the microphone and the call's sound, and keeps that permission, for the "responsible" process of
// whatever records: by default the terminal, or the program a LaunchAgent runs. Run straight by launchd, that was the
// Node.js from nodejs.org, whose hardened runtime has no audio-input entitlement, so the microphone was refused without
// asking. This program is signed ad hoc, without the hardened runtime, with Kefir's Info.plist; it first starts itself
// again "disclaimed" (responsible for itself, as LLDB and Chromium start what they debug or launch), so even run from a
// terminal the permissions are asked for and kept for Kefir (and Login Items should show Kefir, to be confirmed on a Mac).
// Signals that would stop it (SIGTERM from launchd or kill, SIGINT, SIGHUP, SIGQUIT, SIGUSR1, SIGUSR2) are passed on to the child; it ends as the child
// ended (its exit code, or the same signal).
#include <dlfcn.h>
#include <errno.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <signal.h>
#include <spawn.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

// set on the copy started disclaimed, so it runs the command instead of starting itself again
#define DISCLAIMED "KEFIR_LAUNCHER_DISCLAIMED"

static volatile pid_t child = 0;

static void pass_on(int sig) { if (child > 0) kill(child, sig); }

// libSystem's, with no public header: looked up at run time, as LLDB does (lldb/Host/macosx/PosixSpawnResponsible.h)
static int disclaim(posix_spawnattr_t *attr) {
  typedef int (*setdisclaim_t)(posix_spawnattr_t *, bool);
  setdisclaim_t f = (setdisclaim_t)dlsym(RTLD_DEFAULT, "responsibility_spawnattrs_setdisclaim");
  return f ? f(attr, true) : ENOSYS;
}

int main(int argc, char **argv) {
  if (argc < 2) {
    fprintf(stderr, "usage: %s <program> [arguments...]\n", argv[0]);
    return 64;
  }
  posix_spawnattr_t attr;
  posix_spawnattr_init(&attr);
  char **args = argv + 1;
  char self[PATH_MAX];
  if (getenv(DISCLAIMED) == NULL) {
    uint32_t size = sizeof self;
    int err = _NSGetExecutablePath(self, &size) == 0 ? disclaim(&attr) : ENAMETOOLONG;
    if (err == 0) {
      setenv(DISCLAIMED, "1", 1);
      argv[0] = self;
      args = argv;
    } else {
      // still runs kefird, with the permissions asked for the process that started this one
      fprintf(stderr, "Kefir: could not start disclaimed (%s); running %s directly\n", strerror(err), argv[1]);
      posix_spawnattr_destroy(&attr);
      posix_spawnattr_init(&attr);
    }
  } else {
    unsetenv(DISCLAIMED);
  }

  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_handler = pass_on;
  sigemptyset(&sa.sa_mask);
  int passed[] = { SIGTERM, SIGINT, SIGHUP, SIGQUIT, SIGUSR1, SIGUSR2 };
  sigset_t these, before, none;
  sigemptyset(&these);
  sigemptyset(&none);
  for (size_t i = 0; i < sizeof passed / sizeof passed[0]; i++) sigaddset(&these, passed[i]);
  // held until the child's pid is known, so a stop that comes while it starts still reaches it; the child starts with none held
  sigprocmask(SIG_BLOCK, &these, &before);
  for (size_t i = 0; i < sizeof passed / sizeof passed[0]; i++) sigaction(passed[i], &sa, NULL);
  short flags = 0;
  posix_spawnattr_getflags(&attr, &flags);
  posix_spawnattr_setflags(&attr, flags | POSIX_SPAWN_SETSIGMASK);
  posix_spawnattr_setsigmask(&attr, &none);

  pid_t pid;
  int err = posix_spawnp(&pid, args[0], NULL, &attr, args, environ);
  posix_spawnattr_destroy(&attr);
  if (err != 0 && args == argv) {
    // this program could not be started again: the command runs directly instead (as when disclaiming is not there),
    // rather than kefird not at all, which launchd would retry for ever
    fprintf(stderr, "Kefir: could not start disclaimed (%s); running %s directly\n", strerror(err), argv[1]);
    unsetenv(DISCLAIMED);
    args = argv + 1;
    posix_spawnattr_init(&attr);
    posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETSIGMASK);
    posix_spawnattr_setsigmask(&attr, &none);
    err = posix_spawnp(&pid, args[0], NULL, &attr, args, environ);
    posix_spawnattr_destroy(&attr);
  }
  if (err != 0) {
    fprintf(stderr, "Kefir: could not start %s: %s\n", args[0], strerror(err));
    return 127;
  }
  child = pid;
  sigprocmask(SIG_SETMASK, &before, NULL);
  int status;
  while (waitpid(pid, &status, 0) < 0) {
    if (errno != EINTR) { perror("Kefir: waitpid"); return 1; }
  }
  if (WIFEXITED(status)) return WEXITSTATUS(status);
  if (WIFSIGNALED(status)) {
    int sig = WTERMSIG(status);
    signal(sig, SIG_DFL);
    kill(getpid(), sig);
    return 128 + sig;
  }
  return 1;
}
