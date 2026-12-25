/* Without a server: what Xlib does by itself. LIBS: -lX11 -lxcb -lXau -lXdmcp */
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/Xresource.h>
#include <string.h>
int main(void) { int x, y; unsigned w, h; if (XParseGeometry("80x24+5-3", &x, &y, &w, &h) != (WidthValue|HeightValue|XValue|YValue|YNegative) || w != 80 || y != -3) return 1; if (XStringToKeysym("Escape") != 0xff1b || strcmp(XKeysymToString(0x61), "a")) return 2;
  Region r = XCreateRegion(), s = XCreateRegion(); XRectangle a = {0,0,10,10}, b = {5,5,10,10}; XUnionRectWithRegion(&a, r, r); XUnionRectWithRegion(&b, s, s); XIntersectRegion(r, s, r); if (!XPointInRegion(r, 7, 7) || XPointInRegion(r, 2, 2)) return 3;
  XrmInitialize(); XrmDatabase d = XrmGetStringDatabase("a.b: hi\n"); char *t; XrmValue v; if (!XrmGetResource(d, "a.b", "A.B", &t, &v) || strcmp(v.addr, "hi")) return 4; return XOpenDisplay("127.0.0.1:0") != NULL; }
