#include <stdio.h>
#include <yaml.h>

/* Prints the scalars of the document on stdin, one per line. */
int main(void)
{
	yaml_parser_t parser;
	yaml_event_t event;

	if (!yaml_parser_initialize(&parser))
		return 1;
	yaml_parser_set_input_file(&parser, stdin);
	for (int done = 0; !done;) {
		if (!yaml_parser_parse(&parser, &event)) {
			fprintf(stderr, "%s\n", parser.problem);
			return 1;
		}
		if (event.type == YAML_SCALAR_EVENT)
			printf("%s\n", (const char *)event.data.scalar.value);
		done = event.type == YAML_STREAM_END_EVENT;
		yaml_event_delete(&event);
	}
	yaml_parser_delete(&parser);
	return 0;
}
