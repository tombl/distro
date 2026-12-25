#include <stdio.h>

#define GREETING "sum"

struct greeting {
	const char *name;
	long long value;
};

int greet(FILE *out, const struct greeting *greeting);
