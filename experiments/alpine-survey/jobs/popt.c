/* LIBS: -lpopt */
#include <popt.h>
int main(void) { int n = 0; char *s = 0; struct poptOption o[] = {{"num", 'n', POPT_ARG_INT, &n, 0, 0, 0}, {"str", 0, POPT_ARG_STRING, &s, 0, 0, 0}, POPT_TABLEEND}; const char *v[] = {"p", "-n", "5", "--str=x", "rest", 0}; poptContext c = poptGetContext(0, 5, v, o, 0); if (poptGetNextOpt(c) != -1) return 1; const char *a = poptGetArg(c); return !(n == 5 && s && *s == 'x' && a && *a == 'r'); }
