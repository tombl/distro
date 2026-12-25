/* lua-bench [-w DIR] script.lua: with -w, has `weval chunk` compile the script
** first, by way of files in DIR. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include "lprefix.h"
#include "lua.h"
#include "lauxlib.h"
#include "lualib.h"
#if defined(LUA_USE_WEVAL)
#include "lobject.h"
#include "lstate.h"
#include "lweval.h"
#endif

int main (int argc, char **argv) {
  lua_State *L = luaL_newstate();
  luaL_openlibs(L);
  if (luaL_loadfile(L, argv[argc - 1]) != LUA_OK) {
    fprintf(stderr, "%s\n", lua_tostring(L, -1));
    return 1;
  }
#if defined(LUA_USE_WEVAL)
  if (argc == 4 && strcmp(argv[1], "-w") == 0) {
    luaW_request(clLvalue(s2v(L->top.p - 1))->p);
    if (luaW_compile(argv[2]) < 0) { perror("weval"); return 1; }
  }
#endif
  if (lua_pcall(L, 0, 0, 0) != LUA_OK) {
    fprintf(stderr, "%s\n", lua_tostring(L, -1));
    return 1;
  }
  return 0;
}
