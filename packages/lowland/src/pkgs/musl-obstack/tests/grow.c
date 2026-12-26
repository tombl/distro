/* SPDX-License-Identifier: MIT */

#include <obstack.h>
#include <stdio.h>
#include <stdlib.h>

#define obstack_chunk_alloc malloc
#define obstack_chunk_free free

int main(void)
{
	struct obstack stack;
	char *line;
	int *numbers;

	obstack_init(&stack);
	obstack_printf(&stack, "%d", 0);
	for (int i = 1; i < 10; i++)
		obstack_printf(&stack, " %d", i);
	obstack_1grow(&stack, '\0');
	line = obstack_finish(&stack);

	for (int i = 0; i < 100000; i++)
		obstack_int_grow(&stack, i);
	numbers = obstack_finish(&stack);

	puts(line);
	printf("last of 100000: %d\n", numbers[99999]);

	/* Everything allocated since goes too, so the next object is here. */
	obstack_free(&stack, line);
	if (obstack_alloc(&stack, 1) != line)
		return 1;
	puts("freed");
	obstack_free(&stack, NULL);
	return 0;
}
