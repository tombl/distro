/* LIBS: -lXau */
#include <X11/Xauth.h>
#include <string.h>
int main(void) { Xauth a = {FamilyLocal, 4, "host", 1, "0", 18, "MIT-MAGIC-COOKIE-1", 4, "abcd"}; FILE *f = fopen("auth", "w"); if (!XauWriteAuth(f, &a)) return 1; fclose(f); f = fopen("auth", "r"); Xauth *r = XauReadAuth(f); return !r || r->data_length != 4 || memcmp(r->data, "abcd", 4) ? 2 : 0; }
