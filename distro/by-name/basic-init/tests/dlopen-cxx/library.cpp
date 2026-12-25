#include "shared.h"

#include <map>
#include <string>

extern "C" int destroyed;
int destroyed;

struct Counter {
	int calls = 0;

	~Counter()
	{
		if (calls > 1)
			destroyed++;
	}
};
static thread_local Counter counter;

extern "C" int count()
{
	return ++counter.calls;
}

extern "C" int catch_from_program()
{
	try {
		program_throw(7);
	} catch (const ProgramError &error) {
		return error.code;
	}
	return -1;
}

extern "C" int throw_program_error()
{
	throw ProgramError(9);
}

extern "C" int throw_standard_error()
{
	throw std::out_of_range("library");
}

extern "C" int fill_map()
{
	std::map<int, std::string> map;

	for (int i = 0; i < 1000; i++)
		map[i] = std::to_string(i);
	return map.size();
}
