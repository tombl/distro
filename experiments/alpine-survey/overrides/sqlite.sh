# lowland/pkgs' settings: no write-ahead log and no mmap.
build() {
    CFLAGS="-O1 -DSQLITE_OMIT_WAL=1 -DSQLITE_MAX_MMAP_SIZE=0 -DSQLITE_ENABLE_FTS4 -DSQLITE_ENABLE_FTS5 -DSQLITE_ENABLE_COLUMN_METADATA -DSQLITE_ENABLE_UNLOCK_NOTIFY"
    $CC $CFLAGS -c sqlite3.c -o sqlite3.o; $AR rcs libsqlite3.a sqlite3.o
}
package() {
    install -Dm644 libsqlite3.a "$pkgdir/usr/lib/libsqlite3.a"; install -Dm644 -t "$pkgdir/usr/include" sqlite3.h sqlite3ext.h
    mkdir -p "$pkgdir/usr/lib/pkgconfig"; printf 'prefix=/usr\nlibdir=/usr/lib\nincludedir=/usr/include\nName: SQLite\nDescription: SQL database engine\nVersion: %s\nLibs: -lsqlite3\nLibs.private: -lm\n' 3.54.1 > "$pkgdir/usr/lib/pkgconfig/sqlite3.pc"
}
