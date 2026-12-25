/* What GLib's users need of it, where WebAssembly makes it hard. */
#include <gio/gio.h>
#include <signal.h>
#include <string.h>
#include <sys/wait.h>

static GMainLoop *loop;
static double seen;

/* The handlers of one signal, which gives (object, int, double, int64, string, data). */
static void exact(GObject *o, int a, double b, gint64 c, const char *s, gpointer data) {
  seen += a + b + c + strlen(s) + GPOINTER_TO_INT(data);
}
static void fewer(GObject *o, int a) { seen += a; }
static gboolean none_returns(void) { seen += 1; return TRUE; }
static void more(GObject *o, int a, double b, gint64 c, const char *s, gpointer data, gpointer nothing) {
  g_assert_null(nothing);
  seen += 1;
}

static void test_signals(void) {
  g_autoptr(GObject) o = g_object_new(G_TYPE_OBJECT, NULL);
  guint id = g_signal_new("many", G_TYPE_OBJECT, G_SIGNAL_RUN_LAST, 0, NULL, NULL, NULL, G_TYPE_NONE,
                          4, G_TYPE_INT, G_TYPE_DOUBLE, G_TYPE_INT64, G_TYPE_STRING);
  struct { GCallback handler; double adds; } cases[] = {
    { G_CALLBACK(exact), 3 + 0.5 + ((gint64)1 << 40) + 4 + 1000 },
    { G_CALLBACK(fewer), 3 },
    { G_CALLBACK(none_returns), 1 },
    { G_CALLBACK(more), 1 },
  };
  for (gsize i = 0; i < G_N_ELEMENTS(cases); i++) {
    gulong handler = g_signal_connect(o, "many", cases[i].handler, GINT_TO_POINTER(1000));
    seen = 0;
    g_signal_emit(o, id, 0, 3, 0.5, (gint64)1 << 40, "four");
    g_assert_cmpfloat(seen, ==, cases[i].adds);
    g_signal_handler_disconnect(o, handler);
  }
}

static int descending(gconstpointer a, gconstpointer b) { return strcmp(b, a); }

/* Callbacks that take fewer arguments, or return what nobody wants. */
static void test_callbacks(void) {
  GList *list = g_list_prepend(g_list_prepend(NULL, g_strdup("a")), g_strdup("b"));
  list = g_list_sort(list, (GCompareFunc)strcmp);
  g_assert_cmpstr(list->data, ==, "a");
  list = g_list_sort(list, descending);
  g_assert_cmpstr(list->data, ==, "b");
  GList *copy = g_list_copy_deep(list, (GCopyFunc)g_strdup, NULL);
  g_assert_cmpstr(copy->next->data, ==, "a");
  g_list_foreach(list, (GFunc)g_free, NULL);
  g_list_free(list);
  g_list_free_full(copy, g_free);

  GObject *o = g_object_new(G_TYPE_OBJECT, NULL);
  g_autoptr(GList) objects = g_list_prepend(NULL, o);
  g_list_foreach(objects, (GFunc)g_object_ref, NULL);
  g_assert_cmpint(o->ref_count, ==, 2);
  g_object_unref(o);
  g_object_unref(o);
}

static void add_exit_status(GPid pid, int status, gpointer data) {
  *(int *)data = status;
  g_main_loop_quit(loop);
}
static void new_session(gpointer data) { *(pid_t *)data = setsid(); }
static gpointer wait_for_file(gpointer path) {
  while (!g_file_test(path, G_FILE_TEST_EXISTS)) g_usleep(10000);
  return NULL;
}

static void test_spawn(void) {
  g_autoptr(GError) error = NULL;
  g_autofree char *out = NULL, *err = NULL;
  int status;

  /* A child_setup function, a directory and pipes, while another thread runs. */
  GThread *thread = g_thread_new("waits", wait_for_file, "/tmp/go");
  pid_t session = 0;
  char *shell[] = { "sh", "-c", "pwd; cut -d' ' -f6 /proc/$$/stat; echo oops >&2; exit 3", NULL };
  g_spawn_sync("/usr", shell, NULL, G_SPAWN_SEARCH_PATH, new_session, &session, &out, &err, &status, &error);
  g_assert_no_error(error);
  g_autofree char *expected = g_strdup_printf("/usr\n%d\n", session);
  g_assert_cmpstr(out, ==, expected);
  g_assert_cmpstr(err, ==, "oops\n");
  g_assert_cmpint(WEXITSTATUS(status), ==, 3);

  /* A script without a #! line. */
  g_file_set_contents_full("/tmp/script", "echo script $1 > /tmp/ran\n", -1, 0, 0755, &error);
  g_assert_no_error(error);
  char *script[] = { "/tmp/script", "works", NULL };
  g_spawn_sync(NULL, script, NULL, 0, NULL, NULL, NULL, NULL, &status, &error);
  g_assert_no_error(error);
  g_autofree char *ran = NULL;
  g_file_get_contents("/tmp/ran", &ran, NULL, NULL);
  g_assert_cmpstr(ran, ==, "script works\n");

  /* One to wait for, and one that GLib must reap. */
  GPid pid;
  char *touch[] = { "touch", "/tmp/go", NULL };
  g_spawn_async(NULL, touch, NULL, G_SPAWN_SEARCH_PATH | G_SPAWN_DO_NOT_REAP_CHILD, NULL, NULL, &pid, &error);
  g_assert_no_error(error);
  status = -1;
  g_child_watch_add(pid, add_exit_status, &status);
  g_main_loop_run(loop);
  g_assert_cmpint(status, ==, 0);
  g_thread_join(thread);
  g_spawn_async(NULL, touch, NULL, G_SPAWN_SEARCH_PATH, NULL, NULL, NULL, &error);
  g_assert_no_error(error);
  g_assert_cmpint(waitpid(-1, NULL, 0), ==, -1);

  char *missing[] = { "/tmp/missing", NULL };
  g_assert_false(g_spawn_async(NULL, missing, NULL, 0, NULL, NULL, NULL, &error));
  g_assert_error(error, G_SPAWN_ERROR, G_SPAWN_ERROR_NOENT);
}

static void work(GTask *task, gpointer source, gpointer data, GCancellable *cancellable) {
  g_task_return_int(task, 42);
}
static void worked(GObject *source, GAsyncResult *result, gpointer data) {
  *(int *)data = g_task_propagate_int(G_TASK(result), NULL);
  g_main_loop_quit(loop);
}
static void test_threads(void) {
  int result = 0;
  g_autoptr(GTask) task = g_task_new(NULL, NULL, worked, &result);
  g_task_run_in_thread(task, work);
  g_main_loop_run(loop);
  g_assert_cmpint(result, ==, 42);
}

static void test_mapped_file(void) {
  g_autoptr(GError) error = NULL;
  g_file_set_contents("/tmp/data", "contents", -1, &error);
  g_assert_no_error(error);
  g_autoptr(GMappedFile) file = g_mapped_file_new("/tmp/data", TRUE, &error);
  g_assert_no_error(error);
  g_assert_cmpmem(g_mapped_file_get_contents(file), g_mapped_file_get_length(file), "contents", 8);
  g_mapped_file_get_contents(file)[0] = 'C'; /* stays in memory */
  g_autofree char *data = NULL;
  g_file_get_contents("/tmp/data", &data, NULL, &error);
  g_assert_cmpstr(data, ==, "contents");
}

int main(int argc, char **argv) {
  g_test_init(&argc, &argv, NULL);
  loop = g_main_loop_new(NULL, FALSE);
  g_test_add_func("/signals", test_signals);
  g_test_add_func("/callbacks", test_callbacks);
  g_test_add_func("/spawn", test_spawn);
  g_test_add_func("/threads", test_threads);
  g_test_add_func("/mapped-file", test_mapped_file);
  return g_test_run();
}
