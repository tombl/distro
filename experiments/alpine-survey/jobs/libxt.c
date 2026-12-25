/* No X server here: the toolkit's event loop, timers and resource conversion.
   LIBS: -lXt -lSM -lICE -lX11 -lxcb -lXau -lXdmcp */
#include <X11/Intrinsic.h>
#include <unistd.h>
static int timed, read_;
static void tick(XtPointer p, XtIntervalId *i) { timed = *(int *)p; }
static void input(XtPointer p, int *fd, XtInputId *i) { char c; read_ = read(*fd, &c, 1) == 1 ? c : -1; XtRemoveInput(*i); }
int main(void) {
  XtToolkitInitialize(); XtAppContext a = XtCreateApplicationContext(); int v = 7, p[2]; pipe(p); write(p[1], "x", 1);
  XtAppAddTimeOut(a, 50, tick, &v); XtAppAddInput(a, p[0], (XtPointer)XtInputReadMask, input, NULL);
  while (!timed || !read_) XtAppProcessEvent(a, XtIMAll);
  XtDestroyApplicationContext(a); return timed != 7 || read_ != 'x';
}
