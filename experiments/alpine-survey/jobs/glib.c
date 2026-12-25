/* What GLib's users need of it: signals through libffi, a main loop, threads, files, spawning.
   LIBS: -I/glib-2.0 -I/../lib/glib-2.0/include -lgio-2.0 -lgobject-2.0 -lgmodule-2.0 -lglib-2.0 -lffi -lpcre2-8 -lz -lm */
#include <gio/gio.h>
#include <string.h>
#include <sys/wait.h>
static double seen; static GMainLoop *loop;
/* One wide argument per signal: overrides/libffi_table.py has no call with more than four arguments and two wide ones. */
static void on_double(GObject *o, int a, double c, const char *s, gpointer u) { seen += a + c + strlen(s) + GPOINTER_TO_INT(u); }
static void on_int64(GObject *o, int a, gint64 b, const char *s, gpointer u) { seen += a + b + strlen(s) + GPOINTER_TO_INT(u); }
static void worked(GTask *t, gpointer o, gpointer d, GCancellable *c) { g_task_return_int(t, 42); }
static void done(GObject *o, GAsyncResult *r, gpointer p) { *(int *)p = g_task_propagate_int(G_TASK(r), NULL); g_main_loop_quit(loop); }
static void exited(GPid pid, int st, gpointer p) { *(int *)p = st; g_main_loop_quit(loop); }
int main(void) {
  GObject *o = g_object_new(G_TYPE_OBJECT, NULL);
  guint d = g_signal_new("double", G_TYPE_OBJECT, G_SIGNAL_RUN_LAST, 0, NULL, NULL, NULL, G_TYPE_NONE, 3, G_TYPE_INT, G_TYPE_DOUBLE, G_TYPE_STRING);
  guint l = g_signal_new("int64", G_TYPE_OBJECT, G_SIGNAL_RUN_LAST, 0, NULL, NULL, NULL, G_TYPE_NONE, 3, G_TYPE_INT, G_TYPE_INT64, G_TYPE_STRING);
  g_signal_connect(o, "double", G_CALLBACK(on_double), GINT_TO_POINTER(1000)); g_signal_emit(o, d, 0, 1, 0.5, "abc"); g_assert_cmpfloat(seen, ==, 1004.5);
  g_signal_connect(o, "int64", G_CALLBACK(on_int64), GINT_TO_POINTER(2000)); g_signal_emit(o, l, 0, 1, ((gint64)1 << 40), "abc"); g_assert_cmpfloat(seen, ==, 1004.5 + 2004 + 1099511627776.0);
  loop = g_main_loop_new(NULL, FALSE); int v = 0; GTask *t = g_task_new(o, NULL, done, &v); g_task_run_in_thread(t, worked); g_main_loop_run(loop); g_assert_cmpint(v, ==, 42);
  GError *e = NULL; char *out, *err; int st; char *argv[] = {"sh", "-c", "pwd; echo oops >&2; exit 3", NULL};
  g_spawn_sync("/usr", argv, NULL, G_SPAWN_SEARCH_PATH, NULL, NULL, &out, &err, &st, &e); g_assert_no_error(e);
  g_assert_cmpstr(out, ==, "/usr\n"); g_assert_cmpstr(err, ==, "oops\n"); g_assert_cmpint(WEXITSTATUS(st), ==, 3);
  GPid pid; char *a2[] = {"sleep", "0.1", NULL}; g_spawn_async(NULL, a2, NULL, G_SPAWN_SEARCH_PATH | G_SPAWN_DO_NOT_REAP_CHILD, NULL, NULL, &pid, &e); g_assert_no_error(e);
  st = -1; g_child_watch_add(pid, exited, &st); g_main_loop_run(loop); g_assert_cmpint(st, ==, 0);
  g_spawn_async(NULL, a2, NULL, G_SPAWN_SEARCH_PATH, NULL, NULL, NULL, &e); g_assert_no_error(e); g_usleep(400000);
  g_assert_cmpint(waitpid(-1, NULL, WNOHANG), ==, -1); /* reaped */
  g_file_set_contents("k.ini", "[a]\nb=7\n", -1, &e); GKeyFile *k = g_key_file_new(); g_key_file_load_from_file(k, "k.ini", 0, &e); g_assert_cmpint(g_key_file_get_integer(k, "a", "b", &e), ==, 7);
  GFile *f = g_file_new_for_path("k.ini"); char *data; gsize n; g_file_load_contents(f, NULL, &data, &n, NULL, &e); g_assert_cmpint(n, ==, 8);
  GList *q = g_list_prepend(g_list_prepend(NULL, g_strdup("a")), g_strdup("b")); q = g_list_sort(q, (GCompareFunc)strcmp); g_assert_cmpstr(q->data, ==, "a"); g_list_foreach(q, (GFunc)g_free, NULL); /* casts */
  g_assert_true(g_regex_match_simple("^h.*o$", "hello", 0, 0)); g_print("glib works\n"); return 0;
}
