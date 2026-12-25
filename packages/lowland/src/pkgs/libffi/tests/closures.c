/* Closures as programs use them: a callback, threads, and many of them. Also
   calls that get a function's type a little wrong, which programs count on. */
#include <assert.h>
#include <ffi.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

#define MANY 2000

static ffi_type *pointers[] = { &ffi_type_pointer, &ffi_type_pointer };
static ffi_type *numbers[] = { &ffi_type_double, &ffi_type_sint64 };

static void compare(ffi_cif *cif, void *result, void **args, void *calls)
{
	int a = **(int **)args[0], b = **(int **)args[1];

	++*(int *)calls;
	*(ffi_sarg *)result = (a > b) - (a < b);
}

static void add(ffi_cif *cif, void *result, void **args, void *more)
{
	*(double *)result = *(double *)args[0] + *(int64_t *)args[1] + (intptr_t)more;
}

typedef double add_fn(double, int64_t);

static _Atomic(add_fn *) shared;

/* Calls what another thread makes, which it has from before it was made. */
static void *caller(void *arg)
{
	for (int i = 0; i < 100; i++) {
		add_fn *fn;

		while (!(fn = atomic_exchange(&shared, NULL)))
			sched_yield();
		assert(fn(0.5, 2) == 2.5 + i);
	}
	return NULL;
}

static int calls;

static double count(int a, int b)
{
	calls += a + 10 * b;
	return 0.5;
}

/* Calls count() with the first ARGS of 20 numbers. */
static void call_count(ffi_type *type, unsigned args, void *result)
{
	ffi_type *types[20];
	int number = 1;
	void *values[20];
	ffi_cif cif;

	for (int i = 0; i < 20; i++) {
		types[i] = &ffi_type_sint;
		values[i] = &number;
	}
	assert(ffi_prep_cif(&cif, FFI_DEFAULT_ABI, args, type, types) == FFI_OK);
	calls = 0;
	ffi_call(&cif, FFI_FN(count), result, values);
}

static void call_wrongly(void)
{
	double result;

	call_count(&ffi_type_double, 2, &result);
	assert(calls == 11 && result == 0.5);
	call_count(&ffi_type_void, 2, NULL);
	assert(calls == 11);
	call_count(&ffi_type_void, 1, NULL);
	assert(calls == 1);
	call_count(&ffi_type_double, 0, &result);
	assert(calls == 0 && result == 0.5);
	call_count(&ffi_type_void, 18, NULL);
	assert(calls == 11);
}

int main(void)
{
	static ffi_closure *closures[MANY];
	static void *codes[MANY];
	ffi_cif comparison, addition;
	ffi_closure *closure;
	void *code, *again;
	pthread_t thread;

	assert(ffi_prep_cif(&comparison, FFI_DEFAULT_ABI, 2, &ffi_type_sint, pointers) == FFI_OK);
	assert(ffi_prep_cif(&addition, FFI_DEFAULT_ABI, 2, &ffi_type_double, numbers) == FFI_OK);

	call_wrongly();

	calls = 0;
	int values[] = { 5, -2, 9, 1 };
	closure = ffi_closure_alloc(sizeof(*closure), &code);
	assert(ffi_prep_closure_loc(closure, &comparison, compare, &calls, code) == FFI_OK);
	qsort(values, 4, sizeof(*values), code);
	assert(values[0] == -2 && values[1] == 1 && values[2] == 5 && values[3] == 9 && calls);

	/* The next closure takes its place, also with another type. */
	ffi_closure_free(closure);
	closure = ffi_closure_alloc(sizeof(*closure), &again);
	assert(again == code);
	assert(ffi_prep_closure_loc(closure, &addition, add, (void *)4, code) == FFI_OK);
	assert(((add_fn *)code)(0.5, 2) == 6.5);

	assert(!pthread_create(&thread, NULL, caller, NULL));
	for (int i = 0; i < 100; i++) {
		closures[i] = ffi_closure_alloc(sizeof(*closure), &codes[i]);
		assert(ffi_prep_closure_loc(closures[i], &addition, add, (void *)(intptr_t)i,
					    codes[i]) == FFI_OK);
		shared = codes[i];
		while (shared)
			sched_yield();
	}
	pthread_join(thread, NULL);

	for (int i = 100; i < MANY; i++) {
		closures[i] = ffi_closure_alloc(sizeof(*closure), &codes[i]);
		assert(ffi_prep_closure_loc(closures[i], &addition, add, (void *)(intptr_t)i,
					    codes[i]) == FFI_OK);
	}
	for (int i = 0; i < MANY; i++) {
		assert(((add_fn *)codes[i])(0, 0) == i);
		ffi_closure_free(closures[i]);
	}
	puts("closures work");
}
