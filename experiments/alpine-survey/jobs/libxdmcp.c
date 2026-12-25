/* LIBS: -lXdmcp */
#include <X11/X.h>
#include <X11/Xmd.h>
#include <X11/Xdmcp.h>
#include <stdlib.h>
int main(void) { XdmcpBuffer b = {malloc(64), 64, 0, 0}; CARD16 v; CARD32 w; if (!XdmcpWriteCARD16(&b, 7) || !XdmcpWriteCARD32(&b, 70000)) return 1; b.count = b.pointer; b.pointer = 0; return !XdmcpReadCARD16(&b, &v) || !XdmcpReadCARD32(&b, &w) || v != 7 || w != 70000; }
