#include <stdio.h>

const char *name(void);
const char *greeting(void) { return "hello from"; }
void greet(void) { puts(name()); }
