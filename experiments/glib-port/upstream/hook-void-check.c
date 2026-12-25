/* glib/tests/hook.c, test_hook_basics(): the hooks are hook_func(), which returns
 * void, but g_hook_list_invoke_check() calls them as gboolean (*) (gpointer) and
 * destroys the ones that return FALSE. So whether g_hook_find() finds one
 * afterwards depends on what the call leaves in the result register.
 *
 *   clang -g -fsanitize=undefined,function hook-void-check.c $(pkg-config --cflags --libs glib-2.0)
 *
 * -DZERO gives hook_func() a body that leaves 0 there, which is as valid. */
#include <glib.h>
static volatile int zero;
static int get (void) { return zero; }
static void hook_func (gpointer data) {
#ifdef ZERO
  get ();
#endif
}
static gboolean find_true (GHook *hook, gpointer data) { return TRUE; }
int main (void) {
  GHookList hl = { 0 };
  g_hook_list_init (&hl, sizeof (GHook));
  GHook *hook = g_hook_alloc (&hl);
  hook->func = hook_func;
  g_hook_append (&hl, hook);
  g_hook_list_invoke_check (&hl, TRUE);
  g_print ("%s\n", g_hook_find (&hl, TRUE, find_true, NULL) ? "kept" : "destroyed");
  return 0;
}
