// The trivial addon: a function, a callback into JavaScript, and an error.
#include <node_api.h>
#include <stdlib.h>

static napi_value Add(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2], result;
  double a, b;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (napi_get_value_double(env, argv[0], &a) != napi_ok ||
      napi_get_value_double(env, argv[1], &b) != napi_ok) {
    napi_throw_type_error(env, NULL, "add() takes two numbers");
    return NULL;
  }
  napi_create_double(env, a + b, &result);
  return result;
}

static napi_value Call(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value callback, global, text, result = NULL;
  napi_get_cb_info(env, info, &argc, &callback, NULL, NULL);
  napi_get_global(env, &global);
  napi_create_string_utf8(env, "from the addon", NAPI_AUTO_LENGTH, &text);
  napi_call_function(env, global, callback, 1, &text, &result);
  return result;
}

struct Work {
  napi_async_work work;
  napi_deferred deferred;
  double sum;
};

// Runs on a thread of libuv's pool.
static void Execute(napi_env env, void* data) {
  struct Work* w = data;
  for (int i = 1; i <= 1000; i++) w->sum += i;
}

static void Complete(napi_env env, napi_status status, void* data) {
  struct Work* w = data;
  napi_value sum;
  napi_create_double(env, w->sum, &sum);
  napi_resolve_deferred(env, w->deferred, sum);
  napi_delete_async_work(env, w->work);
  free(w);
}

static napi_value Sum(napi_env env, napi_callback_info info) {
  struct Work* w = calloc(1, sizeof *w);
  napi_value promise, name;
  napi_create_promise(env, &w->deferred, &promise);
  napi_create_string_utf8(env, "sum", NAPI_AUTO_LENGTH, &name);
  napi_create_async_work(env, NULL, name, Execute, Complete, w, &w->work);
  napi_queue_async_work(env, w->work);
  return promise;
}

NAPI_MODULE_INIT() {
  napi_property_descriptor properties[] = {
      {"add", NULL, Add, NULL, NULL, NULL, napi_enumerable, NULL},
      {"call", NULL, Call, NULL, NULL, NULL, napi_enumerable, NULL},
      {"sum", NULL, Sum, NULL, NULL, NULL, napi_enumerable, NULL},
  };
  napi_define_properties(env, exports, 3, properties);
  return exports;
}
