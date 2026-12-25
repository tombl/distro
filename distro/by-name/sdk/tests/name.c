#include <stdio.h>

const char *greeting(void);

const char *name(void) {
  static char text[32];
  snprintf(text, sizeof text, "%s C", greeting());
  return text;
}
