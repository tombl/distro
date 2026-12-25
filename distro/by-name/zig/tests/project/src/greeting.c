#include "greeting.h"

int greet(FILE *out, const struct greeting *greeting)
{
	return fprintf(out, "%s %lld\n", greeting->name, greeting->value);
}
