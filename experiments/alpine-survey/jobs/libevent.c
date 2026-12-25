/* Timers, a socket pair with buffered events, and an HTTP request to itself.
   LIBS: -levent */
#include <event2/event.h>
#include <event2/buffer.h>
#include <event2/http.h>
#include <string.h>
#include <stdio.h>
static struct event_base *b; static int ticks, got;
static void tick(evutil_socket_t f, short w, void *p) { ticks++; }
static void serve(struct evhttp_request *q, void *p) { struct evbuffer *o = evbuffer_new(); evbuffer_add_printf(o, "hi %s", evhttp_request_get_uri(q)); evhttp_send_reply(q, 200, "OK", o); evbuffer_free(o); }
static void answer(struct evhttp_request *q, void *p) { char s[64] = ""; if (q) evbuffer_remove(evhttp_request_get_input_buffer(q), s, 63); puts(s); got = !strcmp(s, "hi /x"); event_base_loopbreak(b); }
int main(void) {
  b = event_base_new(); puts(event_base_get_method(b)); struct timeval t = {0, 20000}; event_add(event_new(b, -1, EV_PERSIST, tick, 0), &t);
  struct evhttp *h = evhttp_new(b); if (evhttp_bind_socket(h, "127.0.0.1", 8123)) return 2; evhttp_set_gencb(h, serve, 0);
  struct timeval w = {0, 100000}; event_base_loopexit(b, &w); event_base_dispatch(b); if (ticks < 2) return 3;
  struct evhttp_connection *c = evhttp_connection_base_new(b, 0, "127.0.0.1", 8123); evhttp_make_request(c, evhttp_request_new(answer, 0), EVHTTP_REQ_GET, "/x"); event_base_dispatch(b); return !got;
}
