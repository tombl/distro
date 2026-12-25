/* LIBS: -lmpdec -lm */
#include <mpdecimal.h>
#include <string.h>
#include <stdio.h>
int main(void) {
  mpd_context_t c; mpd_init(&c, 60); mpd_t *a = mpd_new(&c), *b = mpd_new(&c), *r = mpd_new(&c);
  mpd_set_string(a, "2", &c); mpd_sqrt(r, a, &c); char *s = mpd_to_sci(r, 1); puts(s); if (strncmp(s, "1.41421356237309504880168872420969807856967187537694", 52)) return 1;
  mpd_set_string(a, "1", &c); mpd_set_string(b, "7", &c); mpd_div(r, a, b, &c); s = mpd_to_sci(r, 1); puts(s); return strncmp(s, "0.142857142857142857142857142857", 32) != 0;
}
