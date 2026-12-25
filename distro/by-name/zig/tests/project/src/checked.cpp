#include <limits>
#include <stdexcept>
#include <vector>

static int sum(const std::vector<int> &numbers)
{
	long long total = 0;
	for (int number : numbers)
		total += number;
	if (total > std::numeric_limits<int>::max())
		throw std::overflow_error("sum");
	return total;
}

extern "C" int checked_sum(int a, int b)
{
	try {
		return sum({a, b});
	} catch (const std::exception &) {
		return -1;
	}
}
