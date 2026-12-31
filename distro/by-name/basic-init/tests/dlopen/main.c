#define _GNU_SOURCE
#include "../test.h"

#include <dlfcn.h>
#include <pthread.h>
#include <setjmp.h>

extern int one_data, *one_pointer, (*one_function)(int), constructed;
extern _Thread_local int one_tls;
int one(int value);

int from_main = 100;

int main_function(int value)
{
	return value + 1;
}

int replaced(void)
{
	return 1000;
}

static double multiply(double value, int times)
{
	return value * times;
}

static int (*two)(void);
static pthread_barrier_t opened;

// This thread exists before the library that it calls is open.
static void *thread(void *unused)
{
	pthread_barrier_wait(&opened);
	CHECK(one_tls == 11);
	CHECK(two() == 1 + 2 + 1000 + 12 + 1);
	CHECK(two() == 2 + 2 + 1000 + 13 + 2);
	return NULL;
}

int main(void)
{
	pthread_t threads[4];
	jmp_buf buffer;
	Dl_info info;
	void *library;

	CHECK(constructed == from_main);
	CHECK(one_pointer == &one_data && one_data == 7);
	CHECK(one_function(4) == 8);
	CHECK(one(1) == 2 + 1000 + 12 + 1);

	/* The program may use 512 MiB, whatever its loader was linked with. */
	CHECK(malloc(300 << 20));

	CHECK(!dlopen("missing.so", RTLD_NOW));
	CHECK(strstr(dlerror(), "missing.so"));

	pthread_barrier_init(&opened, NULL, 5);
	for (int i = 0; i < 4; i++)
		CHECK(!pthread_create(&threads[i], NULL, thread, NULL));

	library = dlopen("libtwo.so", RTLD_NOW);
	if (!library)
		test_fail(dlerror());
	two = (int (*)(void))dlsym(library, "two");
	CHECK(two);
	pthread_barrier_wait(&opened);
	for (int i = 0; i < 4; i++)
		CHECK(!pthread_join(threads[i], NULL));

	CHECK(!strcmp(dlsym(library, "two_tls"), "tls"));
	CHECK(!dlsym(library, "missing"));
	CHECK(strstr(dlerror(), "missing"));
	CHECK(dlsym(RTLD_DEFAULT, "one") == (void *)one);
	/* The program's own comes first, and the library's is the next. */
	int (*next)(void) = (int (*)(void))dlsym(RTLD_NEXT, "replaced");
	CHECK(replaced() == 1000 && next && next() == 1);
	CHECK(dladdr((void *)two, &info) && !strcmp(info.dli_sname, "two"));

	double (*call)(double (*)(double, int), double) =
		(double (*)(double (*)(double, int), double))dlsym(library, "call");
	CHECK(call(multiply, 1.5) == 4.5);

	void (*jump)(jmp_buf) = (void (*)(jmp_buf))dlsym(library, "jump");
	int jumped = setjmp(buffer);
	if (!jumped)
		jump(buffer);
	CHECK(jumped == 42);

	CHECK(!dlclose(library));
	test_pass();
}
