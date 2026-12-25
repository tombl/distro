#include "../test.h"
#include "shared.h"

#include <dlfcn.h>
#include <thread>

#define CHECK(condition)                   \
	do {                               \
		if (!(condition))          \
			test_fail(#condition); \
	} while (0)

ProgramError::ProgramError(int code)
	: std::runtime_error("program"), code(code)
{
}

ProgramError::~ProgramError() = default;

extern "C" void program_throw(int code)
{
	throw ProgramError(code);
}

int main()
{
	void *library = dlopen("libplugin.so", RTLD_NOW);

	if (!library)
		test_fail(dlerror());
	auto find = [&](const char *name) {
		auto function = reinterpret_cast<int (*)()>(dlsym(library, name));
		if (!function)
			test_fail(dlerror());
		return function;
	};

	CHECK(find("catch_from_program")() == 7);
	try {
		find("throw_program_error")();
		test_fail("throw_program_error returned");
	} catch (const ProgramError &error) {
		CHECK(error.code == 9);
	}
	try {
		find("throw_standard_error")();
		test_fail("throw_standard_error returned");
	} catch (const std::exception &error) {
		CHECK(!strcmp(error.what(), "library"));
	}
	CHECK(find("fill_map")() == 1000);

	auto count = find("count");
	std::thread([&] {
		CHECK(count() == 1);
		CHECK(count() == 2);
	}).join();
	CHECK(count() == 1);
	CHECK(*static_cast<int *>(dlsym(library, "destroyed")) == 1);

	test_pass();
}
