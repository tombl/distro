// A library that the program is linked with.
extern int from_main;
int main_function(int value);

_Thread_local int one_tls = 11;
static _Thread_local int calls;
int one_data = 7;
int *one_pointer = &one_data;

static int twice(int value)
{
	return value * 2;
}
int (*one_function)(int) = twice;

// The program has its own, which this library is to call as well.
__attribute__((weak)) int replaced(void)
{
	return 1;
}

int constructed;
__attribute__((constructor)) static void construct(void)
{
	constructed = from_main;
}

int one(int value)
{
	return main_function(value) + replaced() + ++one_tls + ++calls;
}
