/* SPDX-License-Identifier: MIT */

#include <argp.h>
#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>

struct settings {
	const char *name;
	int times;
	int shout;
};

static const struct argp_option options[] = {
	{ "times", 'n', "COUNT", 0, "Greet COUNT times", 0 },
	{ "shout", 's', NULL, 0, "Use capitals", 0 },
	{ 0 },
};

static error_t parse(int key, char *arg, struct argp_state *state)
{
	struct settings *settings = state->input;

	switch (key) {
	case 'n':
		settings->times = atoi(arg);
		return 0;
	case 's':
		settings->shout = 1;
		return 0;
	case ARGP_KEY_ARG:
		if (settings->name)
			argp_usage(state);
		settings->name = arg;
		return 0;
	case ARGP_KEY_NO_ARGS:
		argp_usage(state);
		return 0;
	default:
		return ARGP_ERR_UNKNOWN;
	}
}

static const struct argp parser = {
	options, parse, "NAME", "Greet somebody.", NULL, NULL, NULL,
};

int main(int argc, char **argv)
{
	struct settings settings = { NULL, 1, 0 };
	char line[80];

	argp_parse(&parser, argc, argv, 0, NULL, &settings);
	snprintf(line, sizeof(line), "Hello %s", settings.name);
	for (char *c = line; settings.shout && *c; c++)
		*c = toupper((unsigned char)*c);
	for (int i = 0; i < settings.times; i++)
		puts(line);
	return 0;
}
