# glib/tests/hook.c depends on the result of a function that returns nothing

GLib 2.90.3. In `test_hook_basics()` every hook is `hook_func()`, which returns
`void`. The test calls `g_hook_list_invoke_check()`, which calls hooks as
`gboolean (*) (gpointer)` and destroys each one that returns `FALSE`. Then it
expects `g_hook_find()` to find one. So the test passes only if the call leaves
something other than 0 in the result register.

`hook-void-check.c` has the same calls. With GLib 2.90.3 on Alpine 3.25.1 x86:

| Compiler, at -O0 | Result |
| --- | --- |
| GCC 15.2 | kept |
| GCC 15.2, `-DZERO` | destroyed |
| Clang | destroyed |
| Clang, `-DZERO` | destroyed |

"kept" is what the test expects. A fix would give the checked hooks a function
that returns `TRUE`. GLib itself is right; only the test is wrong.
Not reported upstream.
