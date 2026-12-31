// A library that the program opens while it runs.
#include <setjmp.h>

int one(int value);

_Thread_local char two_tls[300] = "tls";
static _Thread_local int calls;

int two(void)
{
	return ++calls + one(1);
}

void jump(jmp_buf buffer)
{
	longjmp(buffer, 42);
}

double call(double (*function)(double, int), double value)
{
	return function(value, 3);
}
