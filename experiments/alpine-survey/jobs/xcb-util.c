/* No X server here: the parts that work without one.
   LIBS: -lxcb-util -lxcb -lXau -lXdmcp */
#include <xcb/xcb_event.h>
#include <xcb/xcb_aux.h>
#include <string.h>
int main(void) { return strcmp(xcb_event_get_label(XCB_KEY_PRESS), "KeyPress") || strcmp(xcb_event_get_error_label(XCB_WINDOW), "BadWindow") || strcmp(xcb_event_get_request_label(XCB_CREATE_WINDOW), "CreateWindow") || !xcb_connection_has_error(xcb_connect(":9", 0)); }
