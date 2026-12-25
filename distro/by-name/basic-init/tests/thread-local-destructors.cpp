// C++ thread_local objects are destroyed when their thread exits, and the main
// thread's when the program does.
#include "test.h"

#include <thread>

static thread_local int id;
static int destroyed[3][2];
static int destroyed_count[3];

struct Object {
	int number;

	explicit Object(int number) : number(number)
	{
	}
	~Object()
	{
		if (destroyed_count[id] < 2)
			destroyed[id][destroyed_count[id]] = number;
		destroyed_count[id]++;
	}
};

static thread_local Object first(1);
static thread_local Object second(2);

static void use_objects(int thread)
{
	id = thread;
	if (first.number != 1 || second.number != 2)
		test_fail("a thread_local object was not constructed");
}

static void check_destroyed(int thread)
{
	if (destroyed_count[thread] != 2)
		test_fail("a thread's objects were not each destroyed once");
	if (destroyed[thread][0] != 2 || destroyed[thread][1] != 1)
		test_fail("a thread's objects were not destroyed in reverse order");
}

static void check_main()
{
	check_destroyed(0);
	test_pass();
}

int main()
{
	// Registered before any object exists, so it runs after their destructors.
	if (atexit(check_main) != 0)
		test_fail("atexit");

	use_objects(0);
	for (int thread = 1; thread <= 2; thread++) {
		std::thread(use_objects, thread).join();
		check_destroyed(thread);
	}
	if (destroyed_count[0] != 0)
		test_fail("the main thread's objects were destroyed early");

	// check_main() decides the exit status.
	return 1;
}
