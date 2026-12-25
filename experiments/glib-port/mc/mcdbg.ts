import * as p from "/home/user/workspace/glib/packages/lowland/src/pkgs/index.ts";
import { host } from "/home/user/workspace/glib/packages/lowland/src/build/value.ts";
import { build } from "/home/user/workspace/glib/packages/lowland/src/build/index.ts";
import pin from "/home/user/workspace/glib/packages/lowland/src/pkgs/mc/source.json" with { type: "json" };
import { workStore } from "/home/user/workspace/glib/packages/lowland/ci/store.ts";
import { diskScratch } from "/home/user/workspace/glib/packages/lowland/src/node/index.ts";
const pkg = p.lib.pkg(() => ({ name: "mcdbg", version: "1", src: p.lib.source(pin), buildDeps: [p.glib().dev, p.ncurses().dev, p.pkgconf()], env: { PKG_CONFIG: "pkg-config --static", ac_cv_search_stdscr: "none required" },
 build: `./configure --prefix=/usr --sysconfdir=/etc --with-screen=ncurses --without-x --without-gpm-mouse --disable-nls --disable-vfs-shell --disable-background --disable-tests --disable-doxygen-doc >/dev/null 2>&1 || true
grep -E '^(GLIB_LIBS|GMODULE_LIBS|MCLIBS|LIBS|PKG_CONFIG|EXTRA_LIBS) =' src/Makefile
cat > t.c <<X
#include <glib.h>
void*re(void){return g_regex_new("a",0,0,0);}
X
echo 'void*re(void);int main(){return !re();}' > m.c
G="$(pkg-config --static --libs glib-2.0)"
cc -c m.c
./libtool --tag=CC --mode=compile cc $(pkg-config --cflags glib-2.0) -c -o t.lo t.c
./libtool --tag=CC --mode=link cc -o libx.la t.lo -lncursesw $G
grep dependency_libs= libx.la
./libtool --tag=CC --mode=link cc -o t m.o libx.la || true
./libtool --tag=CC --mode=link cc -o t m.o libx.la -lncursesw $G || true
grep -n "GLIB_LIBS\|^mc_LDADD\|^libmc_la_LIBADD" src/Makefile lib/Makefile
mkdir -p $out; touch $out/x` }));
await build(pkg(), { store: workStore(), scratch: diskScratch(), jobs: 1, onProgress(e: any) { if (e.type === "log") process.stdout.write(e.chunk); } } as any); process.exit(0);
