// A static program made of position-independent objects must find a thread-local
// variable that another file defines.
#include <pthread.h>
#include <stdio.h>

extern _Thread_local int elsewhere;
int *address_elsewhere(void);

static int check(const char *thread) {
	elsewhere++;
	int ok = &elsewhere == address_elsewhere() && *address_elsewhere() == 42;
	printf("%s: %s, &elsewhere is %p here and %p in its own file\n", thread, ok ? "ok" : "WRONG",
	       (void *)&elsewhere, (void *)address_elsewhere());
	return !ok;
}
static void *run(void *arg) { return (void *)(long)check("thread"); }

int main(void) {
	pthread_t thread;
	void *failed;
	int wrong = check("main");
	pthread_create(&thread, NULL, run, NULL);
	pthread_join(thread, &failed);
	return wrong || failed;
}
