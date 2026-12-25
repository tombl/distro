#include <stdio.h>
#include <stdlib.h>
#include <readline/readline.h>

/* Reads one line and prints it between markers. On a terminal, readline edits
 * the line first. */
int main(void)
{
	char *line = readline("PROMPT> ");
	if (line == NULL) {
		printf("\nEOF\n");
		return 1;
	}
	printf("\nGOT[%s]\n", line);
	free(line);
	return 0;
}
