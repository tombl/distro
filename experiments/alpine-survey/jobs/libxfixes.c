/* No X server here, so little more than loading.
   LIBS: -lXfixes -lX11 -lxcb -lXau -lXdmcp */
#include <X11/extensions/Xfixes.h>
int main(int c, char **v) { Display *d = XOpenDisplay(":9"); int e, r; if (d) return XFixesQueryExtension(d, &e, &r); return XFixesVersion() < 50000; }
