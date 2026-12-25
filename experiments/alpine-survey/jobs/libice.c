/* LIBS: -lICE */
#include <X11/ICE/ICElib.h>
#include <X11/ICE/ICEutil.h>
#include <string.h>
int main(void) { int n; IceListenObj *l; char e[256] = ""; if (!IceListenForConnections(&n, &l, sizeof e, e) || n < 1) return 1; char *s = IceComposeNetworkIdList(n, l); int ok = strstr(s, "local/") || strstr(s, "unix/"); IceFreeListenObjs(n, l); return !ok; }
