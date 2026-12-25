/* LIBS: -lreadline -lncursesw */
#include <stdio.h>
#include <string.h>
#include <readline/readline.h>
#include <readline/history.h>
int main(void) { FILE *f = fopen("in", "w+"); fputs("ab\002X\n", f); rewind(f); rl_instream = f; rl_outstream = fopen("out", "w"); char *l = readline("> "); add_history(l); return strcmp(l, "aXb") || history_length != 1; }
